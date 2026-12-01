"""Shared validation, presets and geometry for media-quality enhancement.

This module deliberately has no OpenCV/Real-ESRGAN imports so it can be used by
routers and CI environments that only install the base dependencies.
"""

from __future__ import annotations

import json
from typing import Any, Iterable

from app.config import MEDIA_QUALITY_MAX_OUTPUT_SIDE

IMAGE_STEPS = ("denoise", "sharpen", "upscale", "color")
VIDEO_STEPS = ("stabilize", "denoise", "sharpen", "upscale", "color")
MODES = ("fast", "pro")
UPSCALE_FACTORS = (1, 2, 4)
OUTPUT_FORMATS = ("source", "jpg", "png", "webp")

IMAGE_PRESETS: dict[str, dict[str, Any]] = {
    "natural": {
        "denoise": True,
        "denoise_strength": 6.0,
        "sharpen": True,
        "sharpen_amount": 0.8,
        "upscale": True,
        "upscale_factor": 2,
        "color_correct": True,
        "clip_limit": 2.0,
        "white_balance": True,
    },
    "portrait": {
        "denoise": True,
        "denoise_strength": 9.0,
        "sharpen": True,
        "sharpen_amount": 0.6,
        "upscale": True,
        "upscale_factor": 2,
        "color_correct": True,
        "clip_limit": 1.5,
        "white_balance": False,
    },
    "text": {
        "denoise": True,
        "denoise_strength": 4.0,
        "sharpen": True,
        "sharpen_amount": 1.4,
        "upscale": True,
        "upscale_factor": 2,
        "color_correct": False,
        "clip_limit": 0.0,
        "white_balance": False,
    },
}

VIDEO_PRESETS: dict[str, dict[str, Any]] = {
    "social": {
        "denoise": True,
        "denoise_strength": 0.5,
        "sharpen": True,
        "sharpen_amount": 0.7,
        "upscale": True,
        "upscale_factor": 2,
        "color_correct": True,
        "color_strength": 0.5,
    },
    "low-light": {
        "denoise": True,
        "denoise_strength": 0.85,
        "sharpen": True,
        "sharpen_amount": 0.6,
        "upscale": True,
        "upscale_factor": 2,
        "color_correct": True,
        "color_strength": 0.8,
    },
    "screen": {
        "denoise": False,
        "denoise_strength": 0.2,
        "sharpen": True,
        "sharpen_amount": 1.1,
        "upscale": True,
        "upscale_factor": 2,
        "color_correct": False,
        "color_strength": 0.2,
    },
    "animation": {
        "denoise": True,
        "denoise_strength": 0.25,
        "sharpen": True,
        "sharpen_amount": 0.9,
        "upscale": True,
        "upscale_factor": 2,
        "color_correct": True,
        "color_strength": 0.6,
    },
    "old-shaky": {
        "stabilize": True,
        "denoise": True,
        "denoise_strength": 0.9,
        "sharpen": True,
        "sharpen_amount": 0.8,
        "upscale": True,
        "upscale_factor": 2,
        "color_correct": True,
        "color_strength": 0.65,
    },
}


def normalize_mode(value: Any) -> str:
    mode = str(value or "fast").strip().lower()
    if mode not in MODES:
        raise ValueError(f"mode must be one of {', '.join(MODES)}")
    return mode


def normalize_factor(value: Any) -> int:
    """Clamp to the nearest supported factor (1, 2 or 4)."""
    try:
        raw = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError("upscale_factor must be 1, 2 or 4") from exc
    if raw <= 1:
        return 1
    if raw >= 4:
        return 4
    return min(UPSCALE_FACTORS, key=lambda f: abs(f - raw))


def normalize_range(name: str, value: Any, low: float, high: float) -> float:
    try:
        numeric = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{name} must be a number") from exc
    return min(high, max(low, numeric))


def normalize_output_format(value: Any) -> str:
    fmt = str(value or "source").strip().lower().lstrip(".")
    if fmt == "jpeg":
        fmt = "jpg"
    if fmt not in OUTPUT_FORMATS:
        raise ValueError(f"output_format must be one of {', '.join(OUTPUT_FORMATS)}")
    return fmt


def parse_steps(value: Any, allowed: Iterable[str]) -> list[str]:
    """Parse a comma-separated or JSON list, always returning pipeline order."""
    allowed_order = tuple(allowed)
    if value is None or (isinstance(value, str) and not value.strip()):
        return list(allowed_order)
    raw: Any = value
    if isinstance(value, str):
        text = value.strip()
        if text.startswith("["):
            try:
                raw = json.loads(text)
            except ValueError as exc:
                raise ValueError(
                    "steps must be a JSON list or comma-separated names"
                ) from exc
        else:
            raw = [part.strip().lower() for part in text.split(",") if part.strip()]
    if not isinstance(raw, (list, tuple)):
        raise ValueError("steps must be a JSON list or comma-separated names")
    requested = {str(item).strip().lower() for item in raw}
    unknown = requested.difference(allowed_order)
    if unknown:
        raise ValueError(f"Unknown quality step: {sorted(unknown)[0]}")
    return [step for step in allowed_order if step in requested]


def preset_settings(kind: str, name: str | None) -> dict[str, Any]:
    table = IMAGE_PRESETS if kind == "image" else VIDEO_PRESETS
    if not name:
        return {}
    key = str(name).strip().lower()
    if key not in table:
        raise ValueError(f"Unknown {kind} preset: {key}")
    return dict(table[key])


def even_dimension(value: float) -> int:
    """Video encoders need even dimensions; never return less than 2."""
    return max(2, int(round(value)) // 2 * 2)


def capped_dimensions(
    width: int, height: int, factor: int, max_side: int | None = None
) -> tuple[int, int, float]:
    """Return output width/height plus the effective (possibly clamped) factor."""
    if width <= 0 or height <= 0:
        raise ValueError("Invalid media dimensions")
    cap = int(max_side or MEDIA_QUALITY_MAX_OUTPUT_SIDE)
    target_w = width * factor
    target_h = height * factor
    scale = min(1.0, cap / max(target_w, target_h))
    target_w = even_dimension(target_w * scale)
    target_h = even_dimension(target_h * scale)
    return target_w, target_h, round(target_w / width, 4)


def megapixels(width: int, height: int) -> float:
    return max(0, int(width)) * max(0, int(height)) / 1_000_000
