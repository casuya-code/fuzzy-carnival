"""Improve a single still image: denoise → sharpen → upscale → color correct.

OpenCV is the fast engine and is imported lazily so environments with only the
base test dependencies still import the app. Real-ESRGAN is optional, enabled by
``ENABLE_MEDIA_QUALITY_AI`` with an explicit model path, and always tiled.
"""

from __future__ import annotations

import gc
import time
from pathlib import Path
from typing import Any

from PIL import Image, ImageEnhance, ImageFilter, ImageStat

from app.config import (
    ENABLE_MEDIA_QUALITY_AI,
    MEDIA_QUALITY_AI_MODEL_PATH,
    MEDIA_QUALITY_MAX_INPUT_MP,
)
from app.services.job_context import check_cancelled, report_progress
from app.services.media_quality import (
    IMAGE_STEPS,
    capped_dimensions,
    normalize_factor,
    normalize_mode,
    normalize_output_format,
    normalize_range,
    parse_steps,
)

_SUPPORTED_EXT = {"png", "jpg", "jpeg", "webp"}


def _load_cv2():
    try:
        import cv2  # type: ignore

        return cv2, None
    except Exception as exc:  # pragma: no cover - depends on optional install
        return None, str(exc)


def load_ai_upsampler():
    """Build a tiled RealESRGANer; caller must drop the reference when done."""
    if not ENABLE_MEDIA_QUALITY_AI:
        raise RuntimeError("Media Quality Pro is disabled")
    if not MEDIA_QUALITY_AI_MODEL_PATH:
        raise RuntimeError("MEDIA_QUALITY_AI_MODEL_PATH is not configured")

    from basicsr.archs.rrdbnet_arch import RRDBNet  # type: ignore
    from realesrgan import RealESRGANer  # type: ignore

    model = RRDBNet(
        num_in_ch=3,
        num_out_ch=3,
        num_feat=64,
        num_block=23,
        num_grow_ch=32,
        scale=4,
    )
    return RealESRGANer(
        scale=4,
        model_path=MEDIA_QUALITY_AI_MODEL_PATH,
        model=model,
        tile=400,
        tile_pad=10,
        pre_pad=0,
        half=False,
    )


def _release_ai_upsampler(upsampler: Any) -> None:
    del upsampler
    gc.collect()
    try:
        import torch  # type: ignore

        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except Exception:
        pass


def _downscaled_size(width: int, height: int) -> tuple[int, int, float]:
    limit = MEDIA_QUALITY_MAX_INPUT_MP * 1_000_000
    scale = min(1.0, (limit / max(1, width * height)) ** 0.5)
    return max(1, round(width * scale)), max(1, round(height * scale)), scale


def _cv2_steps(cv2, img, steps: list[str], opts: dict[str, Any], meta: dict[str, Any]):
    import numpy as np  # base dependency; imported here for clarity

    denoise_strength = int(round(opts["denoise_strength"]))
    sharpen_amount = opts["sharpen_amount"]
    sharpen_sigma = opts["sharpen_sigma"]
    factor = opts["factor"]
    algorithm = opts["algorithm"]

    upsampler = None
    try:
        for index, step in enumerate(steps):
            check_cancelled()
            report_progress(step, 8 + 72 * (index + 1) / max(1, len(steps)))

            if step == "denoise":
                h = min(20, max(1, denoise_strength))
                img = cv2.fastNlMeansDenoisingColored(img, None, h, h, 7, 21)

            elif step == "sharpen":
                blur = cv2.GaussianBlur(img, (0, 0), min(5.0, max(0.3, sharpen_sigma)))
                img = cv2.addWeighted(
                    img, 1.0 + sharpen_amount, blur, -sharpen_amount, 0
                )

            elif step == "upscale":
                height, width = img.shape[:2]
                target_w, target_h, effective = capped_dimensions(width, height, factor)
                meta["effective_factor"] = effective
                meta["output_width"] = target_w
                meta["output_height"] = target_h

                if opts["mode"] == "pro" and ENABLE_MEDIA_QUALITY_AI:
                    try:
                        upsampler = load_ai_upsampler()
                        enhanced, _ = upsampler.enhance(img, outscale=1)
                        if (enhanced.shape[1], enhanced.shape[0]) != (
                            target_w,
                            target_h,
                        ):
                            enhanced = cv2.resize(
                                enhanced,
                                (target_w, target_h),
                                interpolation=cv2.INTER_AREA,
                            )
                        img = enhanced
                        meta["engine_used"] = "realesrgan"
                        meta["ai_upscale"] = True
                        _release_ai_upsampler(upsampler)
                        upsampler = None
                    except Exception as exc:
                        meta["fallback_reason"] = (
                            f"AI upscale unavailable: {type(exc).__name__}"
                        )
                        interpolation = (
                            cv2.INTER_LANCZOS4
                            if algorithm == "lanczos"
                            else cv2.INTER_CUBIC
                        )
                        img = cv2.resize(
                            img, (target_w, target_h), interpolation=interpolation
                        )
                else:
                    if opts["mode"] == "pro":
                        meta["fallback_reason"] = (
                            "AI mode disabled; used OpenCV upscale"
                        )
                    interpolation = (
                        cv2.INTER_LANCZOS4
                        if algorithm == "lanczos"
                        else cv2.INTER_CUBIC
                    )
                    img = cv2.resize(
                        img, (target_w, target_h), interpolation=interpolation
                    )

            elif step == "color":
                if opts["white_balance"]:
                    means = img.reshape(-1, 3).mean(axis=0)
                    target = float(means.mean())
                    scales = target / np.maximum(means, 1.0)
                    img = np.clip(img.astype(np.float32) * scales, 0, 255).astype(
                        np.uint8
                    )
                if opts["clip_limit"] > 0:
                    lab = cv2.cvtColor(img, cv2.COLOR_BGR2LAB)
                    luma, a, b = cv2.split(lab)
                    clahe = cv2.createCLAHE(
                        clipLimit=float(opts["clip_limit"]), tileGridSize=(8, 8)
                    )
                    img = cv2.cvtColor(
                        cv2.merge((clahe.apply(luma), a, b)), cv2.COLOR_LAB2BGR
                    )
    finally:
        if upsampler is not None:
            _release_ai_upsampler(upsampler)
    return img


def _pil_steps(
    image: Image.Image, steps: list[str], opts: dict[str, Any], meta: dict[str, Any]
):
    for index, step in enumerate(steps):
        check_cancelled()
        report_progress(step, 8 + 72 * (index + 1) / max(1, len(steps)))

        if step == "denoise":
            image = image.filter(ImageFilter.MedianFilter(size=3))

        elif step == "sharpen":
            radius = min(5.0, max(0.3, opts["sharpen_sigma"]))
            percent = int(round(100 * min(3.0, max(0.0, opts["sharpen_amount"]))))
            image = image.filter(
                ImageFilter.UnsharpMask(radius=radius, percent=percent, threshold=2)
            )

        elif step == "upscale":
            target_w, target_h, effective = capped_dimensions(
                image.width, image.height, opts["factor"]
            )
            meta["effective_factor"] = effective
            meta["output_width"] = target_w
            meta["output_height"] = target_h
            image = image.resize((target_w, target_h), Image.Resampling.LANCZOS)
            if opts["mode"] == "pro":
                meta["fallback_reason"] = "AI upscale unavailable; used Pillow upscale"

        elif step == "color":
            if opts["white_balance"]:
                stat = ImageStat.Stat(image)
                means = stat.mean[:3]
                target = sum(means) / 3
                channels = list(image.split()[:3])
                balanced = [
                    ch.point(
                        lambda v, m=m: min(255, round(v * min(2.0, target / max(m, 1))))
                    )
                    for ch, m in zip(channels, means)
                ]
                if len(channels) == 3:
                    image = Image.merge("RGB", balanced)
            if opts["clip_limit"] > 0:
                strength = 1.0 + min(4.0, opts["clip_limit"]) / 10
                image = ImageEnhance.Contrast(image).enhance(strength)
                image = ImageEnhance.Color(image).enhance(1.05)
    return image


def improve_image(
    input_path: str,
    output_path: str,
    *,
    mode: str = "fast",
    steps: list[str] | tuple[str, ...] | str | None = None,
    denoise: bool = True,
    denoise_strength: float = 6.0,
    sharpen: bool = True,
    sharpen_amount: float = 0.9,
    sharpen_sigma: float = 1.0,
    upscale: bool = True,
    upscale_factor: int | float = 2,
    upscale_algorithm: str = "lanczos",
    color_correct: bool = True,
    clip_limit: float = 2.0,
    white_balance: bool = True,
    output_format: str = "source",
) -> dict[str, Any]:
    """Run the ordered enhancement pipeline and return output metadata."""
    started = time.perf_counter()
    check_cancelled()
    report_progress("loading", 3)

    quality_mode = normalize_mode(mode)
    selected_steps = parse_steps(
        steps
        if steps is not None
        else [
            name
            for name, enabled in (
                ("denoise", denoise),
                ("sharpen", sharpen),
                ("upscale", upscale),
                ("color", color_correct),
            )
            if enabled
        ],
        IMAGE_STEPS,
    )
    factor = normalize_factor(upscale_factor)
    fmt = normalize_output_format(output_format)
    source = Path(input_path)
    ext = source.suffix.lower().lstrip(".") if fmt == "source" else fmt
    if ext == "jpeg":
        ext = "jpg"
    if ext not in _SUPPORTED_EXT:
        ext = "png"
    destination = Path(output_path).with_suffix(f".{ext}")
    destination.parent.mkdir(parents=True, exist_ok=True)

    with Image.open(source) as probe:
        original_width, original_height = probe.size
    scaled_width, scaled_height, input_scale = _downscaled_size(
        original_width, original_height
    )

    opts: dict[str, Any] = {
        "mode": quality_mode,
        "denoise_strength": normalize_range(
            "denoise_strength", denoise_strength, 1, 20
        ),
        "sharpen_amount": normalize_range("sharpen_amount", sharpen_amount, 0, 3),
        "sharpen_sigma": normalize_range("sharpen_sigma", sharpen_sigma, 0.3, 5),
        "factor": factor if "upscale" in selected_steps else 1,
        "algorithm": "cubic"
        if str(upscale_algorithm).lower() == "cubic"
        else "lanczos",
        "clip_limit": normalize_range("clip_limit", clip_limit, 0, 5),
        "white_balance": bool(white_balance),
    }
    meta: dict[str, Any] = {
        "kind": "image",
        "engine_used": "opencv",
        "mode": quality_mode,
        "steps": selected_steps,
        "original_width": original_width,
        "original_height": original_height,
        "input_downscaled": input_scale < 1.0,
        "requested_factor": factor,
        "effective_factor": 1.0,
        "output_width": scaled_width,
        "output_height": scaled_height,
        "ai_upscale": False,
        "fallback_reason": None,
        "output_format": ext,
        "output_path": str(destination),
    }

    cv2, cv2_error = _load_cv2()
    if cv2 is not None:
        img = cv2.imread(str(source), cv2.IMREAD_COLOR)
        if img is None:
            raise ValueError("Could not read the uploaded image")
        if input_scale < 1.0:
            img = cv2.resize(
                img, (scaled_width, scaled_height), interpolation=cv2.INTER_AREA
            )
        meta["width"] = img.shape[1]
        meta["height"] = img.shape[0]
        img = _cv2_steps(cv2, img, selected_steps, opts, meta)
        if opts["factor"] == 1 and "upscale" not in selected_steps:
            meta["output_width"] = img.shape[1]
            meta["output_height"] = img.shape[0]
        if ext == "jpg":
            cv2.imwrite(str(destination), img, [int(cv2.IMWRITE_JPEG_QUALITY), 92])
        elif ext == "webp":
            cv2.imwrite(str(destination), img, [int(cv2.IMWRITE_WEBP_QUALITY), 92])
        else:
            cv2.imwrite(str(destination), img)
    else:
        meta["engine_used"] = "pillow"
        meta["fallback_reason"] = f"OpenCV unavailable: {cv2_error}"
        with Image.open(source) as loaded:
            image = loaded.convert("RGB")
        if input_scale < 1.0:
            image = image.resize(
                (scaled_width, scaled_height), Image.Resampling.LANCZOS
            )
        meta["width"] = image.width
        meta["height"] = image.height
        image = _pil_steps(image, selected_steps, opts, meta)
        if opts["factor"] == 1 and "upscale" not in selected_steps:
            meta["output_width"] = image.width
            meta["output_height"] = image.height
        save_kwargs: dict[str, Any] = {}
        if ext in {"jpg", "webp"}:
            save_kwargs["quality"] = 92
        image.save(destination, **save_kwargs)

    if not destination.is_file() or destination.stat().st_size == 0:
        raise RuntimeError("Image enhancement produced no output")
    check_cancelled()
    report_progress("encoding", 96)
    meta["processing_ms"] = round((time.perf_counter() - started) * 1000, 1)
    return meta
