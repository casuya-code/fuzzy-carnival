"""Shared plumbing for the image-quality and video-quality routers.

Mirrors the existing photo/video router conventions: capped uploads, magic-byte
sniffing, R2/local output fallback, owner-scoped bounded jobs and cooperative
progress/cancellation via ``job_context``.
"""

from __future__ import annotations

import asyncio
import hashlib
import shutil
import time
from pathlib import Path
from typing import Any

from fastapi import HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse
from PIL import Image

from app.config import MAX_UPLOAD_BYTES, TEMP_AUDIO_DIR
from app.observability import record
from app.services.image_quality_processor import improve_image
from app.services.job_context import (
    JobCancelled,
    JobContext,
    check_cancelled,
    report_progress,
    reset_job_context,
    set_job_context,
)
from app.services.media_quality_jobs import get_media_quality_job_store
from app.services.naming_utils import build_video_r2_key
from app.services.r2_storage import upload_output
from app.services.upload_validation import (
    copy_upload_capped,
    sniff_audio_type,
    sniff_image_type,
    validate_image_upload,
)
from app.services.user_store import verify_access_token
from app.services.video_jobs import VideoJobStore, bind_job_owner, clear_job_owner
from app.services.video_quality_processor import improve_video

MAX_IMAGE_BYTES = 25 * 1024 * 1024
MAX_VIDEO_BYTES = MAX_UPLOAD_BYTES
JOB_ROOT = TEMP_AUDIO_DIR / "media_quality_jobs"

_TASKS: set[asyncio.Task] = set()

IMAGE_SERVICE_KEYS = (
    "mode",
    "steps",
    "denoise",
    "denoise_strength",
    "sharpen",
    "sharpen_amount",
    "sharpen_sigma",
    "upscale",
    "upscale_factor",
    "upscale_algorithm",
    "color_correct",
    "clip_limit",
    "white_balance",
    "output_format",
)
VIDEO_SERVICE_KEYS = (
    "mode",
    "steps",
    "denoise",
    "denoise_strength",
    "sharpen",
    "sharpen_amount",
    "upscale",
    "upscale_factor",
    "color_correct",
    "color_strength",
    "stabilize",
    "loudnorm",
    "export_quality",
)


def unwrap_form_value(value: Any) -> Any:
    """Allow direct router calls with FastAPI's Form/File default wrappers."""
    if value is None or isinstance(value, (str, bytes, int, float, bool, list, dict)):
        return value
    return getattr(value, "default", value)


def get_job_store() -> VideoJobStore:
    """Single seam for routers, workers and tests to reach the quality store."""
    return get_media_quality_job_store()


def owner_of(request: Request) -> str:
    """Hash the verified token subject, never the raw credential."""
    auth = request.headers.get("authorization") or ""
    if auth.lower().startswith("bearer "):
        token = auth[7:].strip()
        payload = verify_access_token(token)
        if payload:
            return hashlib.sha256(f"user:{payload.get('id')}".encode()).hexdigest()[:16]
        return hashlib.sha256(f"bearer:{token}".encode()).hexdigest()[:16]
    key = request.headers.get("x-api-key") or ""
    if key:
        return hashlib.sha256(f"key:{key}".encode()).hexdigest()[:16]
    host = request.client.host if request.client else "anonymous"
    return hashlib.sha256(f"host:{host}".encode()).hexdigest()[:16]


def validate_image_upload_file(
    filename: str, content_type: str | None, prefix: bytes
) -> None:
    normalized = (content_type or "").lower()
    suffix = Path(filename or "").suffix.lower()
    if not normalized.startswith("image/") or suffix not in {
        ".png",
        ".jpg",
        ".jpeg",
        ".webp",
    }:
        raise HTTPException(400, "image must be a PNG, JPG or WebP file")
    if sniff_image_type(prefix) is None:
        raise HTTPException(400, "Uploaded file does not look like a supported image")
    try:
        validate_image_upload(filename, normalized, prefix)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


def validate_video_upload_file(
    filename: str, content_type: str | None, prefix: bytes
) -> None:
    suffix = Path(filename or "").suffix.lower().lstrip(".")
    if suffix not in {"mp4", "mov", "webm"}:
        raise HTTPException(400, "video must be an MP4, MOV or WebM file")
    sniffed = sniff_audio_type(prefix)
    if suffix == "webm":
        valid = sniffed == "webm"
    else:
        # QuickTime .mov and MP4 both start with an ftyp box (detected as mp4).
        valid = sniffed == "mp4"
    if not valid:
        raise HTTPException(400, "Uploaded video type does not match its content")


def save_media_upload(upload: UploadFile, dest: Path, kind: str) -> int:
    limit = MAX_IMAGE_BYTES if kind == "image" else MAX_VIDEO_BYTES
    size, prefix = copy_upload_capped(upload, dest, max_bytes=limit)
    if kind == "image":
        validate_image_upload_file(upload.filename or "", upload.content_type, prefix)
    else:
        validate_video_upload_file(upload.filename or "", upload.content_type, prefix)
    return size


def probe_image(path: str | Path) -> dict[str, Any]:
    try:
        with Image.open(path) as image:
            width, height = image.size
    except Exception as exc:
        raise ValueError(f"Could not read image metadata: {exc}") from exc
    if width <= 0 or height <= 0:
        raise ValueError("Image has no readable dimensions")
    return {"width": width, "height": height, "megapixels": width * height / 1_000_000}


def new_work_dir(job_id: str, suffix: str = "") -> Path:
    work = JOB_ROOT / f"{job_id}{suffix}"
    work.mkdir(parents=True, exist_ok=True)
    return work


def _service_params(kind: str, params: dict[str, Any]) -> dict[str, Any]:
    keys = IMAGE_SERVICE_KEYS if kind == "image-quality" else VIDEO_SERVICE_KEYS
    return {key: params[key] for key in keys if key in params}


def render_media_quality(
    kind: str,
    work_dir: Path,
    spec: dict[str, Any],
    params: dict[str, Any],
) -> dict[str, Any]:
    """Enhance one saved input, upload it, and return a result payload."""
    input_path = Path(spec["input_path"])
    if kind == "image-quality":
        output_path = work_dir / "enhanced_output"
        meta = improve_image(
            str(input_path), str(output_path), **_service_params(kind, params)
        )
        variant, default_ext = "Image_Quality", "png"
        url_key = "image_url"
    elif kind == "video-quality":
        output_path = work_dir / "enhanced_output.mp4"
        svc = _service_params(kind, params)
        if "export_quality" in svc and "export_preset" not in svc:
            svc["export_preset"] = svc.pop("export_quality")
        meta = improve_video(
            str(input_path),
            str(output_path),
            str(work_dir),
            **svc,
        )
        variant, default_ext = "Video_Quality", "mp4"
        url_key = "video_url"
    else:
        raise ValueError(f"Unknown media quality job kind: {kind}")

    actual = Path(meta["output_path"])
    extension = actual.suffix.lstrip(".").lower() or default_ext
    check_cancelled()
    report_progress("uploading", 92)
    r2_key = build_video_r2_key(
        variant,
        str(params.get("language") or "en"),
        str(params.get("topic") or "Untitled"),
        extension,
    )
    url = upload_output(str(actual), r2_key)
    result = {
        **meta,
        "r2_key": r2_key,
        "url": url,
        url_key: url,
    }
    if kind == "image-quality":
        result["video_r2_key"] = r2_key
        result["video_url"] = url
    return result


async def _execute(
    job_id: str,
    kind: str,
    work_dir: Path,
    spec: dict[str, Any],
    params: dict[str, Any],
) -> None:
    store = get_job_store()
    job = store.get(job_id)
    if job is None:
        shutil.rmtree(work_dir, ignore_errors=True)
        return

    def progress(stage: str, pct: float) -> None:
        store.update(job, stage=stage, progress=pct)

    token = set_job_context(JobContext(job.cancel_event, progress, kind=kind))
    started = time.perf_counter()
    try:
        if job.cancel_event.is_set():
            raise JobCancelled()
        store.update(job, status="running", stage="starting", progress=1)
        result = await asyncio.to_thread(
            render_media_quality, kind, work_dir, spec, params
        )
        if job.cancel_event.is_set():
            raise JobCancelled()
        record(
            "media_quality.render",
            (time.perf_counter() - started) * 1000,
            kind=kind,
            status="ok",
        )
        store.finish(job, status="succeeded", result=result)
    except JobCancelled:
        record(
            "media_quality.render",
            (time.perf_counter() - started) * 1000,
            kind=kind,
            status="cancelled",
        )
        store.finish(job, status="cancelled")
    except ValueError as exc:
        record(
            "media_quality.render",
            (time.perf_counter() - started) * 1000,
            kind=kind,
            status="failed",
        )
        store.finish(job, status="failed", error=str(exc), error_status=400)
    except Exception as exc:
        record(
            "media_quality.render",
            (time.perf_counter() - started) * 1000,
            kind=kind,
            status="failed",
        )
        store.finish(
            job, status="failed", error=f"{type(exc).__name__}: {exc}", error_status=500
        )
    finally:
        reset_job_context(token)
        shutil.rmtree(work_dir, ignore_errors=True)


def _status_url(kind: str, job_id: str) -> str:
    prefix = "image-quality" if kind == "image-quality" else "video-quality"
    return f"/api/v1/{prefix}/jobs/{job_id}"


async def submit_media_quality_job(
    request: Request,
    kind: str,
    work_dir: Path,
    input_path: Path,
    params: dict[str, Any],
) -> JSONResponse:
    store = get_job_store()
    owner = owner_of(request)
    token = bind_job_owner(owner)
    try:
        if not store.acquire_slot():
            raise HTTPException(429, "Another media quality render is already running")
        job = store.create(kind, owner)
        spec = {
            "input_path": str(input_path),
            "filename": input_path.name,
        }
        task = asyncio.create_task(_execute(job.id, kind, work_dir, spec, params))
        _TASKS.add(task)
        task.add_done_callback(_TASKS.discard)
        return JSONResponse(
            {
                "job_id": job.id,
                "status": job.status,
                "status_url": _status_url(kind, job.id),
            },
            status_code=202,
        )
    finally:
        clear_job_owner(token)


async def drain_media_quality_jobs() -> None:
    tasks = list(_TASKS)
    for task in tasks:
        if not task.done():
            task.cancel()
    if tasks:
        await asyncio.gather(*tasks, return_exceptions=True)
