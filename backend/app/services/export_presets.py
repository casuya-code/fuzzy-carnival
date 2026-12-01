"""Shared export-quality presets for social video publishing.

The defaults are intentionally resolved from ``app.config`` at import time so
existing environment overrides (SOCIAL_VIDEO_CRF, SOCIAL_MAXRATE, ...) keep
working. Request-level presets are opt-in and never change the default path.
"""

from __future__ import annotations

from dataclasses import dataclass, replace
from typing import Any

from app.config import (
    SOCIAL_AUDIO_BITRATE,
    SOCIAL_AUDIO_RATE,
    SOCIAL_BUFSIZE,
    SOCIAL_MAXRATE,
    SOCIAL_VIDEO_CRF,
    SOCIAL_VIDEO_PRESET,
)


@dataclass(frozen=True)
class ExportPreset:
    id: str
    label: str
    crf: int
    x264_preset: str
    maxrate: str
    bufsize: str
    audio_bitrate: str
    audio_rate: int


DEFAULT_EXPORT_PRESET = ExportPreset(
    id="default",
    label="Social standard",
    crf=SOCIAL_VIDEO_CRF,
    x264_preset=SOCIAL_VIDEO_PRESET,
    maxrate=SOCIAL_MAXRATE,
    bufsize=SOCIAL_BUFSIZE,
    audio_bitrate=SOCIAL_AUDIO_BITRATE,
    audio_rate=SOCIAL_AUDIO_RATE,
)

QUALITY_MODE_PRESETS: dict[str, ExportPreset] = {
    "fast": ExportPreset(
        id="fast",
        label="Fast preview",
        crf=26,
        x264_preset="veryfast",
        maxrate="8M",
        bufsize="16M",
        audio_bitrate="128k",
        audio_rate=44100,
    ),
    "social": DEFAULT_EXPORT_PRESET,
    "high": ExportPreset(
        id="high",
        label="High quality",
        crf=20,
        x264_preset="fast",
        maxrate="16M",
        bufsize="32M",
        audio_bitrate="192k",
        audio_rate=44100,
    ),
    "max": ExportPreset(
        id="max",
        label="Best",
        crf=18,
        x264_preset="medium",
        maxrate="20M",
        bufsize="40M",
        audio_bitrate="320k",
        audio_rate=44100,
    ),
}

PLATFORM_EXPORT_PRESETS: dict[str, ExportPreset] = {
    "facebook-reels": ExportPreset(
        id="facebook-reels",
        label="Facebook Reels",
        crf=20,
        x264_preset="fast",
        maxrate="16M",
        bufsize="32M",
        audio_bitrate="192k",
        audio_rate=44100,
    ),
    "facebook-feed": ExportPreset(
        id="facebook-feed",
        label="Facebook Feed",
        crf=20,
        x264_preset="fast",
        maxrate="16M",
        bufsize="32M",
        audio_bitrate="192k",
        audio_rate=44100,
    ),
    "instagram-reels": ExportPreset(
        id="instagram-reels",
        label="Instagram Reels",
        crf=20,
        x264_preset="fast",
        maxrate="16M",
        bufsize="32M",
        audio_bitrate="192k",
        audio_rate=44100,
    ),
    "instagram-feed": ExportPreset(
        id="instagram-feed",
        label="Instagram Feed",
        crf=20,
        x264_preset="fast",
        maxrate="16M",
        bufsize="32M",
        audio_bitrate="192k",
        audio_rate=44100,
    ),
    "youtube-shorts": ExportPreset(
        id="youtube-shorts",
        label="YouTube Shorts",
        crf=20,
        x264_preset="fast",
        maxrate="16M",
        bufsize="32M",
        audio_bitrate="192k",
        audio_rate=44100,
    ),
    "youtube-1080": ExportPreset(
        id="youtube-1080",
        label="YouTube 1080p",
        crf=18,
        x264_preset="medium",
        maxrate="20M",
        bufsize="40M",
        audio_bitrate="320k",
        audio_rate=44100,
    ),
    "youtube-4k": ExportPreset(
        id="youtube-4k",
        label="YouTube 4K",
        crf=18,
        x264_preset="medium",
        maxrate="45M",
        bufsize="90M",
        audio_bitrate="320k",
        audio_rate=48000,
    ),
}


def normalize_export_preset(value: Any = None) -> ExportPreset:
    """Resolve a preset id or small dict into a concrete ExportPreset.

    Unknown ids raise ValueError so routers can return a clean 400.
    """
    if value is None or value == "" or value == "default":
        return DEFAULT_EXPORT_PRESET
    if isinstance(value, ExportPreset):
        return value
    if isinstance(value, dict):
        mode = value.get("quality_mode") or value.get("mode")
        platform = value.get("platform_preset") or value.get("platform")
        if platform in PLATFORM_EXPORT_PRESETS:
            base = PLATFORM_EXPORT_PRESETS[str(platform)]
        elif mode in QUALITY_MODE_PRESETS:
            base = QUALITY_MODE_PRESETS[str(mode)]
        else:
            base = DEFAULT_EXPORT_PRESET
        overrides = {
            key: value[key]
            for key in ("crf", "x264_preset", "maxrate", "bufsize", "audio_bitrate", "audio_rate")
            if key in value
        }
        return replace(base, **overrides) if overrides else base
    key = str(value).strip().lower()
    if key in QUALITY_MODE_PRESETS:
        return QUALITY_MODE_PRESETS[key]
    if key in PLATFORM_EXPORT_PRESETS:
        return PLATFORM_EXPORT_PRESETS[key]
    raise ValueError(
        f"Unknown export preset '{value}'. Use one of: "
        f"{', '.join(sorted(set(QUALITY_MODE_PRESETS) | set(PLATFORM_EXPORT_PRESETS)))}"
    )


def video_encode_args(preset: ExportPreset, preview: bool = False) -> list[str]:
    """FFmpeg video encoder flags shared by every social export path."""
    if preview:
        return [
            "-preset", "ultrafast",
            "-crf", "28",
            "-maxrate", preset.maxrate,
            "-bufsize", preset.bufsize,
            "-pix_fmt", "yuv420p",
        ]
    return [
        "-preset", preset.x264_preset,
        "-crf", str(preset.crf),
        "-maxrate", preset.maxrate,
        "-bufsize", preset.bufsize,
        "-pix_fmt", "yuv420p",
    ]


def audio_encode_args(preset: ExportPreset) -> list[str]:
    """FFmpeg AAC audio flags shared by every social export path."""
    return [
        "-c:a", "aac",
        "-b:a", preset.audio_bitrate,
        "-ar", str(preset.audio_rate),
    ]


def preset_catalog() -> dict[str, Any]:
    """Serializable catalog for the quality guide / API consumers."""
    def as_dict(p: ExportPreset) -> dict[str, Any]:
        return {
            "id": p.id,
            "label": p.label,
            "crf": p.crf,
            "x264_preset": p.x264_preset,
            "maxrate": p.maxrate,
            "bufsize": p.bufsize,
            "audio_bitrate": p.audio_bitrate,
            "audio_rate": p.audio_rate,
        }

    return {
        "default": as_dict(DEFAULT_EXPORT_PRESET),
        "quality_modes": {key: as_dict(p) for key, p in QUALITY_MODE_PRESETS.items()},
        "platform_presets": {key: as_dict(p) for key, p in PLATFORM_EXPORT_PRESETS.items()},
    }
