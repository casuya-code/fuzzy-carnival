import logging
import shutil
import subprocess
import uuid
from pathlib import Path
import json
from typing import List, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile

from app.config import (
    DEFAULT_INTRO_SEC,
    DEFAULT_OUTRO_SEC,
    DEFAULT_TRIM_END_SEC,
    DEFAULT_WORDS_PER_CHUNK,
    MAX_INTRO_SEC,
    MAX_OUTRO_SEC,
    MAX_TRIM_END_SEC,
    MAX_WORDS_PER_CHUNK,
    TEMP_AUDIO_DIR,
)
from app.services.audio_processor import _media_tools_available, get_duration
from app.services.media_cut import CutValidationError, MediaCutError, cut_media
from app.services.local_overlays import (
    ALLOWED_IMAGE_SUFFIXES,
    DEFAULT_OVERLAY_OPACITY,
    DEFAULT_OVERLAY_POSITION,
    DEFAULT_OVERLAY_SIZE,
    normalize_overlay_opacity,
    normalize_overlay_position,
    normalize_overlay_size,
)
from app.services.naming_utils import build_video_r2_key
from app.services.captions_processor import (
    DEFAULT_ASPECT_RATIO,
    SAFE_ZONES,
    chunk_count,
    generate_word_by_word_ass,
    normalize_hook_duration,
    normalize_hook_position,
    normalize_hook_text,
    subtitle_cues_to_script,
    subtitle_cues_to_word_timings,
    time_words,
)
from app.services.r2_storage import download_reference, upload_output
from app.services.sfx_generator import (
    DEFAULT_SFX,
    DEFAULT_SFX_LEVEL,
    normalize_sfx,
    normalize_sfx_level,
)
from app.services.upload_validation import (
    copy_upload_capped,
    resolve_brand_font_path,
    validate_video_upload,
)
from app.services.text_styles import (
    has_lower_third,
    normalize_lower_third,
    normalize_text_style,
)
from app.services.video_overlays import (
    DEFAULT_OVERLAY as DEFAULT_EFFECT_OVERLAY,
    normalize_overlay as normalize_effect_overlay,
)
from app.services.video_transitions import (
    DEFAULT_TRANSITION,
    DEFAULT_TRANSITION_DURATION_SEC,
    MAX_TRANSITION_DURATION_SEC,
    MIN_TRANSITION_DURATION_SEC,
    normalize_transition,
    parse_transitions,
    transition_events,
)
from app.services.video_processor import (
    stitch_clips_with_audio,
    stitch_clips_with_clip_audio,
    stitch_silent_clips,
    trim_and_zoom_clip,
)
from app.auth import require_user as require_api_key
from app.rate_limit import rate_limit
from app.services.job_context import JobCancelled, check_cancelled, report_progress

router = APIRouter(
    prefix="/api/v1/video",
    tags=["video"],
    dependencies=[Depends(require_api_key), Depends(rate_limit)],
)
logger = logging.getLogger(__name__)


def _transition_settings(
    transition: str,
    duration_sec: float,
    raw_gaps: str | None,
    gap_count: int,
) -> tuple[str, float, list[str]]:
    """Validate form values and return (default, duration, per-gap names)."""
    try:
        default = normalize_transition(transition)
        duration = max(
            MIN_TRANSITION_DURATION_SEC,
            min(float(duration_sec), MAX_TRANSITION_DURATION_SEC),
        )
        gaps = parse_transitions(raw_gaps, gap_count, default)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return default, duration, gaps


def _text_style_or_400(raw: str | None):
    try:
        return normalize_text_style(raw)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def _hook_settings(raw: str | None, duration: object, position: str | None):
    try:
        return (
            normalize_hook_text(raw),
            normalize_hook_duration(duration),
            normalize_hook_position(position),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def _sfx_settings(name: str | None, level: object) -> tuple[str, int]:
    try:
        return normalize_sfx(name), normalize_sfx_level(level)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def _overlay_settings(
    position: str | None, size: object, opacity: object
) -> tuple[str, int, int]:
    try:
        return (
            normalize_overlay_position(position),
            normalize_overlay_size(size),
            normalize_overlay_opacity(opacity),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def _effect_overlay(value: str | None) -> str:
    try:
        return normalize_effect_overlay(value)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def _lower_third_or_400(raw: str | None):
    try:
        return normalize_lower_third(raw)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def _font_path_or_400(raw: str | None) -> str | None:
    try:
        return resolve_brand_font_path(raw)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def _parse_segment_keys(raw: str) -> list[str]:
    """Accept a JSON array (including keys containing commas) or CSV fallback."""
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, str):
            return [parsed] if parsed.strip() else []
        if isinstance(parsed, list):
            return [str(k) for k in parsed if str(k).strip()]
        return []
    except Exception:
        return [k.strip() for k in raw.split(",") if k.strip()]


def _caption_window(
    audio_duration: float, intro: float, outro: float
) -> tuple[float, float]:
    """Clamp caption timing so words never start/run past the audio (M19)."""
    intro = max(0.0, float(intro))
    outro = max(0.0, float(outro))
    remaining = max(0.0, float(audio_duration) - intro)
    if remaining <= 0.25:
        return 0.0, 0.0
    voice = min(max(0.0, float(audio_duration) - intro - outro), remaining)
    if voice <= 0.25:
        return 0.0, 0.0
    return intro, voice


def _save_overlay_upload(
    image: UploadFile | None, work_dir: Path, job_id: str
) -> str | None:
    """Validate and save a user-supplied badge image; return its local path."""
    if image is None:
        return None
    content_type = (image.content_type or "").lower()
    suffix = Path(image.filename or "").suffix.lower()
    if not content_type.startswith("image/") or suffix not in ALLOWED_IMAGE_SUFFIXES:
        raise HTTPException(
            status_code=400, detail="overlay_image must be a PNG, JPG or WebP image"
        )
    path = work_dir / f"overlay_{job_id}{suffix}"
    copy_upload_capped(image, path, max_bytes=10 * 1024 * 1024)
    return str(path)


def unwrap_form_value(value):
    """Resolve FastAPI's Form/File default object when called directly."""
    if value is None or isinstance(value, (str, bytes, int, float, bool, list, dict)):
        return value
    return getattr(value, "default", value)


def _motion_keyframes_or_400(raw: object, default_duration: float = 30.0):
    """Parse motion keyframes.

    Accepts:
    - single keyframe array: [{time,scale,...}, ...] (applied to all clips)
    - per-clip array: [[{...}], [{...}], ...]
    Returns list[list[dict]] per clip when per-clip, or a single list[dict] sentinel via {"__all__": [...]} is not used.
    For compatibility returns (mode, value): ("all", [kfs]) or ("per_clip", [[kfs],...])
    """
    raw = unwrap_form_value(raw)
    if raw is None or not str(raw).strip():
        return ("all", [])
    try:
        import json

        from app.services.keyframes import normalize_keyframes

        data = json.loads(raw) if isinstance(raw, str) else raw
        if not isinstance(data, list):
            raise ValueError("motion_keyframes must be a JSON array")
        # per-clip: [[...], ...] where first element is list or null
        is_per_clip = len(data) > 0 and all((isinstance(x, list) or x is None) for x in data)
        if is_per_clip:
            return ("per_clip", data)
        # single list
        return ("all", normalize_keyframes(data, duration_sec=default_duration))
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid motion_keyframes: {exc}") from exc




def _float_list_or_400(raw: Optional[str], n: int, name: str, default: float, lo: float, hi: float):
    if raw is None or not str(raw).strip():
        return [default] * n
    try:
        val = json.loads(raw)
    except Exception:
        raise HTTPException(status_code=400, detail=f"{name} must be valid JSON")
    if isinstance(val, (int, float)):
        return [max(lo, min(hi, float(val)))] * n
    if not isinstance(val, list):
        raise HTTPException(status_code=400, detail=f"{name} must be a number or JSON array")
    out = []
    for i in range(n):
        v = val[i] if i < len(val) else default
        try:
            f = float(v)
        except Exception:
            f = default
        out.append(max(lo, min(hi, f)))
    return out

def _bool_list_or_400(raw: Optional[str], n: int, name: str, default: bool = False):
    if raw is None or not str(raw).strip():
        return [default] * n
    try:
        val = json.loads(raw)
    except Exception:
        raise HTTPException(status_code=400, detail=f"{name} must be valid JSON")
    if isinstance(val, bool):
        return [val] * n
    if not isinstance(val, list):
        raise HTTPException(status_code=400, detail=f"{name} must be a boolean or JSON array")
    out = []
    for i in range(n):
        v = val[i] if i < len(val) else default
        out.append(bool(v))
    return out

def _opt_float_list_or_400(raw: Optional[str], n: int, name: str, lo: float, hi: float):
    if raw is None or not str(raw).strip():
        return [None] * n
    try:
        val = json.loads(raw)
    except Exception:
        raise HTTPException(status_code=400, detail=f"{name} must be valid JSON")
    if isinstance(val, (int, float)):
        v = max(lo, min(hi, float(val)))
        return [v] * n
    if not isinstance(val, list):
        raise HTTPException(status_code=400, detail=f"{name} must be a number or JSON array")
    out = []
    for i in range(n):
        v = val[i] if i < len(val) else None
        if v is None or v == "":
            out.append(None)
            continue
        try:
            out.append(max(lo, min(hi, float(v))))
        except Exception:
            out.append(None)
    return out

def _motion_kfs_for_clip(parsed, clip_index: int, clip_count: int, default_duration: float):
    from app.services.keyframes import normalize_keyframes
    mode, value = parsed
    if mode == "per_clip":
        item = value[clip_index] if clip_index < len(value) else []
        if item is None:
            return []
        return normalize_keyframes(item, duration_sec=default_duration)
    # "all"
    return normalize_keyframes(value, duration_sec=default_duration) if value else []


def _beat_sync_zoom(
    audio_path: str | None = None, bpm: float | None = None
) -> tuple[str | None, float | None]:
    """Build the same beat-synced zoom for /process and /process-batch.

    Accepts either an audio file to analyse or an already-known BPM. Failures are
    non-fatal: callers fall back to the static retention zoom.
    """
    try:
        from app.services.beat_sync_processor import (
            detect_bpm_lightweight,
            get_beat_synced_zoom_expr,
        )

        if bpm is None:
            if not audio_path:
                return None, None
            bpm = detect_bpm_lightweight(audio_path)
        zoom_expr, _ = get_beat_synced_zoom_expr(bpm)
        return zoom_expr, bpm
    except Exception as e:
        logger.warning(
            "Beat-synced zoom setup failed (audio=%s, bpm=%s): %s", audio_path, bpm, e
        )
        return None, None






@router.post("/detect-bpm")
async def detect_bpm_endpoint(
    audio: Optional[UploadFile] = File(None),
    audio_r2_key: Optional[str] = Form(None),
):
    """Detect BPM from an uploaded or stored audio track (best-effort)."""
    if not _media_tools_available():
        raise HTTPException(status_code=503, detail="FFmpeg required for BPM detection")
    if audio is None and not audio_r2_key:
        raise HTTPException(status_code=400, detail="Provide audio file or audio_r2_key")
    job_id = uuid.uuid4().hex
    work_dir = TEMP_AUDIO_DIR / "video_jobs" / job_id
    work_dir.mkdir(parents=True, exist_ok=True)
    try:
        if audio is not None:
            suffix = Path(audio.filename or "audio.mp3").suffix or ".mp3"
            audio_path = work_dir / f"audio{suffix}"
            copy_upload_capped(audio, audio_path)
        else:
            audio_path = Path(download_reference(audio_r2_key, dest=work_dir / f"audio{Path(str(audio_r2_key)).suffix or '.mp3'}"))  # type: ignore[arg-type]
        from app.services.beat_sync_processor import detect_bpm_lightweight
        bpm = float(detect_bpm_lightweight(str(audio_path)))
        # build simple markers for first 120s
        step = 60.0 / max(1.0, bpm)
        markers = []
        t = 0.0
        while t <= 120.0 and len(markers) < 256:
            markers.append(round(t, 3))
            t += step
        return {"bpm": bpm, "markers": markers}
    except HTTPException:
        raise
    except Exception as e:
        logger.warning("BPM detection failed: %s", e)
        raise HTTPException(status_code=500, detail=f"BPM detection failed: {e}")
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)
@router.post("/frame")
async def extract_video_frame(
    clip: UploadFile = File(...),
    timestamp_sec: float = Form(0.0),
):
    """Extract a single frame (JPG) from an uploaded video for cover/thumbnail picking."""
    if not _media_tools_available():
        raise HTTPException(status_code=503, detail="FFmpeg/ffprobe required for frame extraction")
    if not clip.filename:
        raise HTTPException(status_code=400, detail="A video clip is required")
    job_id = uuid.uuid4().hex
    work_dir = TEMP_AUDIO_DIR / "video_jobs" / job_id
    work_dir.mkdir(parents=True, exist_ok=True)
    suffix = Path(clip.filename).suffix or ".mp4"
    raw_path = work_dir / f"frame_src{suffix}"
    out_path = work_dir / f"frame_{job_id}.jpg"
    try:
        copy_upload_capped(clip, raw_path)
        dur = get_duration(str(raw_path))
        ts = max(0.0, min(float(timestamp_sec or 0.0), max(0.0, dur - 0.05)))
        cmd = [
            "ffmpeg", "-nostdin", "-y",
            "-ss", f"{ts:.3f}",
            "-i", str(raw_path),
            "-frames:v", "1",
            "-q:v", "2",
            str(out_path),
        ]
        from app.utils import run_ffmpeg
        run_ffmpeg(cmd, timeout_sec=120)
        if not out_path.exists() or out_path.stat().st_size == 0:
            raise HTTPException(status_code=500, detail="Frame extraction failed")
        return FileResponse(str(out_path), media_type="image/jpeg", filename=f"cover_{ts:.2f}s.jpg")
    finally:
        # keep output only until response is sent? FileResponse needs file; let temp cleanup handle dir later.
        try:
            if raw_path.exists():
                raw_path.unlink()
        except Exception:
            pass
@router.post("/process")
async def process_video(
    clips: List[UploadFile] = File(...),
    audio: Optional[UploadFile] = File(None),
    audio_r2_key: Optional[str] = Form(None),
    aspect_ratio: str = Form(DEFAULT_ASPECT_RATIO),
    trim_end_sec: float = Form(DEFAULT_TRIM_END_SEC),
    trim_start_sec: float = Form(0.0),
    topic: str = Form("Untitled"),
    language: str = Form("en"),
    script_text: Optional[str] = Form(None),
    intro_delay_sec: Optional[float] = Form(None),
    outro_sec: Optional[float] = Form(None),
    words_per_chunk: int = Form(DEFAULT_WORDS_PER_CHUNK),
    upscale_2k: bool = Form(False),
    preview: bool = Form(False),
    loudnorm: bool = Form(False),
    transition: str = Form(DEFAULT_TRANSITION),
    transition_duration_sec: float = Form(DEFAULT_TRANSITION_DURATION_SEC),
    transitions: Optional[str] = Form(None),
    transition_sfx: str = Form(DEFAULT_SFX),
    transition_sfx_level: int = Form(DEFAULT_SFX_LEVEL),
    overlay_image: Optional[UploadFile] = File(None),
    overlay_position: str = Form(DEFAULT_OVERLAY_POSITION),
    overlay_size: int = Form(DEFAULT_OVERLAY_SIZE),
    overlay_opacity: int = Form(DEFAULT_OVERLAY_OPACITY),
    overlay: str = Form(DEFAULT_EFFECT_OVERLAY),
    caption_style: Optional[str] = Form(None),
    lower_third: Optional[str] = Form(None),
    lower_third_duration_sec: float = Form(5.0),
    font_path: Optional[str] = Form(None),
    hook_text: Optional[str] = Form(None),
    hook_duration_sec: float = Form(3.0),
    hook_position: str = Form("top"),
    subtitle_cues_json: Optional[str] = Form(None),
    motion_keyframes: Optional[str] = Form(None),
    clip_speeds: Optional[str] = Form(None),
    clip_reverses: Optional[str] = Form(None),
    clip_volumes: Optional[str] = Form(None),
    clip_trim_starts: Optional[str] = Form(None),
    clip_trim_ends: Optional[str] = Form(None),
    fade_in_sec: float = Form(0.0),
    fade_out_sec: float = Form(0.0),
    brightness: float = Form(0.0),
    contrast: float = Form(1.0),
    saturation: float = Form(1.0),
    vignette: bool = Form(False),
    text_overlay: Optional[str] = Form(None),
    text_overlay_start: float = Form(0.0),
    text_overlay_duration: float = Form(0.0),
    text_overlay_position: str = Form("bottom"),
    text_overlay_font_size: int = Form(42),
    text_overlay_color: str = Form("white"),
    chroma_key: bool = Form(False),
):
    """Trim tail warp, apply 2.5s retention zoom to each clip, stitch, and attach unified audio.

    When script_text is supplied, animated word-by-word captions are burned in
    the same final encode pass (no second video encode). If no unified audio is
    provided, the clips' own audio is preserved and joined.
    """
    if not _media_tools_available():
        raise HTTPException(
            status_code=503, detail="FFmpeg/ffprobe required for video processing"
        )
    if not clips:
        raise HTTPException(
            status_code=400, detail="At least one video clip is required"
        )
    if aspect_ratio not in SAFE_ZONES:
        allowed = ", ".join(f"'{k}'" for k in SAFE_ZONES)
        raise HTTPException(
            status_code=400, detail=f"aspect_ratio must be one of {allowed}"
        )
    trim_end_sec = max(0.0, min(float(trim_end_sec), MAX_TRIM_END_SEC))
    trim_start_sec = max(0.0, float(trim_start_sec or 0.0))
    words_per_chunk = max(1, min(int(words_per_chunk), MAX_WORDS_PER_CHUNK))
    transition, transition_duration_sec, gaps = _transition_settings(
        transition, transition_duration_sec, transitions, len(clips) - 1
    )
    sfx, sfx_level = _sfx_settings(transition_sfx, transition_sfx_level)
    overlay_pos, overlay_size, overlay_opacity = _overlay_settings(
        overlay_position, overlay_size, overlay_opacity
    )
    overlay_fx = _effect_overlay(overlay)
    overlay_path: str | None = None

    job_id = uuid.uuid4().hex
    work_dir = TEMP_AUDIO_DIR / "video_jobs" / job_id
    work_dir.mkdir(parents=True, exist_ok=True)

    processed_paths: list[str] = []
    final_path = str(work_dir / f"final_{job_id}.mp4")
    audio_path: Optional[str] = None

    try:
        # Resolve audio first so BPM can drive beat-synced zooms/cuts.
        if audio is not None:
            a_suffix = Path(audio.filename or "audio.mp3").suffix or ".mp3"
            audio_path = str(work_dir / f"audio_{job_id}{a_suffix}")
            copy_upload_capped(audio, Path(audio_path))
        elif audio_r2_key:
            # Download into the job dir so cleanup is automatic
            audio_path = download_reference(
                audio_r2_key,  # type: ignore[arg-type]
                dest=work_dir / f"audio{Path(audio_r2_key).suffix or '.mp3'}",  # type: ignore[arg-type]
            )

        keep_clip_audio = audio_path is None
        overlay_path = _save_overlay_upload(overlay_image, work_dir, job_id)

        # Best-effort BPM detection for beat-synced zoompan (falls back to static).
        # If explicit motion keyframes are provided, they take precedence.
        motion_kfs_parsed = _motion_keyframes_or_400(motion_keyframes, default_duration=max(1.0, 30.0 - trim_end_sec))
        speeds = _float_list_or_400(clip_speeds, len(clips), "clip_speeds", 1.0, 0.25, 4.0)
        reverses = _bool_list_or_400(clip_reverses, len(clips), "clip_reverses", False)
        volumes = _float_list_or_400(clip_volumes, len(clips), "clip_volumes", 1.0, 0.0, 3.0)
        trim_starts = _opt_float_list_or_400(clip_trim_starts, len(clips), "clip_trim_starts", 0.0, 36000.0)
        trim_ends = _opt_float_list_or_400(clip_trim_ends, len(clips), "clip_trim_ends", 0.0, 36000.0)
        zoom_expr, _ = _beat_sync_zoom(audio_path=audio_path)

        # Save and process clips in received order
        for i, up in enumerate(clips):
            check_cancelled()
            report_progress("clips", 5 + 55 * (i + 1) / max(1, len(clips)))
            suffix = Path(up.filename or f"clip_{i}.mp4").suffix or ".mp4"
            raw_path = str(work_dir / f"raw_{i}{suffix}")
            proc_path = str(work_dir / f"proc_{i}.mp4")
            copy_upload_capped(up, Path(raw_path))
            clip_motion_kfs = _motion_kfs_for_clip(motion_kfs_parsed, i, len(clips), max(0.5, get_duration(raw_path) - trim_end_sec))
            try:
                trim_and_zoom_clip(
                    input_path=raw_path,
                    output_path=proc_path,
                    trim_end_sec=(trim_ends[i] if i < len(trim_ends) and trim_ends[i] is not None else trim_end_sec),
                    trim_start_sec=(trim_starts[i] if i < len(trim_starts) and trim_starts[i] is not None else trim_start_sec),
                    aspect_ratio=aspect_ratio,
                    zoom_expr=zoom_expr,
                    overlay="none",  # applied once at stitch time (H26)
                    preview=preview,
                    keep_audio=keep_clip_audio,
                    motion_keyframes=clip_motion_kfs,
                    speed=speeds[i] if i < len(speeds) else 1.0,
                    reverse_clip=bool(reverses[i]) if i < len(reverses) else False,
                    clip_volume=volumes[i] if i < len(volumes) else 1.0,
                    fade_in_sec=fade_in_sec,
                    fade_out_sec=fade_out_sec,
                    brightness=brightness,
                    contrast=contrast,
                    saturation=saturation,
                    vignette=vignette,
                    text_overlay=text_overlay,
                    text_overlay_start=text_overlay_start,
                    text_overlay_duration=text_overlay_duration,
                    text_overlay_position=text_overlay_position,
                    text_overlay_font_size=text_overlay_font_size,
                    text_overlay_color=text_overlay_color,
                    chroma_key=chroma_key,
                )
            finally:
                Path(raw_path).unlink(missing_ok=True)
            processed_paths.append(proc_path)

        # Optional animated captions: generate ASS before the final merge so
        # libass renders in the same pass (saves a full video encode on CPU).
        ass_path = None
        caption_meta: dict = {}
        style = _text_style_or_400(caption_style)
        lower = _lower_third_or_400(lower_third)
        font_path = _font_path_or_400(font_path)
        hook, hook_duration, hook_pos = _hook_settings(
            hook_text, hook_duration_sec, hook_position
        )
        subtitle_cues = []
        if not isinstance(subtitle_cues_json, str):
            subtitle_cues_json = None
        if subtitle_cues_json and subtitle_cues_json.strip():
            try:
                raw = json.loads(subtitle_cues_json)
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
        cue_timings = subtitle_cues_to_word_timings(subtitle_cues) if subtitle_cues else None
        script = subtitle_cues_to_script(subtitle_cues) if subtitle_cues else (script_text or "")
        if script.strip() or has_lower_third(lower) or hook or cue_timings:
            intro = (
                max(0.0, min(float(intro_delay_sec), MAX_INTRO_SEC))
                if intro_delay_sec is not None
                else DEFAULT_INTRO_SEC
            )
            outro = (
                max(0.0, min(float(outro_sec), MAX_OUTRO_SEC))
                if outro_sec is not None
                else DEFAULT_OUTRO_SEC
            )
            if audio_path:
                audio_duration = get_duration(audio_path)
            else:
                clip_durations = [get_duration(p) for p in processed_paths]
                events = (
                    transition_events(clip_durations, gaps, transition_duration_sec)
                    if len(clip_durations) > 1
                    else []
                )
                audio_duration = max(
                    0.5, sum(clip_durations) - sum(e[2] for e in events)
                )
            intro, voice_duration = _caption_window(audio_duration, intro, outro)
            if cue_timings:
                voice_duration = max(voice_duration, max((t['end'] for t in cue_timings), default=voice_duration))
            ass_path = str(work_dir / "captions.ass")
            generate_word_by_word_ass(
                script_text=script,
                voice_duration=voice_duration,
                ass_output_path=ass_path,
                intro_delay_sec=intro,
                aspect_ratio=aspect_ratio,
                words_per_chunk=words_per_chunk,
                caption_style=style,
                lower_third=lower,
                lower_third_duration_sec=lower_third_duration_sec,
                font_path=font_path,
                hook_text=hook,
                hook_duration_sec=hook_duration,
                hook_position=hook_pos,
                timings=cue_timings,
            )
            timings = cue_timings if cue_timings else time_words(script, voice_duration, intro)
            caption_meta = {
                "word_count": len(timings),
                "chunk_count": chunk_count(len(timings), words_per_chunk),
                "voice_duration_seconds": voice_duration,
                "intro_delay_sec": intro,
                "aspect_ratio": aspect_ratio,
                "caption_style": style,
                "lower_third": lower,
                "lower_third_duration_sec": max(
                    1.0, min(15.0, float(lower_third_duration_sec))
                ),
                "hook_text": hook,
                "hook_duration_sec": hook_duration,
                "hook_position": hook_pos,
            }

        check_cancelled()
        report_progress("stitching", 65)
        stitch_clips_with_audio(
            processed_paths,
            audio_path,
            final_path,
            ass_path=ass_path,
            aspect_ratio=aspect_ratio,
            upscale_2k=upscale_2k,
            loudnorm=loudnorm,
            transition=transition,
            transition_duration_sec=transition_duration_sec,
            transitions=gaps,
            transition_sfx=sfx,
            transition_sfx_level=sfx_level,
            overlay_image_path=overlay_path,
            overlay_position=overlay_pos,
            overlay_size=overlay_size,
            overlay_opacity=overlay_opacity,
            overlay=overlay_fx,
            font_path=font_path,
            preview=preview,
        )

        check_cancelled()
        report_progress("uploading", 92)
        r2_key = build_video_r2_key("Video_Master16x9", language, topic, "mp4")
        url = upload_output(final_path, r2_key)
        duration = get_duration(final_path)

        return {
            "video_r2_key": r2_key,
            "video_url": url,
            "duration_seconds": duration,
            "clips_processed": len(processed_paths),
            "preview": preview,
            "transition_sfx": sfx,
            "transition_sfx_level": sfx_level,
            "overlay": overlay_fx,
            "overlay_image": bool(overlay_path),
            "overlay_position": overlay_pos,
            "overlay_size": overlay_size,
            "overlay_opacity": overlay_opacity,
            **caption_meta,
        }
    except HTTPException:
        raise
    except JobCancelled:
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
            status_code=500, detail=f"Video processing failed: {err[-500:]}"
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Video processing failed: {e}")
    finally:
        # Cleanup job working dir (final was copied/uploaded)
        shutil.rmtree(work_dir, ignore_errors=True)


@router.post("/process-batch")
async def process_video_batch(
    clips: List[UploadFile] = File(...),
    aspect_ratio: str = Form(DEFAULT_ASPECT_RATIO),
    trim_end_sec: float = Form(DEFAULT_TRIM_END_SEC),
    trim_start_sec: float = Form(0.0),
    topic: str = Form("Untitled"),
    language: str = Form("en"),
    audio: Optional[UploadFile] = File(None),
    audio_r2_key: Optional[str] = Form(None),
    bpm: Optional[float] = Form(None),
    keep_audio: bool = Form(False),
    transition: str = Form(DEFAULT_TRANSITION),
    transition_duration_sec: float = Form(DEFAULT_TRANSITION_DURATION_SEC),
    transitions: Optional[str] = Form(None),
    overlay: str = Form(DEFAULT_EFFECT_OVERLAY),
    preview: bool = Form(False),
    motion_keyframes: Optional[str] = Form(None),
    clip_speeds: Optional[str] = Form(None),
    clip_reverses: Optional[str] = Form(None),
    clip_volumes: Optional[str] = Form(None),
    clip_trim_starts: Optional[str] = Form(None),
    clip_trim_ends: Optional[str] = Form(None),
    fade_in_sec: float = Form(0.0),
    fade_out_sec: float = Form(0.0),
    brightness: float = Form(0.0),
    contrast: float = Form(1.0),
    saturation: float = Form(1.0),
    vignette: bool = Form(False),
    text_overlay: Optional[str] = Form(None),
    text_overlay_start: float = Form(0.0),
    text_overlay_duration: float = Form(0.0),
    text_overlay_position: str = Form("bottom"),
    text_overlay_font_size: int = Form(42),
    text_overlay_color: str = Form("white"),
    chroma_key: bool = Form(False),
):
    """Process a batch of clips (trim + zoom) and return one stitched intermediate video.

    Intended for large jobs: frontend can send clips in smaller batches, then call /finalize
    with the returned intermediate keys and the audio track. Pass ``audio``, ``audio_r2_key``
    or ``bpm`` to apply the same beat-synced zoom used by /process; without them the static
    retention zoom is used. Set ``keep_audio`` to preserve and stitch the clips' own audio
    when no unified audio track will be supplied at finalize.
    """
    # Direct calls (e.g. video_jobs) bypass FastAPI Form resolution.
    if not isinstance(keep_audio, bool):
        keep_audio = bool(getattr(keep_audio, "default", False))
    if not isinstance(preview, bool):
        preview = bool(getattr(preview, "default", False))
    if not _media_tools_available():
        raise HTTPException(
            status_code=503, detail="FFmpeg/ffprobe required for video processing"
        )
    if not clips:
        raise HTTPException(
            status_code=400, detail="At least one video clip is required"
        )
    if aspect_ratio not in SAFE_ZONES:
        allowed = ", ".join(f"'{k}'" for k in SAFE_ZONES)
        raise HTTPException(
            status_code=400, detail=f"aspect_ratio must be one of {allowed}"
        )
    trim_end_sec = max(0.0, min(float(trim_end_sec), MAX_TRIM_END_SEC))
    trim_start_sec = max(0.0, float(trim_start_sec or 0.0))
    transition, transition_duration_sec, gaps = _transition_settings(
        transition, transition_duration_sec, transitions, len(clips) - 1
    )
    overlay_fx = _effect_overlay(overlay)

    job_id = uuid.uuid4().hex
    work_dir = TEMP_AUDIO_DIR / "video_jobs" / job_id
    work_dir.mkdir(parents=True, exist_ok=True)

    processed_paths: list[str] = []
    batch_path = str(work_dir / f"batch_{job_id}.mp4")

    try:
        # Optional audio/BPM makes large-job clips match the direct /process path.
        batch_audio_path: str | None = None
        if audio is not None:
            a_suffix = Path(audio.filename or "audio.mp3").suffix or ".mp3"
            batch_audio_path = str(work_dir / f"audio{job_id}{a_suffix}")
            copy_upload_capped(audio, Path(batch_audio_path))
        elif audio_r2_key:
            batch_audio_path = download_reference(
                audio_r2_key,
                dest=work_dir / f"audio{Path(audio_r2_key).suffix or '.mp3'}",
            )
        zoom_expr, bpm_used = _beat_sync_zoom(audio_path=batch_audio_path, bpm=bpm)
        motion_kfs_parsed = _motion_keyframes_or_400(motion_keyframes, default_duration=max(1.0, 30.0 - trim_end_sec))
        speeds = _float_list_or_400(clip_speeds, len(clips), "clip_speeds", 1.0, 0.25, 4.0)
        reverses = _bool_list_or_400(clip_reverses, len(clips), "clip_reverses", False)
        volumes = _float_list_or_400(clip_volumes, len(clips), "clip_volumes", 1.0, 0.0, 3.0)
        trim_starts = _opt_float_list_or_400(clip_trim_starts, len(clips), "clip_trim_starts", 0.0, 36000.0)
        trim_ends = _opt_float_list_or_400(clip_trim_ends, len(clips), "clip_trim_ends", 0.0, 36000.0)

        for i, up in enumerate(clips):
            check_cancelled()
            report_progress("clips", 5 + 65 * (i + 1) / max(1, len(clips)))
            suffix = Path(up.filename or f"clip_{i}.mp4").suffix or ".mp4"
            raw_path = str(work_dir / f"raw_{i}{suffix}")
            proc_path = str(work_dir / f"proc_{i}.mp4")
            copy_upload_capped(up, Path(raw_path))
            try:
                dur = max(0.5, get_duration(raw_path) - ((trim_starts[i] if i < len(trim_starts) and trim_starts[i] is not None else trim_start_sec)) - ((trim_ends[i] if i < len(trim_ends) and trim_ends[i] is not None else trim_end_sec)))
                clip_motion_kfs = _motion_kfs_for_clip(motion_kfs_parsed, i, len(clips), dur)
                trim_and_zoom_clip(
                    input_path=raw_path,
                    output_path=proc_path,
                    trim_end_sec=(trim_ends[i] if i < len(trim_ends) and trim_ends[i] is not None else trim_end_sec),
                    trim_start_sec=(trim_starts[i] if i < len(trim_starts) and trim_starts[i] is not None else trim_start_sec),
                    aspect_ratio=aspect_ratio,
                    zoom_expr=zoom_expr,
                    overlay="none",
                    preview=preview,
                    keep_audio=keep_audio,
                    motion_keyframes=clip_motion_kfs,
                    speed=speeds[i] if i < len(speeds) else 1.0,
                    reverse_clip=bool(reverses[i]) if i < len(reverses) else False,
                    clip_volume=volumes[i] if i < len(volumes) else 1.0,
                    fade_in_sec=fade_in_sec,
                    fade_out_sec=fade_out_sec,
                    brightness=brightness,
                    contrast=contrast,
                    saturation=saturation,
                    vignette=vignette,
                    text_overlay=text_overlay,
                    text_overlay_start=text_overlay_start,
                    text_overlay_duration=text_overlay_duration,
                    text_overlay_position=text_overlay_position,
                    text_overlay_font_size=text_overlay_font_size,
                    text_overlay_color=text_overlay_color,
                    chroma_key=chroma_key,
                )
            except Exception as e:
                raise HTTPException(
                    status_code=500, detail=f"Failed processing clip {i + 1}: {e}"
                )
            finally:
                Path(raw_path).unlink(missing_ok=True)
            processed_paths.append(proc_path)

        check_cancelled()
        report_progress("stitching", 75)
        if keep_audio:
            stitch_clips_with_clip_audio(
                processed_paths,
                batch_path,
                transition=transition,
                transition_duration_sec=transition_duration_sec,
                transitions=gaps,
                overlay=overlay_fx,
            )
        else:
            stitch_silent_clips(
                processed_paths,
                batch_path,
                transition=transition,
                transition_duration_sec=transition_duration_sec,
                transitions=gaps,
                overlay=overlay_fx,
            )

        check_cancelled()
        report_progress("uploading", 92)
        r2_key = build_video_r2_key("Video_Batch", language, topic, "mp4")
        url = upload_output(batch_path, r2_key)
        duration = get_duration(batch_path)

        return {
            "video_r2_key": r2_key,
            "video_url": url,
            "duration_seconds": duration,
            "clips_processed": len(processed_paths),
            "intermediate": True,
            "preview": preview,
            "bpm": bpm_used,
            "zoom_synced": zoom_expr is not None,
        }
    except HTTPException:
        raise
    except JobCancelled:
        raise
    except subprocess.CalledProcessError as e:
        err = (
            (e.stderr or b"").decode("utf-8", errors="ignore")
            if isinstance(e.stderr, (bytes, bytearray))
            else str(e)
        )
        raise HTTPException(
            status_code=500, detail=f"Video batch processing failed: {err[-500:]}"
        )
    except Exception as e:
        raise HTTPException(
            status_code=500, detail=f"Video batch processing failed: {e}"
        )
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)


@router.post("/finalize")
async def finalize_video(
    video_r2_keys: str = Form(...),
    audio: Optional[UploadFile] = File(None),
    audio_r2_key: Optional[str] = Form(None),
    aspect_ratio: str = Form(DEFAULT_ASPECT_RATIO),
    topic: str = Form("Untitled"),
    language: str = Form("en"),
    script_text: Optional[str] = Form(None),
    intro_delay_sec: Optional[float] = Form(None),
    outro_sec: Optional[float] = Form(None),
    words_per_chunk: int = Form(DEFAULT_WORDS_PER_CHUNK),
    upscale_2k: bool = Form(False),
    preview: bool = Form(False),
    loudnorm: bool = Form(False),
    transition: str = Form(DEFAULT_TRANSITION),
    transition_duration_sec: float = Form(DEFAULT_TRANSITION_DURATION_SEC),
    transitions: Optional[str] = Form(None),
    transition_sfx: str = Form(DEFAULT_SFX),
    transition_sfx_level: int = Form(DEFAULT_SFX_LEVEL),
    overlay_image: Optional[UploadFile] = File(None),
    overlay_position: str = Form(DEFAULT_OVERLAY_POSITION),
    overlay_size: int = Form(DEFAULT_OVERLAY_SIZE),
    overlay_opacity: int = Form(DEFAULT_OVERLAY_OPACITY),
    overlay: str = Form(DEFAULT_EFFECT_OVERLAY),
    caption_style: Optional[str] = Form(None),
    lower_third: Optional[str] = Form(None),
    lower_third_duration_sec: float = Form(5.0),
    font_path: Optional[str] = Form(None),
    hook_text: Optional[str] = Form(None),
    hook_duration_sec: float = Form(3.0),
    hook_position: str = Form("top"),
    subtitle_cues_json: Optional[str] = Form(None),
):
    """Finalize one or more processed/intermediate video segments with unified audio (and optional captions).

    If no unified audio is provided, the segments' own audio is preserved.
    """
    if not _media_tools_available():
        raise HTTPException(
            status_code=503, detail="FFmpeg/ffprobe required for video processing"
        )
    if aspect_ratio not in SAFE_ZONES:
        allowed = ", ".join(f"'{k}'" for k in SAFE_ZONES)
        raise HTTPException(
            status_code=400, detail=f"aspect_ratio must be one of {allowed}"
        )
    words_per_chunk = max(1, min(int(words_per_chunk), MAX_WORDS_PER_CHUNK))

    try:
        keys_raw = json.loads(video_r2_keys)
        if isinstance(keys_raw, str):
            segment_keys = [keys_raw] if keys_raw.strip() else []
        elif isinstance(keys_raw, list):
            segment_keys = [str(k) for k in keys_raw if str(k).strip()]
        else:
            segment_keys = []
    except Exception:
        # fallback: comma-separated
        segment_keys = [k.strip() for k in video_r2_keys.split(",") if k.strip()]

    if not segment_keys:
        raise HTTPException(
            status_code=400, detail="At least one video segment key is required"
        )
    transition, transition_duration_sec, gaps = _transition_settings(
        transition, transition_duration_sec, transitions, len(segment_keys) - 1
    )
    sfx, sfx_level = _sfx_settings(transition_sfx, transition_sfx_level)
    overlay_pos, overlay_size, overlay_opacity = _overlay_settings(
        overlay_position, overlay_size, overlay_opacity
    )
    overlay_fx = _effect_overlay(overlay)
    overlay_path: str | None = None

    job_id = uuid.uuid4().hex
    work_dir = TEMP_AUDIO_DIR / "video_jobs" / job_id
    work_dir.mkdir(parents=True, exist_ok=True)

    final_path = str(work_dir / f"final_{job_id}.mp4")
    audio_path: Optional[str] = None
    segment_paths: list[str] = []

    try:
        # Resolve audio
        if audio is not None:
            a_suffix = Path(audio.filename or "audio.mp3").suffix or ".mp3"
            audio_path = str(work_dir / f"audio_{job_id}{a_suffix}")
            copy_upload_capped(audio, Path(audio_path))
        elif audio_r2_key:
            audio_path = download_reference(
                audio_r2_key,  # type: ignore[arg-type]
                dest=work_dir / f"audio{Path(audio_r2_key).suffix or '.mp3'}",  # type: ignore[arg-type]
            )

        overlay_path = _save_overlay_upload(overlay_image, work_dir, job_id)

        # Download segment videos in order
        for i, key in enumerate(segment_keys):
            check_cancelled()
            report_progress("downloading", 5 + 25 * (i + 1) / max(1, len(segment_keys)))
            seg_path = download_reference(
                key, dest=work_dir / f"seg_{i}{Path(key).suffix or '.mp4'}"
            )
            segment_paths.append(seg_path)

        ass_path = None
        caption_meta: dict = {}
        style = _text_style_or_400(caption_style)
        lower = _lower_third_or_400(lower_third)
        font_path = _font_path_or_400(font_path)
        hook, hook_duration, hook_pos = _hook_settings(
            hook_text, hook_duration_sec, hook_position
        )
        subtitle_cues = []
        if not isinstance(subtitle_cues_json, str):
            subtitle_cues_json = None
        if subtitle_cues_json and subtitle_cues_json.strip():
            try:
                raw = json.loads(subtitle_cues_json)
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
        cue_timings = subtitle_cues_to_word_timings(subtitle_cues) if subtitle_cues else None
        script = subtitle_cues_to_script(subtitle_cues) if subtitle_cues else (script_text or "")
        if script.strip() or has_lower_third(lower) or hook or cue_timings:
            intro = (
                max(0.0, min(float(intro_delay_sec), MAX_INTRO_SEC))
                if intro_delay_sec is not None
                else DEFAULT_INTRO_SEC
            )
            outro = (
                max(0.0, min(float(outro_sec), MAX_OUTRO_SEC))
                if outro_sec is not None
                else DEFAULT_OUTRO_SEC
            )
            if audio_path:
                audio_duration = get_duration(audio_path)
            else:
                clip_durations = [get_duration(p) for p in segment_paths]
                events = (
                    transition_events(clip_durations, gaps, transition_duration_sec)
                    if len(clip_durations) > 1
                    else []
                )
                audio_duration = max(
                    0.5, sum(clip_durations) - sum(e[2] for e in events)
                )
            intro, voice_duration = _caption_window(audio_duration, intro, outro)
            if cue_timings:
                voice_duration = max(voice_duration, max((t['end'] for t in cue_timings), default=voice_duration))
            ass_path = str(work_dir / "captions.ass")
            generate_word_by_word_ass(
                script_text=script,
                voice_duration=voice_duration,
                ass_output_path=ass_path,
                intro_delay_sec=intro,
                aspect_ratio=aspect_ratio,
                words_per_chunk=words_per_chunk,
                caption_style=style,
                lower_third=lower,
                lower_third_duration_sec=lower_third_duration_sec,
                font_path=font_path,
                hook_text=hook,
                hook_duration_sec=hook_duration,
                hook_position=hook_pos,
                timings=cue_timings,
            )
            timings = cue_timings if cue_timings else time_words(script, voice_duration, intro)
            caption_meta = {
                "word_count": len(timings),
                "chunk_count": chunk_count(len(timings), words_per_chunk),
                "voice_duration_seconds": voice_duration,
                "intro_delay_sec": intro,
                "aspect_ratio": aspect_ratio,
                "caption_style": style,
                "lower_third": lower,
                "lower_third_duration_sec": max(
                    1.0, min(15.0, float(lower_third_duration_sec))
                ),
                "hook_text": hook,
                "hook_duration_sec": hook_duration,
                "hook_position": hook_pos,
            }

        check_cancelled()
        report_progress("stitching", 35)
        stitch_clips_with_audio(
            segment_paths,
            audio_path,
            final_path,
            ass_path=ass_path,
            aspect_ratio=aspect_ratio,
            upscale_2k=upscale_2k,
            loudnorm=loudnorm,
            transition=transition,
            transition_duration_sec=transition_duration_sec,
            transitions=gaps,
            transition_sfx=sfx,
            transition_sfx_level=sfx_level,
            overlay_image_path=overlay_path,
            overlay_position=overlay_pos,
            overlay_size=overlay_size,
            overlay_opacity=overlay_opacity,
            overlay=overlay_fx,
            font_path=font_path,
            preview=preview,
        )

        check_cancelled()
        report_progress("uploading", 92)
        r2_key = build_video_r2_key("Video_Master16x9", language, topic, "mp4")
        url = upload_output(final_path, r2_key)
        duration = get_duration(final_path)

        return {
            "video_r2_key": r2_key,
            "video_url": url,
            "duration_seconds": duration,
            "clips_processed": len(segment_paths),
            "preview": preview,
            "transition_sfx": sfx,
            "transition_sfx_level": sfx_level,
            "overlay": overlay_fx,
            "overlay_image": bool(overlay_path),
            "overlay_position": overlay_pos,
            "overlay_size": overlay_size,
            "overlay_opacity": overlay_opacity,
            **caption_meta,
        }
    except HTTPException:
        raise
    except JobCancelled:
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
            status_code=500, detail=f"Video finalize failed: {err[-500:]}"
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Video finalize failed: {e}")
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)


_ALLOWED_CUT_VIDEO_EXTS = {".mp4", ".mov", ".webm"}


@router.post("/cut")
def cut_video(
    video: Optional[UploadFile] = File(None),
    video_r2_key: Optional[str] = Form(None),
    remove_start_sec: float = Form(...),
    remove_end_sec: float = Form(...),
    snap_to_beat: bool = Form(True),
    topic: str = Form("Untitled"),
    language: str = Form("en"),
):
    """Remove a time interval from a video and return the remaining clip."""
    if not _media_tools_available():
        raise HTTPException(
            status_code=503, detail="FFmpeg/ffprobe required for video cutting"
        )
    saved_key = (video_r2_key or "").strip()
    if video is None and not saved_key:
        raise HTTPException(
            status_code=400, detail="Provide a video file or video_r2_key"
        )
    if video is not None and saved_key:
        raise HTTPException(
            status_code=400, detail="Provide a file or a saved key, not both"
        )

    job_id = uuid.uuid4().hex
    work_dir = TEMP_AUDIO_DIR / "cut_jobs" / job_id
    work_dir.mkdir(parents=True, exist_ok=True)
    try:
        if video is not None:
            suffix = Path(video.filename or "").suffix.lower()
            if suffix not in _ALLOWED_CUT_VIDEO_EXTS:
                raise HTTPException(
                    status_code=400,
                    detail="Unsupported video type. Use MP4, MOV or WebM.",
                )
            src_path = work_dir / f"source{suffix}"
            _, prefix = copy_upload_capped(video, src_path)
            try:
                validate_video_upload(
                    video.filename or f"source{suffix}", video.content_type, prefix
                )
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
            src = str(src_path)
        else:
            if ".." in saved_key:
                raise HTTPException(status_code=400, detail="Invalid video key")
            suffix = Path(saved_key).suffix.lower()
            if suffix not in _ALLOWED_CUT_VIDEO_EXTS:
                suffix = ".mp4"
            try:
                src = download_reference(saved_key, dest=work_dir / f"source{suffix}")
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
            except RuntimeError as exc:
                raise HTTPException(
                    status_code=404, detail=f"Video key not found: {saved_key}"
                ) from exc

        result = cut_media(
            src,
            str(work_dir / "cut.mp4"),
            remove_start_sec,
            remove_end_sec,
            "video",
            snap_to_beat=snap_to_beat,
        )
        r2_key = build_video_r2_key("Video_Cut", language, topic, "mp4")
        url = upload_output(str(work_dir / "cut.mp4"), r2_key)
        return {
            "video_r2_key": r2_key,
            "video_url": url,
            "duration_seconds": result.duration_seconds,
            "removed_start_sec": result.removed_start_sec,
            "removed_end_sec": result.removed_end_sec,
        }
    except HTTPException:
        raise
    except (CutValidationError, MediaCutError) as exc:
        status = 400 if isinstance(exc, CutValidationError) else 500
        raise HTTPException(
            status_code=status, detail=f"Video cut failed: {exc}"
        ) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Video cut failed: {exc}") from exc
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)
