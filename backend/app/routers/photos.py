"""Create an animation/video from many ordered still images.

Images are uploaded in the order the user arranged them, rendered into short
clips (with optional Ken Burns motion), then joined with the shared video
stitcher so transitions and audio behave exactly like the video editor.
"""

from __future__ import annotations

import json
import logging
import shutil
import uuid
from pathlib import Path
from typing import List, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile

from app.auth import require_user as require_api_key
from app.config import TEMP_AUDIO_DIR
from app.rate_limit import rate_limit
from app.routers.video import (
    _effect_overlay,
    _sfx_settings,
    _text_style_or_400,
    _transition_settings,
)
from app.services.audio_processor import _media_tools_available, get_duration
from app.services.captions_processor import (
    generate_word_by_word_ass,
    normalize_hook_duration,
    normalize_hook_position,
    normalize_hook_text,
)
from app.services.image_video_processor import (
    DEFAULT_IMAGE_DURATION_SEC,
    DEFAULT_MOTION,
    image_to_video_clip,
    normalize_image_duration,
    normalize_motion,
)
from app.services.job_context import check_cancelled, report_progress
from app.services.keyframes import normalize_keyframes
from app.services.media_math import SAFE_ZONES
from app.services.naming_utils import build_video_r2_key
from app.services.r2_storage import download_reference, upload_output
from app.services.sfx_generator import DEFAULT_SFX, DEFAULT_SFX_LEVEL
from app.services.upload_validation import copy_upload_capped, validate_image_upload
from app.services.video_overlays import DEFAULT_OVERLAY as DEFAULT_EFFECT_OVERLAY
from app.services.video_processor import stitch_clips_with_audio
from app.services.video_transitions import (
    DEFAULT_TRANSITION,
    DEFAULT_TRANSITION_DURATION_SEC,
)

router = APIRouter(
    prefix="/api/v1/photos",
    tags=["photos"],
    dependencies=[Depends(require_api_key), Depends(rate_limit)],
)
logger = logging.getLogger(__name__)

MAX_PHOTOS = 500
MAX_IMAGE_BYTES = 25 * 1024 * 1024


def unwrap_form_value(value):
    """Resolve FastAPI's Form/File default object when a route is called directly.

    Background jobs re-invoke the endpoint coroutine with explicit keyword
    arguments, so omitted File/Form parameters arrive as their ``Form`` wrapper
    rather than the actual default value.
    """
    if value is None or isinstance(value, (str, bytes, int, float, bool, list, dict)):
        return value
    return getattr(value, "default", value)


def parse_image_order(raw: str | None, count: int) -> list[int]:
    """Optional JSON permutation of upload indexes; default is upload order."""
    raw = unwrap_form_value(raw)
    if not raw or not raw.strip():
        return list(range(count))
    try:
        parsed = json.loads(raw)
    except Exception as exc:
        raise ValueError("image_order must be a JSON array of indexes") from exc
    if (
        not isinstance(parsed, list)
        or not all(isinstance(i, int) and not isinstance(i, bool) for i in parsed)
        or sorted(parsed) != list(range(count))
    ):
        raise ValueError("image_order must list every image index exactly once")
    return parsed


def parse_image_durations(raw: str | None, count: int, default: float) -> list[float]:
    """Optional JSON array of per-image durations; missing values use default."""
    raw = unwrap_form_value(raw)
    if not raw or not raw.strip():
        return [default] * count
    try:
        parsed = json.loads(raw)
    except Exception as exc:
        raise ValueError("durations must be a JSON array of seconds") from exc
    if not isinstance(parsed, list) or len(parsed) > count:
        raise ValueError("durations must contain at most one value per image")
    values = [normalize_image_duration(value) for value in parsed]
    values.extend([default] * (count - len(values)))
    return values


def parse_motion_keyframes(raw: str | None, count: int, durations: list[float]) -> list[list[dict]]:
    """Optional motion keyframes.

    Accepts either:
    - a keyframe array (applied to every image), or
    - a JSON array with one keyframe-array per image.
    """
    raw = unwrap_form_value(raw)
    if not raw or not str(raw).strip():
        return [[] for _ in range(count)]
    try:
        parsed = json.loads(raw)
    except Exception as exc:
        raise ValueError("motion_keyframes must be valid JSON") from exc
    if not isinstance(parsed, list):
        raise ValueError("motion_keyframes must be a JSON array")

    # Single keyframe array: [{time:..}, ...]
    is_single = len(parsed) == 0 or all(isinstance(x, dict) for x in parsed)
    if is_single:
        per_image = []
        for i in range(count):
            per_image.append(normalize_keyframes(parsed, duration_sec=durations[i]))
        return per_image

    # Per-image: [[{...}], [{...}], ...]
    if len(parsed) > count:
        raise ValueError("motion_keyframes must contain at most one value per image")
    out: list[list[dict]] = []
    for i in range(count):
        item = parsed[i] if i < len(parsed) else []
        if item is None or item == "":
            out.append([])
            continue
        try:
            out.append(normalize_keyframes(item, duration_sec=durations[i]))
        except ValueError as exc:
            raise ValueError(f"motion_keyframes[{i}]: {exc}") from exc
    return out


def validate_image_settings(
    count: int,
    aspect_ratio: str,
    motion: str,
    duration_sec: float,
    transition: str,
    transition_duration_sec: float,
    transitions: str | None,
    transition_sfx: str,
    transition_sfx_level: object,
    overlay: str,
) -> tuple[str, float, list[str], str, int, str]:
    """Validate all render options once, before any upload is written to disk."""
    if count < 1 or count > MAX_PHOTOS:
        raise HTTPException(
            status_code=400, detail=f"Add between 1 and {MAX_PHOTOS} images"
        )
    if aspect_ratio not in SAFE_ZONES:
        allowed = ", ".join(SAFE_ZONES)
        raise HTTPException(
            status_code=400, detail=f"aspect_ratio must be one of {allowed}"
        )
    try:
        motion_name = normalize_motion(motion)
        duration = normalize_image_duration(duration_sec)
        _, _, gaps = _transition_settings(
            transition, transition_duration_sec, transitions, count - 1
        )
        sfx, sfx_level = _sfx_settings(transition_sfx, transition_sfx_level)
        overlay_fx = _effect_overlay(overlay)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return motion_name, duration, gaps, sfx, sfx_level, overlay_fx


def validate_image_upload_file(
    filename: str, content_type: str | None, prefix: bytes
) -> None:
    """Validate a saved image upload by content type, extension and magic bytes."""
    normalized_type = (content_type or "").lower()
    suffix = Path(filename or "").suffix.lower()
    if not normalized_type.startswith("image/") or suffix not in {
        ".png",
        ".jpg",
        ".jpeg",
        ".webp",
    }:
        raise HTTPException(
            status_code=400, detail="images must be PNG, JPG or WebP files"
        )
    try:
        validate_image_upload(filename, normalized_type, prefix)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def _save_image(upload: UploadFile, dest: Path) -> None:
    """Copy and validate one image upload (content type + magic bytes)."""
    _, prefix = copy_upload_capped(upload, dest, max_bytes=MAX_IMAGE_BYTES)
    validate_image_upload_file(upload.filename or "", upload.content_type, prefix)


@router.post("/process")
async def process_photos(
    images: List[UploadFile] = File(...),
    image_order: Optional[str] = Form(None),
    durations: Optional[str] = Form(None),
    motion_keyframes: Optional[str] = Form(None),
    duration_sec: float = Form(DEFAULT_IMAGE_DURATION_SEC),
    motion: str = Form(DEFAULT_MOTION),
    aspect_ratio: str = Form("9:16"),
    audio: Optional[UploadFile] = File(None),
    audio_r2_key: Optional[str] = Form(None),
    topic: str = Form("Untitled"),
    language: str = Form("en"),
    transition: str = Form(DEFAULT_TRANSITION),
    transition_duration_sec: float = Form(DEFAULT_TRANSITION_DURATION_SEC),
    transitions: Optional[str] = Form(None),
    transition_sfx: str = Form(DEFAULT_SFX),
    transition_sfx_level: int = Form(DEFAULT_SFX_LEVEL),
    overlay: str = Form(DEFAULT_EFFECT_OVERLAY),
    upscale_2k: bool = Form(False),
    preview: bool = Form(False),
    loudnorm: bool = Form(False),
    hook_text: Optional[str] = Form(None),
    hook_duration_sec: float = Form(3.0),
    hook_position: str = Form("top"),
    text_style: Optional[str] = Form(None),
):
    """Render ordered pictures into one MP4 animation/slideshow."""
    audio = unwrap_form_value(audio)
    hook_text = unwrap_form_value(hook_text)
    text_style = unwrap_form_value(text_style)
    motion_keyframes = unwrap_form_value(motion_keyframes)
    if not _media_tools_available():
        raise HTTPException(
            status_code=503, detail="FFmpeg/ffprobe required for video processing"
        )
    motion_name, duration, gaps, sfx, sfx_level, overlay_fx = validate_image_settings(
        count=len(images),
        aspect_ratio=aspect_ratio,
        motion=motion,
        duration_sec=duration_sec,
        transition=transition,
        transition_duration_sec=transition_duration_sec,
        transitions=transitions,
        transition_sfx=transition_sfx,
        transition_sfx_level=transition_sfx_level,
        overlay=overlay,
    )
    try:
        order = parse_image_order(image_order, len(images))
        image_durations = parse_image_durations(durations, len(images), duration)
        keyframes_by_image = parse_motion_keyframes(motion_keyframes, len(images), image_durations)
        hook = normalize_hook_text(hook_text)
        hook_duration = normalize_hook_duration(hook_duration_sec)
        hook_pos = normalize_hook_position(hook_position)
        style = _text_style_or_400(text_style)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    job_id = uuid.uuid4().hex
    work_dir = TEMP_AUDIO_DIR / "photo_jobs" / job_id
    work_dir.mkdir(parents=True, exist_ok=True)
    final_path = str(work_dir / f"final_{job_id}.mp4")

    try:
        audio_path: str | None = None
        if audio is not None:
            suffix = Path(audio.filename or "audio.mp3").suffix or ".mp3"
            audio_path = str(work_dir / f"audio_{job_id}{suffix}")
            copy_upload_capped(audio, Path(audio_path))
        elif audio_r2_key:
            audio_path = download_reference(
                audio_r2_key,  # type: ignore[arg-type]
                dest=work_dir / f"audio{Path(audio_r2_key).suffix or '.mp3'}",  # type: ignore[arg-type]
            )

        processed_paths: list[str] = []
        ordered_images = [images[i] for i in order]
        # durations are specified for the final clip sequence (positions);
        # keyframes are parsed per original image and follow the image order.
        ordered_durations = list(image_durations)
        ordered_keyframes = [keyframes_by_image[i] for i in order]
        total = len(ordered_images)
        for i, (upload, clip_duration, clip_keyframes) in enumerate(
            zip(ordered_images, ordered_durations, ordered_keyframes)
        ):
            check_cancelled()
            report_progress("images", 5 + 60 * (i + 1) / total)
            suffix = Path(upload.filename or f"image_{i}.png").suffix or ".png"
            raw_path = work_dir / f"raw_{i}{suffix}"
            clip_path = str(work_dir / f"clip_{i}.mp4")
            _save_image(upload, raw_path)
            try:
                image_to_video_clip(
                    input_path=str(raw_path),
                    output_path=clip_path,
                    duration_sec=clip_duration,
                    aspect_ratio=aspect_ratio,
                    motion=motion_name,
                    preview=preview,
                    silent_audio=audio_path is None,
                    motion_keyframes=clip_keyframes,
                )
            finally:
                raw_path.unlink(missing_ok=True)
            processed_paths.append(clip_path)

        check_cancelled()
        report_progress("stitching", 70)
        ass_path: str | None = None
        if hook:
            ass_path = str(work_dir / "hook.ass")
            generate_word_by_word_ass(
                script_text="",
                voice_duration=0,
                ass_output_path=ass_path,
                aspect_ratio=aspect_ratio,
                caption_style=style,
                hook_text=hook,
                hook_duration_sec=hook_duration,
                hook_position=hook_pos,
            )
        # Photo clips carry generated silence when no track was supplied.
        # loudnorm turns digital silence into NaN samples, so skip it in that case.
        stitch_loudnorm = bool(loudnorm and audio_path)
        stitch_clips_with_audio(
            processed_paths,
            audio_path,
            final_path,
            ass_path=ass_path,
            aspect_ratio=aspect_ratio,
            upscale_2k=upscale_2k,
            loudnorm=stitch_loudnorm,
            transition=transition,
            transition_duration_sec=transition_duration_sec,
            transitions=gaps,
            transition_sfx=sfx,
            transition_sfx_level=sfx_level,
            overlay=overlay_fx,
            preview=preview,
        )

        check_cancelled()
        report_progress("uploading", 92)
        r2_key = build_video_r2_key("Photo_Story", language, topic, "mp4")
        url = upload_output(final_path, r2_key)
        duration_out = get_duration(final_path)
        return {
            "video_r2_key": r2_key,
            "video_url": url,
            "duration_seconds": duration_out,
            "images_processed": len(processed_paths),
            "preview": preview,
            "motion": motion_name,
            "transition": transition,
            "overlay": overlay_fx,
            "hook_text": hook,
            "hook_duration_sec": hook_duration,
            "hook_position": hook_pos,
            "keyframes_used": any(len(k) > 0 for k in ordered_keyframes),
        }
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)
