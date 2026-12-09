import logging
import shutil
import subprocess
import uuid
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from pydantic import BaseModel, Field

from app.config import (
    DEFAULT_INTRO_SEC,
    DEFAULT_OUTRO_SEC,
    DEFAULT_WORDS_PER_CHUNK,
    MAX_INTRO_SEC,
    MAX_OUTRO_SEC,
    MAX_WORDS_PER_CHUNK,
    TEMP_AUDIO_DIR,
)
from app.services.naming_utils import build_video_r2_key
from app.services.audio_processor import _media_tools_available, get_duration
from app.services.captions_processor import (
    DEFAULT_ASPECT_RATIO,
    SAFE_ZONES,
    burn_captions_onto_video,
    chunk_count,
    format_ass_time,
    generate_srt_from_timings,
    generate_vtt_from_timings,
    generate_word_by_word_ass,
    normalize_hook_duration,
    normalize_hook_position,
    normalize_hook_text,
    parse_subtitle_cues,
    subtitle_cues_to_script,
    subtitle_cues_to_word_timings,
    time_words,
)
from app.services.r2_storage import download_reference, upload_output
from app.services.upload_validation import copy_upload_capped, resolve_brand_font_path
from app.services.text_styles import (
    has_lower_third,
    normalize_lower_third,
    normalize_text_style,
    style_summary,
)
from app.auth import require_user as require_api_key
from app.rate_limit import rate_limit

router = APIRouter(
    prefix="/api/v1",
    tags=["captions"],
    dependencies=[Depends(require_api_key), Depends(rate_limit)],
)
logger = logging.getLogger(__name__)


def _validate_aspect(aspect_ratio: str) -> None:
    if aspect_ratio not in SAFE_ZONES:
        allowed = ", ".join(f"'{k}'" for k in SAFE_ZONES)
        raise HTTPException(
            status_code=400, detail=f"aspect_ratio must be one of {allowed}"
        )


class CaptionCue(BaseModel):
    start: float = Field(..., ge=0, le=100000)
    end: float = Field(..., gt=0, le=100000)
    text: str = Field(..., min_length=1, max_length=500)


class CaptionPreviewRequest(BaseModel):
    script_text: str = Field("", max_length=4000)
    voice_duration: Optional[float] = Field(None, gt=0, le=10000)
    intro_delay_sec: float = Field(DEFAULT_INTRO_SEC, ge=0, le=MAX_INTRO_SEC)
    aspect_ratio: str = Field(DEFAULT_ASPECT_RATIO)
    words_per_chunk: int = Field(DEFAULT_WORDS_PER_CHUNK, ge=1, le=MAX_WORDS_PER_CHUNK)
    caption_style: Optional[dict] = None
    lower_third: Optional[dict] = None
    lower_third_duration_sec: float = Field(5.0, ge=1, le=15)
    hook_text: str = Field("", max_length=120)
    hook_duration_sec: float = Field(3.0, ge=1, le=15)
    hook_position: str = Field("top")
    subtitle_cues: Optional[list[CaptionCue]] = None


def _text_style_or_400(raw):
    try:
        return normalize_text_style(raw)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def _lower_third_or_400(raw):
    try:
        return normalize_lower_third(raw)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def _font_path_or_400(raw):
    try:
        return resolve_brand_font_path(raw)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def _hook_or_400(raw: str | None, duration: object, position: str | None):
    try:
        return (
            normalize_hook_text(raw),
            normalize_hook_duration(duration),
            normalize_hook_position(position),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/captions/preview")
def captions_preview(payload: CaptionPreviewRequest):
    """Preview word timings + sample ASS dialogue without rendering a video."""
    _validate_aspect(payload.aspect_ratio)
    style = _text_style_or_400(payload.caption_style)
    lower = _lower_third_or_400(payload.lower_third)
    hook, hook_duration, hook_pos = _hook_or_400(
        payload.hook_text, payload.hook_duration_sec, payload.hook_position
    )
    zone = SAFE_ZONES[payload.aspect_ratio]
    cues = [c.model_dump() for c in (payload.subtitle_cues or [])]
    if cues:
        script = subtitle_cues_to_script(cues) or payload.script_text
        timings = subtitle_cues_to_word_timings(cues)
        vd = max(0.0, float(payload.voice_duration or (max((t["end"] for t in timings), default=0.0))))
    else:
        if payload.voice_duration is None:
            raise HTTPException(status_code=400, detail="voice_duration is required when subtitle_cues are not provided")
        script = payload.script_text
        vd = max(0.0, float(payload.voice_duration))
        timings = time_words(script, vd, payload.intro_delay_sec)
    sample_lines = []
    if hook:
        sample_lines.append(f"HOOK 0.00 -> {hook_duration:.2f}  {hook}")
    for tw in timings[: 3 * payload.words_per_chunk]:
        sample_lines.append(
            f"{format_ass_time(tw['start'])} -> {format_ass_time(tw['end'])}  {tw['word'].upper()}"
        )
    return {
        "word_count": len(timings),
        "chunk_count": chunk_count(len(timings), payload.words_per_chunk),
        "word_timings": timings,
        "sample_lines": sample_lines,
        "style": style_summary(style, zone),
        "lower_third": lower,
        "lower_third_duration_sec": payload.lower_third_duration_sec,
        "hook_text": hook,
        "hook_duration_sec": hook_duration,
        "hook_position": hook_pos,
        "intro_delay_sec": payload.intro_delay_sec,
        "voice_duration": vd,
        "script_text": script,
        "subtitle_cues": cues,
    }


@router.post("/captions/import-subtitles")
async def captions_import_subtitles(file: UploadFile = File(...)):
    name = (file.filename or "subtitles").lower()
    if not (name.endswith('.srt') or name.endswith('.vtt') or name.endswith('.txt')):
        raise HTTPException(status_code=400, detail='Upload an .srt or .vtt file')
    raw = await file.read()
    if len(raw) > 2_000_000:
        raise HTTPException(status_code=400, detail='Subtitle file is too large')
    text = raw.decode('utf-8-sig', errors='replace')
    cues = parse_subtitle_cues(text)
    if not cues:
        raise HTTPException(status_code=400, detail='No subtitle cues were found in that file')
    script = subtitle_cues_to_script(cues)
    return {
        'cues': cues,
        'script_text': script,
        'cue_count': len(cues),
        'word_count': len(script.split()),
    }


@router.post("/captions/burn")
async def captions_burn(
    video: Optional[UploadFile] = File(None),
    video_r2_key: Optional[str] = Form(None),
    script_text: Optional[str] = Form(None),
    intro_delay_sec: float = Form(DEFAULT_INTRO_SEC),
    voice_duration: Optional[float] = Form(None),
    outro_sec: float = Form(DEFAULT_OUTRO_SEC),
    aspect_ratio: str = Form(DEFAULT_ASPECT_RATIO),
    words_per_chunk: int = Form(DEFAULT_WORDS_PER_CHUNK),
    topic: str = Form("Untitled"),
    language: str = Form("en"),
    upscale_2k: bool = Form(False),
    loudnorm: bool = Form(False),
    caption_style: Optional[str] = Form(None),
    lower_third: Optional[str] = Form(None),
    lower_third_duration_sec: float = Form(5.0),
    font_path: Optional[str] = Form(None),
    hook_text: Optional[str] = Form(None),
    hook_duration_sec: float = Form(3.0),
    hook_position: str = Form("top"),
    subtitle_cues_json: Optional[str] = Form(None),
):
    """Generate a word-by-word ASS file and burn it onto an existing video.

    Video source: upload a file from the device, or pass video_r2_key from a
    previous Trimming & Zooming result.
    """
    if not _media_tools_available():
        raise HTTPException(
            status_code=503, detail="FFmpeg/ffprobe/libass required for captions"
        )
    if video is None and not video_r2_key:
        raise HTTPException(
            status_code=400, detail="Provide a video file or video_r2_key"
        )
    style = _text_style_or_400(caption_style)
    lower = _lower_third_or_400(lower_third)
    font_path = _font_path_or_400(font_path)
    hook, hook_duration, hook_pos = _hook_or_400(
        hook_text, hook_duration_sec, hook_position
    )
    subtitle_cues = []
    if not isinstance(subtitle_cues_json, str):
        subtitle_cues_json = None
    if subtitle_cues_json and subtitle_cues_json.strip():
        try:
            import json as _json
            raw = _json.loads(subtitle_cues_json)
            if isinstance(raw, list):
                for item in raw:
                    if not isinstance(item, dict):
                        continue
                    start = float(item.get('start', 0))
                    end = float(item.get('end', 0))
                    text = str(item.get('text', '')).strip()
                    if text and end > start:
                        subtitle_cues.append({'start': start, 'end': end, 'text': text})
        except Exception as exc:
            raise HTTPException(status_code=400, detail='Invalid subtitle_cues_json') from exc

    script = subtitle_cues_to_script(subtitle_cues) if subtitle_cues else (script_text or "")
    if not script.strip() and not has_lower_third(lower) and not hook:
        raise HTTPException(
            status_code=400,
            detail="script_text, subtitle cues, a lower third or hook_text is required",
        )
    _validate_aspect(aspect_ratio)
    words_per_chunk = max(1, min(int(words_per_chunk), MAX_WORDS_PER_CHUNK))
    intro = max(0.0, min(float(intro_delay_sec), MAX_INTRO_SEC))
    outro = max(0.0, min(float(outro_sec), MAX_OUTRO_SEC))
    # Clamp once, before ASS generation, not just in the response (M30).
    lower_duration = max(1.0, min(15.0, float(lower_third_duration_sec)))

    job_id = uuid.uuid4().hex
    work_dir = TEMP_AUDIO_DIR / "caption_jobs" / job_id
    work_dir.mkdir(parents=True, exist_ok=True)

    video_path: Optional[str] = None
    final_path = str(work_dir / f"captioned_{job_id}.mp4")
    ass_path = str(work_dir / "captions.ass")

    try:
        if video is not None:
            suffix = Path(video.filename or "video.mp4").suffix or ".mp4"
            video_path = str(work_dir / f"source{suffix}")
            copy_upload_capped(video, Path(video_path))
        else:
            # Download into the job dir so cleanup can never touch cached files.
            video_path = download_reference(
                video_r2_key,  # type: ignore[arg-type]
                dest=work_dir / f"source{Path(video_r2_key).suffix or '.mp4'}",  # type: ignore[arg-type]
            )

        duration = get_duration(video_path)
        cue_timings = subtitle_cues_to_word_timings(subtitle_cues) if subtitle_cues else None
        if cue_timings:
            vd = max(0.1, float(voice_duration)) if voice_duration is not None else max(0.1, max((t["end"] for t in cue_timings), default=0.0))
        else:
            vd = (
                max(1.0, float(voice_duration))
                if voice_duration is not None
                else max(1.0, duration - intro - outro)
            )

        generate_word_by_word_ass(
            script_text=script,
            voice_duration=vd,
            ass_output_path=ass_path,
            intro_delay_sec=intro,
            aspect_ratio=aspect_ratio,
            words_per_chunk=words_per_chunk,
            caption_style=style,
            lower_third=lower,
            lower_third_duration_sec=lower_duration,
            font_path=font_path,
            hook_text=hook,
            hook_duration_sec=hook_duration,
            hook_position=hook_pos,
            timings=cue_timings,
        )
        burn_captions_onto_video(
            video_path,
            ass_path,
            final_path,
            aspect_ratio=aspect_ratio,
            upscale_2k=upscale_2k,
            loudnorm=loudnorm,
            font_path=font_path,
        )

        r2_key = build_video_r2_key("Video_Captioned", language, topic, "mp4")
        url = upload_output(final_path, r2_key)
        ass_key = build_video_r2_key("Captions", language, topic, "ass")
        ass_url = ""
        srt_key = ""
        srt_url = ""
        vtt_key = ""
        vtt_url = ""
        warning = None
        warnings: list[str] = []
        try:
            ass_url = upload_output(ass_path, ass_key)
        except Exception:
            logger.warning("ASS sidecar upload failed; continuing with video-only response", exc_info=True)
            ass_key = ""
            warnings.append("ASS captions file could not be uploaded.")

        timings = cue_timings if cue_timings else time_words(script, vd, intro)
        try:
            srt_path = str(work_dir / "captions.srt")
            generate_srt_from_timings(timings, words_per_chunk, srt_path)
            srt_key = build_video_r2_key("Captions", language, topic, "srt")
            srt_url = upload_output(srt_path, srt_key)
        except Exception:
            logger.warning("SRT sidecar generation/upload failed", exc_info=True)
            srt_key = ""
            srt_url = ""
            warnings.append("SRT captions file could not be uploaded.")
        try:
            vtt_path = str(work_dir / "captions.vtt")
            generate_vtt_from_timings(timings, words_per_chunk, vtt_path)
            vtt_key = build_video_r2_key("Captions", language, topic, "vtt")
            vtt_url = upload_output(vtt_path, vtt_key)
        except Exception:
            logger.warning("VTT sidecar generation/upload failed", exc_info=True)
            vtt_key = ""
            vtt_url = ""
            warnings.append("VTT captions file could not be uploaded.")
        if warnings:
            warning = " ".join(warnings) + " The video was generated successfully."

        return {
            "video_r2_key": r2_key,
            "video_url": url,
            "duration_seconds": get_duration(final_path),
            "ass_r2_key": ass_key,
            "ass_url": ass_url,
            "srt_r2_key": srt_key,
            "srt_url": srt_url,
            "vtt_r2_key": vtt_key,
            "vtt_url": vtt_url,
            "warning": warning,
            "word_count": len(timings),
            "chunk_count": chunk_count(len(timings), words_per_chunk),
            "voice_duration_seconds": vd,
            "intro_delay_sec": intro,
            "caption_style": style,
            "lower_third": lower,
            "lower_third_duration_sec": lower_duration,
            "hook_text": hook,
            "hook_duration_sec": hook_duration,
            "hook_position": hook_pos,
        }
    except HTTPException:
        raise
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except subprocess.CalledProcessError as e:
        err = (
            (e.stderr or b"").decode("utf-8", errors="ignore")
            if isinstance(e.stderr, (bytes, bytearray))
            else str(e)
        )
        raise HTTPException(
            status_code=500, detail=f"Caption burn failed: {err[-500:]}"
        )
    except RuntimeError as e:
        raise HTTPException(status_code=404, detail="Video key not found") from e
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Caption burn failed: {e}")
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)
