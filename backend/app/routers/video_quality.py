"""Improve a single video with one ordered FFmpeg filtergraph (or optional Pro AI)."""

from __future__ import annotations

import shutil
import uuid
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile

from app.auth import require_user as require_api_key
from app.config import (
    MEDIA_QUALITY_ASYNC_VIDEO_SEC,
    MEDIA_QUALITY_MAX_VIDEO_DURATION_SEC,
)
from app.rate_limit import rate_limit
from app.routers import media_quality_common as mqc
from app.services.audio_processor import _media_tools_available
from app.services.export_presets import normalize_export_preset
from app.services.media_quality import (
    VIDEO_STEPS,
    normalize_factor,
    normalize_mode,
    normalize_range,
    parse_steps,
    preset_settings,
)
from app.services.r2_storage import download_reference
from app.services.video_quality_processor import probe_video

router = APIRouter(
    prefix="/api/v1/video-quality",
    tags=["video-quality"],
    dependencies=[Depends(require_api_key), Depends(rate_limit)],
)


def _video_params(
    *,
    mode: Any,
    steps: Any,
    denoise: Any,
    denoise_strength: Any,
    sharpen: Any,
    sharpen_amount: Any,
    upscale: Any,
    upscale_factor: Any,
    color_correct: Any,
    color_strength: Any,
    stabilize: Any,
    loudnorm: Any,
    preset: Any,
    topic: Any,
    language: Any,
    background: Any,
    export_quality: Any = None,
) -> dict[str, Any]:
    steps_value = mqc.unwrap_form_value(steps)
    if steps_value in (None, ""):
        selected: Any = [
            name
            for name, enabled in (
                ("stabilize", mqc.unwrap_form_value(stabilize)),
                ("denoise", mqc.unwrap_form_value(denoise)),
                ("sharpen", mqc.unwrap_form_value(sharpen)),
                ("upscale", mqc.unwrap_form_value(upscale)),
                ("color", mqc.unwrap_form_value(color_correct)),
            )
            if enabled
        ]
    else:
        selected = steps_value
    try:
        preset_settings("video", mqc.unwrap_form_value(preset))
        normalize_export_preset(mqc.unwrap_form_value(export_quality))
        ordered_steps = parse_steps(selected, VIDEO_STEPS)
        enabled = set(ordered_steps)
        return {
            "mode": normalize_mode(mqc.unwrap_form_value(mode)),
            "steps": ordered_steps,
            "denoise": "denoise" in enabled,
            "denoise_strength": normalize_range(
                "denoise_strength", mqc.unwrap_form_value(denoise_strength), 0, 1
            ),
            "sharpen": "sharpen" in enabled,
            "sharpen_amount": normalize_range(
                "sharpen_amount", mqc.unwrap_form_value(sharpen_amount), 0, 2
            ),
            "upscale": "upscale" in enabled,
            "upscale_factor": normalize_factor(mqc.unwrap_form_value(upscale_factor)),
            "color_correct": "color" in enabled,
            "color_strength": normalize_range(
                "color_strength", mqc.unwrap_form_value(color_strength), 0, 1
            ),
            "stabilize": "stabilize" in enabled,
            "loudnorm": bool(mqc.unwrap_form_value(loudnorm)),
            "preset": str(mqc.unwrap_form_value(preset) or "social").lower(),
            "export_quality": str(mqc.unwrap_form_value(export_quality) or "default"),
            "topic": str(mqc.unwrap_form_value(topic) or "Untitled"),
            "language": str(mqc.unwrap_form_value(language) or "en"),
            "background": bool(mqc.unwrap_form_value(background)),
        }
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


async def _handle_video(
    request: Request,
    video: UploadFile | None,
    video_r2_key: str | None,
    params: dict[str, Any],
) -> Any:
    if not _media_tools_available():
        raise HTTPException(503, "FFmpeg/ffprobe required for video processing")
    video = mqc.unwrap_form_value(video)
    video_r2_key = mqc.unwrap_form_value(video_r2_key)
    if video is None and not video_r2_key:
        raise HTTPException(400, "Upload a video or choose one from your saved files")
    if video is not None and video_r2_key:
        raise HTTPException(
            400, "Provide either a video upload or a saved video, not both"
        )

    job_id = uuid.uuid4().hex
    work = mqc.new_work_dir(job_id)
    suffix = (
        Path(video_r2_key or "").suffix.lower()
        or Path(video.filename or "").suffix.lower()
        or ".mp4"
    )
    if suffix not in {".mp4", ".mov", ".webm"}:
        suffix = ".mp4"
    source = work / f"input_{job_id}{suffix}"
    queued = False
    try:
        if video is not None:
            mqc.save_media_upload(video, source, "video")
        else:
            try:
                download_reference(video_r2_key, dest=source)  # type: ignore[arg-type]
            except Exception as exc:
                raise HTTPException(
                    400, f"Could not load saved video: {type(exc).__name__}"
                ) from exc
            if not source.is_file():
                raise HTTPException(400, "Saved video was not found")

        try:
            probe = probe_video(str(source))
        except (ValueError, RuntimeError) as exc:
            raise HTTPException(400, str(exc)) from exc
        if probe["duration"] > MEDIA_QUALITY_MAX_VIDEO_DURATION_SEC:
            raise HTTPException(
                400,
                f"Video is too long ({probe['duration']:.0f}s); max is "
                f"{MEDIA_QUALITY_MAX_VIDEO_DURATION_SEC}s",
            )
        force_background = (
            params["background"]
            or params["mode"] == "pro"
            or probe["duration"] > MEDIA_QUALITY_ASYNC_VIDEO_SEC
        )
        spec = {"input_path": str(source)}
        if force_background:
            response = await mqc.submit_media_quality_job(
                request, "video-quality", work, source, params
            )
            queued = True
            return response
        return mqc.render_media_quality("video-quality", work, spec, params)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    finally:
        if not queued:
            shutil.rmtree(work, ignore_errors=True)


@router.post("/process")
async def improve_video_endpoint(
    request: Request,
    video: UploadFile | None = File(None),
    video_r2_key: str | None = Form(None),
    mode: str = Form("fast"),
    steps: str | None = Form(None),
    denoise: bool = Form(True),
    denoise_strength: float = Form(0.5),
    sharpen: bool = Form(True),
    sharpen_amount: float = Form(0.7),
    upscale: bool = Form(True),
    upscale_factor: float = Form(2),
    color_correct: bool = Form(True),
    color_strength: float = Form(0.5),
    stabilize: bool = Form(False),
    loudnorm: bool = Form(False),
    preset: str = Form("social"),
    topic: str = Form("Untitled"),
    language: str = Form("en"),
    background: bool = Form(False),
    export_quality: str = Form("default"),
):
    """Enhance a video now, or return a 202 job for long/Pro requests."""
    params = _video_params(
        mode=mode,
        steps=steps,
        denoise=denoise,
        denoise_strength=denoise_strength,
        sharpen=sharpen,
        sharpen_amount=sharpen_amount,
        upscale=upscale,
        upscale_factor=upscale_factor,
        color_correct=color_correct,
        color_strength=color_strength,
        stabilize=stabilize,
        loudnorm=loudnorm,
        preset=preset,
        topic=topic,
        language=language,
        background=background,
        export_quality=export_quality,
    )
    return await _handle_video(request, video, video_r2_key, params)


@router.post("/jobs")
async def submit_video_quality_job(
    request: Request,
    video: UploadFile | None = File(None),
    video_r2_key: str | None = Form(None),
    mode: str = Form("fast"),
    steps: str | None = Form(None),
    denoise: bool = Form(True),
    denoise_strength: float = Form(0.5),
    sharpen: bool = Form(True),
    sharpen_amount: float = Form(0.7),
    upscale: bool = Form(True),
    upscale_factor: float = Form(2),
    color_correct: bool = Form(True),
    color_strength: float = Form(0.5),
    stabilize: bool = Form(False),
    loudnorm: bool = Form(False),
    preset: str = Form("social"),
    topic: str = Form("Untitled"),
    language: str = Form("en"),
    background: bool = Form(True),
    export_quality: str = Form("default"),
):
    """Always queue a video enhancement as a background job."""
    params = _video_params(
        mode=mode,
        steps=steps,
        denoise=denoise,
        denoise_strength=denoise_strength,
        sharpen=sharpen,
        sharpen_amount=sharpen_amount,
        upscale=upscale,
        upscale_factor=upscale_factor,
        color_correct=color_correct,
        color_strength=color_strength,
        stabilize=stabilize,
        loudnorm=loudnorm,
        preset=preset,
        topic=topic,
        language=language,
        background=True,
        export_quality=export_quality,
    )
    return await _handle_video(request, video, video_r2_key, params)


@router.get("/jobs/{job_id}")
async def video_quality_job_status(job_id: str, request: Request):
    job = mqc.get_job_store().get(job_id, mqc.owner_of(request))
    if job is None:
        raise HTTPException(404, "Job not found")
    return job.snapshot()


@router.post("/jobs/{job_id}/cancel")
@router.delete("/jobs/{job_id}")
async def cancel_video_quality_job(job_id: str, request: Request):
    store = mqc.get_job_store()
    job = store.get(job_id, mqc.owner_of(request))
    if job is None:
        raise HTTPException(404, "Job not found")
    if not store.cancel(job):
        raise HTTPException(409, "Job already finished")
    return {"job_id": job_id, "status": "cancelled"}
