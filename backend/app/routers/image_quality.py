"""Improve a single image: Fast (OpenCV/Pillow) or Pro (optional Real-ESRGAN)."""

from __future__ import annotations

import shutil
import uuid
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile

from app.auth import require_user as require_api_key
from app.config import MEDIA_QUALITY_ASYNC_MP
from app.rate_limit import rate_limit
from app.routers import media_quality_common as mqc
from app.services.media_quality import (
    IMAGE_STEPS,
    normalize_factor,
    normalize_mode,
    normalize_output_format,
    normalize_range,
    parse_steps,
    preset_settings,
)

router = APIRouter(
    prefix="/api/v1/image-quality",
    tags=["image-quality"],
    dependencies=[Depends(require_api_key), Depends(rate_limit)],
)


def _image_params(
    *,
    mode: Any,
    steps: Any,
    denoise: Any,
    denoise_strength: Any,
    sharpen: Any,
    sharpen_amount: Any,
    sharpen_sigma: Any,
    upscale: Any,
    upscale_factor: Any,
    upscale_algorithm: Any,
    color_correct: Any,
    clip_limit: Any,
    white_balance: Any,
    output_format: Any,
    preset: Any,
    topic: Any,
    language: Any,
    background: Any,
) -> dict[str, Any]:
    steps_value = mqc.unwrap_form_value(steps)
    if steps_value in (None, ""):
        selected: Any = [
            name
            for name, enabled in (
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
        preset_settings("image", mqc.unwrap_form_value(preset))
        ordered_steps = parse_steps(selected, IMAGE_STEPS)
        enabled = set(ordered_steps)
        return {
            "mode": normalize_mode(mqc.unwrap_form_value(mode)),
            "steps": ordered_steps,
            "denoise": "denoise" in enabled,
            "denoise_strength": normalize_range(
                "denoise_strength", mqc.unwrap_form_value(denoise_strength), 1, 20
            ),
            "sharpen": "sharpen" in enabled,
            "sharpen_amount": normalize_range(
                "sharpen_amount", mqc.unwrap_form_value(sharpen_amount), 0, 3
            ),
            "sharpen_sigma": normalize_range(
                "sharpen_sigma", mqc.unwrap_form_value(sharpen_sigma), 0.3, 5
            ),
            "upscale": "upscale" in enabled,
            "upscale_factor": normalize_factor(mqc.unwrap_form_value(upscale_factor)),
            "upscale_algorithm": str(
                mqc.unwrap_form_value(upscale_algorithm) or "lanczos"
            ).lower(),
            "color_correct": "color" in enabled,
            "clip_limit": normalize_range(
                "clip_limit", mqc.unwrap_form_value(clip_limit), 0, 5
            ),
            "white_balance": bool(mqc.unwrap_form_value(white_balance)),
            "output_format": normalize_output_format(
                mqc.unwrap_form_value(output_format)
            ),
            "preset": str(mqc.unwrap_form_value(preset) or "natural").lower(),
            "topic": str(mqc.unwrap_form_value(topic) or "Untitled"),
            "language": str(mqc.unwrap_form_value(language) or "en"),
            "background": bool(mqc.unwrap_form_value(background)),
        }
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


async def _handle_image(
    request: Request,
    image: UploadFile,
    params: dict[str, Any],
) -> Any:
    image = mqc.unwrap_form_value(image)
    if image is None:
        raise HTTPException(400, "Upload one image")
    job_id = uuid.uuid4().hex
    work = mqc.new_work_dir(job_id)
    source = (
        work / f"input_{job_id}{Path(image.filename or 'image.png').suffix or '.png'}"
    )
    queued = False
    try:
        mqc.save_media_upload(image, source, "image")
        megapixels = mqc.probe_image(source)["megapixels"]
        force_background = (
            params["background"]
            or params["mode"] == "pro"
            or megapixels > MEDIA_QUALITY_ASYNC_MP
        )
        spec = {"input_path": str(source)}
        if force_background:
            response = await mqc.submit_media_quality_job(
                request, "image-quality", work, source, params
            )
            queued = True
            return response
        return mqc.render_media_quality("image-quality", work, spec, params)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    finally:
        # Background jobs keep their work dir until the worker finishes.
        if not queued:
            shutil.rmtree(work, ignore_errors=True)


@router.post("/process")
async def improve_image_endpoint(
    request: Request,
    image: UploadFile = File(...),
    mode: str = Form("fast"),
    steps: str | None = Form(None),
    denoise: bool = Form(True),
    denoise_strength: float = Form(6.0),
    sharpen: bool = Form(True),
    sharpen_amount: float = Form(0.9),
    sharpen_sigma: float = Form(1.0),
    upscale: bool = Form(True),
    upscale_factor: float = Form(2),
    upscale_algorithm: str = Form("lanczos"),
    color_correct: bool = Form(True),
    clip_limit: float = Form(2.0),
    white_balance: bool = Form(True),
    output_format: str = Form("source"),
    preset: str = Form("natural"),
    topic: str = Form("Untitled"),
    language: str = Form("en"),
    background: bool = Form(False),
):
    """Enhance an image now, or return a 202 job for large/Pro requests."""
    params = _image_params(
        mode=mode,
        steps=steps,
        denoise=denoise,
        denoise_strength=denoise_strength,
        sharpen=sharpen,
        sharpen_amount=sharpen_amount,
        sharpen_sigma=sharpen_sigma,
        upscale=upscale,
        upscale_factor=upscale_factor,
        upscale_algorithm=upscale_algorithm,
        color_correct=color_correct,
        clip_limit=clip_limit,
        white_balance=white_balance,
        output_format=output_format,
        preset=preset,
        topic=topic,
        language=language,
        background=background,
    )
    return await _handle_image(request, image, params)


@router.post("/jobs")
async def submit_image_job(
    request: Request,
    image: UploadFile = File(...),
    mode: str = Form("fast"),
    steps: str | None = Form(None),
    denoise: bool = Form(True),
    denoise_strength: float = Form(6.0),
    sharpen: bool = Form(True),
    sharpen_amount: float = Form(0.9),
    sharpen_sigma: float = Form(1.0),
    upscale: bool = Form(True),
    upscale_factor: float = Form(2),
    upscale_algorithm: str = Form("lanczos"),
    color_correct: bool = Form(True),
    clip_limit: float = Form(2.0),
    white_balance: bool = Form(True),
    output_format: str = Form("source"),
    preset: str = Form("natural"),
    topic: str = Form("Untitled"),
    language: str = Form("en"),
    background: bool = Form(True),
):
    """Always queue an image enhancement as a background job."""
    params = _image_params(
        mode=mode,
        steps=steps,
        denoise=denoise,
        denoise_strength=denoise_strength,
        sharpen=sharpen,
        sharpen_amount=sharpen_amount,
        sharpen_sigma=sharpen_sigma,
        upscale=upscale,
        upscale_factor=upscale_factor,
        upscale_algorithm=upscale_algorithm,
        color_correct=color_correct,
        clip_limit=clip_limit,
        white_balance=white_balance,
        output_format=output_format,
        preset=preset,
        topic=topic,
        language=language,
        background=True,
    )
    return await _handle_image(request, image, params)


@router.get("/jobs/{job_id}")
async def image_job_status(job_id: str, request: Request):
    job = mqc.get_job_store().get(job_id, mqc.owner_of(request))
    if job is None:
        raise HTTPException(404, "Job not found")
    return job.snapshot()


@router.post("/jobs/{job_id}/cancel")
@router.delete("/jobs/{job_id}")
async def cancel_image_job(job_id: str, request: Request):
    store = mqc.get_job_store()
    job = store.get(job_id, mqc.owner_of(request))
    if job is None:
        raise HTTPException(404, "Job not found")
    if not store.cancel(job):
        raise HTTPException(409, "Job already finished")
    return {"job_id": job_id, "status": "cancelled"}
