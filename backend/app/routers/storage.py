import logging
import math
import shutil
import time
import uuid
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from pydantic import BaseModel, Field

from app.config import (
    DEFAULT_INTRO_SEC,
    DEFAULT_OUTRO_SEC,
    MAX_INTRO_SEC,
    MAX_OUTRO_SEC,
    MAX_UPLOAD_BYTES,
    TEMP_AUDIO_DIR,
)
from app.services.audio_processor import (
    SFX_KINDS,
    _ffmpeg_available,
    analyze_reference,
    generate_sfx,
    get_duration,
    join_audio_files,
    mix_voice_with_music,
    transform_audio,
)
from app.services.beat_sync_processor import (
    detect_bpm_lightweight,
    get_beat_synced_zoom_expr,
)
from app.services.media_cut import CutValidationError, MediaCutError, cut_media
from app.services.naming_utils import build_speech_r2_key
from app.services.r2_storage import (
    delete_object,
    download_reference,
    public_url,
    upload_output,
)
from app.services.upload_validation import (
    brand_font_key,
    copy_stream_capped,
    copy_upload_capped,
    resolve_brand_font_path,
    scan_upload_stream,
    validate_audio_upload,
)
from app.auth import require_user as require_api_key
from app.rate_limit import rate_limit
from PIL import ImageFont

router = APIRouter(
    prefix="/api/v1",
    tags=["storage"],
    dependencies=[Depends(require_api_key), Depends(rate_limit)],
)


@router.get("/media/url")
def refresh_media_url(key: str):
    """Return a fresh (re-signed) URL for a previously generated object key.

    Generated files are kept on disk/R2 until the user removes them; this
    endpoint lets the frontend obtain a non-expired URL for an old entry.
    """
    if not key or ".." in key:
        raise HTTPException(status_code=400, detail="Invalid key")
    try:
        return {"url": public_url(key), "key": key}
    except Exception as e:
        raise HTTPException(status_code=404, detail=f"Media not found: {e}")


logger = logging.getLogger(__name__)


def _cleanup_dir(path: Path) -> None:
    try:
        shutil.rmtree(path)
    except Exception as e:
        logger.warning("Cleanup failed for %s: %s", path, e)


def _cleanup_file(path: str | Path) -> None:
    try:
        Path(path).unlink(missing_ok=True)
    except Exception as e:
        logger.warning("Could not remove temporary file %s: %s", path, e)


def _safe_local_path(key: str) -> Path:
    root = TEMP_AUDIO_DIR.resolve()
    dest = (root / key).resolve()
    if dest != root and not dest.is_relative_to(root):
        raise HTTPException(status_code=400, detail="Invalid upload key")
    return dest


_ALLOWED_AUDIO_EXTS = {".wav", ".mp3", ".webm", ".m4a", ".ogg", ".flac", ".aac", ".mp4"}
_ALLOWED_AUDIO_CT_PREFIXES = (
    "audio/",
    "video/mp4",
    "video/webm",
    "application/octet-stream",
)


@router.put("/local-upload/{key:path}")
async def local_upload(key: str, request: Request):
    """Local dev fallback: accept uploaded files when R2 is not configured."""
    dest = _safe_local_path(key)
    suffix = dest.suffix.lower()
    content_type = (
        (request.headers.get("content-type") or "").split(";")[0].strip().lower()
    )
    if suffix not in _ALLOWED_AUDIO_EXTS:
        raise HTTPException(status_code=400, detail="Unsupported upload file type")
    if content_type and not any(
        content_type == p or content_type.startswith(p)
        for p in _ALLOWED_AUDIO_CT_PREFIXES
    ):
        raise HTTPException(status_code=400, detail="Unsupported upload content type")

    content_length = request.headers.get("content-length")
    if content_length:
        try:
            if int(content_length) > MAX_UPLOAD_BYTES:
                raise HTTPException(
                    status_code=413,
                    detail=f"Upload too large (max {MAX_UPLOAD_BYTES // (1024 * 1024)} MB)",
                )
        except ValueError:
            pass

    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".uploading")
    try:
        # Stream, cap, and hash in one pass; never hold the full file in RAM (M39).
        size, sha256_hex, prefix = await copy_stream_capped(request.stream(), tmp)
        validate_audio_upload(dest.name, content_type, prefix)
        scan_upload_stream(dest.name, content_type, size, sha256_hex)
        # Publish only after validation/scan succeeds (H40).
        tmp.replace(dest)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except HTTPException:
        raise
    except Exception:
        raise
    finally:
        tmp.unlink(missing_ok=True)
    return {"ok": True, "key": key, "bytes": size}


class MixRequest(BaseModel):
    voice_r2_key: str = Field(..., min_length=1)
    music_r2_key: Optional[str] = Field(
        None, description="Layer 3: background music bed (ducked)"
    )
    music_volume: float = Field(0.18, ge=0.0, le=1.0)
    ambient_r2_key: Optional[str] = Field(
        None, description="Layer 2: ambient texture/risers (steady)"
    )
    ambient_volume: float = Field(0.08, ge=0.0, le=1.0)
    intro_ms: int = Field(
        int(DEFAULT_INTRO_SEC * 1000), ge=0, le=int(MAX_INTRO_SEC * 1000)
    )
    outro_sec: float = Field(DEFAULT_OUTRO_SEC, ge=0.0, le=MAX_OUTRO_SEC)


def _resolve_audio_key(key: str, dest: Optional[Path] = None) -> str:
    local = _safe_local_path(key)
    if local.exists():
        return str(local)
    try:
        return download_reference(key, dest=dest)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except RuntimeError as e:
        # A missing audio key is a client input problem, not a server failure.
        raise HTTPException(
            status_code=404, detail=f"Audio key not found: {key}"
        ) from e


@router.post("/mix")
def mix(req: MixRequest):
    """Mix/master speech (L1) with optional ambient (L2, steady) and/or music (L3, auto-ducked). Voice-only mastering supported."""
    if not _ffmpeg_available():
        raise HTTPException(status_code=503, detail="FFmpeg required for mixing")

    job_id = uuid.uuid4().hex
    work_dir = TEMP_AUDIO_DIR / "mix_jobs" / job_id
    work_dir.mkdir(parents=True, exist_ok=True)
    out_path = str(work_dir / f"mixed_{job_id}.mp3")

    try:
        voice_path = _resolve_audio_key(req.voice_r2_key, dest=work_dir / "voice.mp3")
        music_path = (
            _resolve_audio_key(req.music_r2_key, dest=work_dir / "music.mp3")
            if req.music_r2_key
            else None
        )
        ambient_path = (
            _resolve_audio_key(req.ambient_r2_key, dest=work_dir / "ambient.mp3")
            if req.ambient_r2_key
            else None
        )

        mix_voice_with_music(
            voice_path=voice_path,
            output_path=out_path,
            music_path=music_path,
            music_volume=req.music_volume,
            intro_ms=req.intro_ms,
            outro_sec=req.outro_sec,
            ambient_path=ambient_path,
            ambient_volume=req.ambient_volume,
        )

        r2_key = f"outputs/mixed_{job_id}.mp3"
        url = upload_output(out_path, r2_key)
        return {
            "audio_r2_key": r2_key,
            "audio_url": url,
            "duration_seconds": get_duration(out_path),
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Mix failed: {e}")
    finally:
        _cleanup_dir(work_dir)


class TransformRequest(BaseModel):
    audio_r2_key: str = Field(..., min_length=1)
    speed: float = Field(1.0, ge=0.25, le=4.0)
    pitch_semitones: float = Field(0.0, ge=-12.0, le=12.0)
    volume: float = Field(1.0, ge=0.0, le=4.0)
    output_format: str = Field("mp3", pattern="^(mp3|wav)$")


@router.post("/audio/transform")
def transform(req: TransformRequest):
    """Export a transformed copy: tempo, pitch shift, and/or volume."""
    if not _ffmpeg_available():
        raise HTTPException(
            status_code=503, detail="FFmpeg required for audio transform"
        )

    job_id = uuid.uuid4().hex
    work_dir = TEMP_AUDIO_DIR / "transform_jobs" / job_id
    work_dir.mkdir(parents=True, exist_ok=True)
    ext = ".wav" if req.output_format == "wav" else ".mp3"
    out_path = str(work_dir / f"xf_{job_id}{ext}")
    try:
        src = _resolve_audio_key(req.audio_r2_key, dest=work_dir / f"source{ext}")
        transform_audio(
            src,
            out_path,
            speed=req.speed,
            volume=req.volume,
            output_format=req.output_format,
            pitch_semitones=req.pitch_semitones,
        )
        r2_key = f"outputs/xf_{job_id}{ext}"
        url = upload_output(out_path, r2_key)
        return {
            "audio_r2_key": r2_key,
            "audio_url": url,
            "duration_seconds": get_duration(out_path),
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Transform failed: {e}")
    finally:
        _cleanup_dir(work_dir)


@router.post("/audio/transform/upload")
def transform_upload(
    audio: UploadFile = File(...),
    speed: float = Form(1.0),
    pitch_semitones: float = Form(0.0),
    volume: float = Form(1.0),
    output_format: str = Form("mp3"),
):
    """Upload audio and export a transformed copy: tempo, pitch, and/or volume."""
    if not _ffmpeg_available():
        raise HTTPException(status_code=503, detail="FFmpeg required for audio transform")
    suffix = Path(audio.filename or "").suffix.lower()
    if suffix not in _ALLOWED_AUDIO_EXTS:
        raise HTTPException(
            status_code=400,
            detail="Unsupported audio type. Use MP3, WAV, M4A, OGG, FLAC, AAC or WebM.",
        )
    fmt = output_format if output_format in ("mp3", "wav") else "mp3"
    for name, value, lo, hi in (
        ("speed", speed, 0.25, 4.0),
        ("pitch_semitones", pitch_semitones, -12.0, 12.0),
        ("volume", volume, 0.0, 4.0),
    ):
        if not math.isfinite(float(value)) or not (lo <= float(value) <= hi):
            raise HTTPException(status_code=400, detail=f"{name} must be between {lo:g} and {hi:g}")
    job_id = uuid.uuid4().hex
    work_dir = TEMP_AUDIO_DIR / "transform_jobs" / job_id
    work_dir.mkdir(parents=True, exist_ok=True)
    src_path = work_dir / f"source{suffix}"
    ext = ".wav" if fmt == "wav" else ".mp3"
    out_path = str(work_dir / f"xf_{job_id}{ext}")
    try:
        _, prefix = copy_upload_capped(audio, src_path)
        try:
            validate_audio_upload(
                audio.filename or f"source{suffix}", audio.content_type, prefix
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        transform_audio(
            str(src_path),
            out_path,
            speed=speed,
            volume=volume,
            output_format=fmt,
            pitch_semitones=pitch_semitones,
        )
        r2_key = f"outputs/xf_{job_id}{ext}"
        url = upload_output(out_path, r2_key)
        return {
            "audio_r2_key": r2_key,
            "audio_url": url,
            "duration_seconds": get_duration(out_path),
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Transform failed: {e}")
    finally:
        _cleanup_dir(work_dir)


class JoinRequest(BaseModel):
    audio_keys: list[str] = Field(..., min_length=2, max_length=20)
    gap_ms: int = Field(0, ge=0, le=10_000)
    crossfade_ms: int = Field(0, ge=0, le=2_000)
    output_format: str = Field("mp3", pattern="^(mp3|wav)$")


@router.post("/audio/join")
def join(req: JoinRequest):
    """Join 2+ audio files in order into a single downloadable file."""
    if not _ffmpeg_available():
        raise HTTPException(status_code=503, detail="FFmpeg required for joining audio")

    keys = [k.strip() for k in req.audio_keys if isinstance(k, str) and k.strip()]
    if len(keys) < 2:
        raise HTTPException(
            status_code=400, detail="Provide at least 2 audio files to join"
        )
    if len(keys) > 20:
        raise HTTPException(
            status_code=400, detail="At most 20 audio files can be joined at once"
        )

    job_id = uuid.uuid4().hex
    work_dir = TEMP_AUDIO_DIR / "join_jobs" / job_id
    work_dir.mkdir(parents=True, exist_ok=True)
    ext = ".wav" if req.output_format == "wav" else ".mp3"
    out_path = str(work_dir / f"joined_{job_id}{ext}")
    try:
        local_paths: list[str] = []
        for i, key in enumerate(keys):
            local_paths.append(
                _resolve_audio_key(
                    key, dest=work_dir / f"part_{i}{Path(key).suffix or '.bin'}"
                )
            )

        join_audio_files(
            local_paths,
            out_path,
            gap_ms=req.gap_ms,
            crossfade_ms=req.crossfade_ms,
        )
        r2_key = f"outputs/joined_{job_id}{ext}"
        url = upload_output(out_path, r2_key)
        return {
            "audio_r2_key": r2_key,
            "audio_url": url,
            "duration_seconds": get_duration(out_path),
            "parts": len(local_paths),
        }
    except HTTPException:
        raise
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Join failed: {e}")
    finally:
        _cleanup_dir(work_dir)


class AnalyzeRequest(BaseModel):
    key: str = Field(..., min_length=1)


@router.post("/audio/analyze")
def analyze(req: AnalyzeRequest):
    """Analyze an uploaded/reference audio file and return quality metrics + hints."""
    temp_dest = TEMP_AUDIO_DIR / f"analyze_{uuid.uuid4().hex}"
    path: str | None = None
    try:
        path = _resolve_audio_key(req.key, dest=temp_dest)
        return analyze_reference(path)
    except HTTPException:
        raise
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Analyze failed: {e}")
    finally:
        # Delete only our own temp copy, never the user's source file (H37).
        if path and Path(path).resolve() == temp_dest.resolve():
            _cleanup_file(path)


class BpmRequest(BaseModel):
    key: str = Field(..., min_length=1)


@router.post("/audio/bpm")
def bpm(req: BpmRequest):
    """Detect the dominant BPM of an audio track and suggest a beat cycle."""
    temp_dest = TEMP_AUDIO_DIR / f"bpm_{uuid.uuid4().hex}"
    path: str | None = None
    try:
        path = _resolve_audio_key(req.key, dest=temp_dest)
        detected = detect_bpm_lightweight(path)
        _, cycle_sec = get_beat_synced_zoom_expr(detected)
        return {"bpm": detected, "cycle_sec": cycle_sec}
    except HTTPException:
        raise
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"BPM detection failed: {e}")
    finally:
        if path and Path(path).resolve() == temp_dest.resolve():
            _cleanup_file(path)


class SfxRequest(BaseModel):
    kind: str = Field(..., min_length=1)
    duration_sec: float | None = Field(None, ge=0.15, le=5.0)
    output_format: str = Field("mp3", pattern="^(mp3|wav)$")


@router.post("/audio/sfx")
def create_sfx(req: SfxRequest):
    """Generate a short sound effect locally and return it as a stored audio file."""
    if not _ffmpeg_available():
        raise HTTPException(
            status_code=503, detail="FFmpeg required for SFX generation"
        )
    kind = str(req.kind or "").strip().lower()
    if kind not in SFX_KINDS:
        raise HTTPException(
            status_code=400, detail=f"kind must be one of: {', '.join(SFX_KINDS)}"
        )

    job_id = uuid.uuid4().hex
    work_dir = TEMP_AUDIO_DIR / "sfx_jobs" / job_id
    work_dir.mkdir(parents=True, exist_ok=True)
    ext = ".wav" if req.output_format == "wav" else ".mp3"
    out_path = str(work_dir / f"sfx_{kind}_{job_id}{ext}")
    try:
        generate_sfx(kind, out_path, duration_sec=req.duration_sec)
        r2_key = f"outputs/sfx_{kind}_{job_id}{ext}"
        url = upload_output(out_path, r2_key)
        return {
            "kind": kind,
            "audio_r2_key": r2_key,
            "audio_url": url,
            "duration_seconds": get_duration(out_path),
        }
    except HTTPException:
        raise
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"SFX generation failed: {e}")
    finally:
        _cleanup_dir(work_dir)


_FONT_MAX_BYTES = 5 * 1024 * 1024
_FONT_MAX_FILES = 64
_FONT_TTL_SEC = 30 * 24 * 3600


def _remove_brand_font(path: Path) -> None:
    """Drop a pruned font locally and its persisted object-storage copy."""
    path.unlink(missing_ok=True)
    try:
        delete_object(brand_font_key(path.name))
    except Exception as e:
        logger.warning("Brand-font object cleanup skipped: %s", e)


def _prune_brand_fonts(fonts_dir: Path) -> None:
    """Bound brand-font storage by both count and age (M38)."""
    try:
        files = [
            p
            for p in fonts_dir.iterdir()
            if p.is_file() and p.suffix.lower() in {".ttf", ".otf"}
        ]
        files.sort(key=lambda p: p.stat().st_mtime)
        now = time.time()
        for p in files:
            if now - p.stat().st_mtime > _FONT_TTL_SEC:
                _remove_brand_font(p)
        files = [p for p in files if p.exists()]
        for p in files[: max(0, len(files) - _FONT_MAX_FILES)]:
            _remove_brand_font(p)
    except Exception as e:
        logger.warning("Brand-font cleanup failed: %s", e)


@router.post("/fonts/upload")
async def upload_brand_font(font: UploadFile = File(...)):
    """Upload a brand font (.ttf/.otf) for thumbnails/captions."""
    name = Path(font.filename or "").name
    suffix = Path(name).suffix.lower()
    if suffix not in {".ttf", ".otf"}:
        raise HTTPException(status_code=400, detail="Font must be .ttf or .otf")
    fonts_dir = TEMP_AUDIO_DIR / "brand_fonts"
    fonts_dir.mkdir(parents=True, exist_ok=True)
    _prune_brand_fonts(fonts_dir)
    font_id = uuid.uuid4().hex
    dest = fonts_dir / f"{font_id}{suffix}"
    try:
        copy_upload_capped(font, dest, max_bytes=_FONT_MAX_BYTES)
        family, style = ImageFont.truetype(str(dest), 24).getname()
    except HTTPException:
        dest.unlink(missing_ok=True)
        raise
    except Exception:
        dest.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail="Invalid font file")
    # Keep a copy outside the ephemeral temp dir so a restart/redeploy does not
    # turn the saved path into "Brand font not found". If object storage is not
    # available, keep the local path so the current session still works.
    key = brand_font_key(dest.name)
    persisted_path = key
    try:
        upload_output(str(dest), key)
    except Exception as e:
        persisted_path = str(dest)
        logger.warning("Brand-font persistence skipped; using local path: %s", e)
    return {
        # A stable key works across replicas and rebuilds; the resolver restores
        # it into the local temp dir when rendering.
        "font_path": persisted_path,
        "font_name": family or Path(name).stem,
        "font_style": style or "",
    }


class BrandFontCheckRequest(BaseModel):
    font_path: str


@router.post("/fonts/check")
def check_brand_font(font: BrandFontCheckRequest):
    """Report whether a saved brand font still resolves (restoring if needed)."""
    try:
        available = resolve_brand_font_path(font.font_path) is not None
    except ValueError:
        available = False
    return {"available": available}


class AudioCutRequest(BaseModel):
    audio_r2_key: str = Field(..., min_length=1)
    remove_start_sec: float = Field(..., ge=0)
    remove_end_sec: float = Field(..., gt=0)
    snap_to_beat: bool = True
    topic: str = Field("Untitled")
    language: str = Field("en")


def _audio_cut_errors(exc: Exception) -> HTTPException:
    if isinstance(exc, CutValidationError):
        return HTTPException(status_code=400, detail=str(exc))
    if isinstance(exc, MediaCutError):
        return HTTPException(status_code=500, detail=f"Audio cut failed: {exc}")
    return HTTPException(status_code=500, detail=f"Audio cut failed: {exc}")


def _finish_audio_cut(
    src: str,
    work_dir: Path,
    remove_start_sec: float,
    remove_end_sec: float,
    topic: str,
    language: str,
    snap_to_beat: bool = True,
) -> dict:
    final_path = work_dir / "cut.mp3"
    try:
        result = cut_media(
            src,
            str(final_path),
            remove_start_sec,
            remove_end_sec,
            "audio",
            snap_to_beat=snap_to_beat,
        )
        r2_key = build_speech_r2_key("cut", language, topic, "mp3")
        url = upload_output(str(final_path), r2_key)
    except (CutValidationError, MediaCutError) as exc:
        raise _audio_cut_errors(exc) from exc
    except Exception as exc:
        raise _audio_cut_errors(exc) from exc
    return {
        "audio_r2_key": r2_key,
        "audio_url": url,
        "duration_seconds": result.duration_seconds,
        "removed_start_sec": result.removed_start_sec,
        "removed_end_sec": result.removed_end_sec,
    }


@router.post("/audio/cut")
def cut_audio(req: AudioCutRequest):
    """Remove a time interval from a saved audio file, keeping the remainder."""
    if not _ffmpeg_available():
        raise HTTPException(status_code=503, detail="FFmpeg required for audio cutting")
    key = req.audio_r2_key.strip()
    if not key or ".." in key:
        raise HTTPException(status_code=400, detail="Invalid audio key")

    job_id = uuid.uuid4().hex
    work_dir = TEMP_AUDIO_DIR / "audio_cut_jobs" / job_id
    work_dir.mkdir(parents=True, exist_ok=True)
    try:
        ext = Path(key).suffix.lower()
        if ext not in _ALLOWED_AUDIO_EXTS:
            ext = ".mp3"
        src = _resolve_audio_key(key, dest=work_dir / f"source{ext}")
        return _finish_audio_cut(
            src,
            work_dir,
            req.remove_start_sec,
            req.remove_end_sec,
            req.topic,
            req.language,
            req.snap_to_beat,
        )
    finally:
        _cleanup_dir(work_dir)


@router.post("/audio/cut/upload")
def cut_audio_upload(
    audio: UploadFile = File(...),
    remove_start_sec: float = Form(...),
    remove_end_sec: float = Form(...),
    snap_to_beat: bool = Form(True),
    topic: str = Form("Untitled"),
    language: str = Form("en"),
):
    """Upload an audio file and remove a time interval from it."""
    if not _ffmpeg_available():
        raise HTTPException(status_code=503, detail="FFmpeg required for audio cutting")
    suffix = Path(audio.filename or "").suffix.lower()
    if suffix not in _ALLOWED_AUDIO_EXTS:
        raise HTTPException(
            status_code=400,
            detail="Unsupported audio type. Use MP3, WAV, M4A, OGG, FLAC, AAC or WebM.",
        )

    job_id = uuid.uuid4().hex
    work_dir = TEMP_AUDIO_DIR / "audio_cut_jobs" / job_id
    work_dir.mkdir(parents=True, exist_ok=True)
    src_path = work_dir / f"source{suffix}"
    try:
        _, prefix = copy_upload_capped(audio, src_path)
        try:
            validate_audio_upload(
                audio.filename or f"source{suffix}", audio.content_type, prefix
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return _finish_audio_cut(
            str(src_path),
            work_dir,
            remove_start_sec,
            remove_end_sec,
            topic,
            language,
            snap_to_beat,
        )
    finally:
        _cleanup_dir(work_dir)
