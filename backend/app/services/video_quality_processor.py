"""Improve a single video in one FFmpeg pass (plus optional stabilization pass).

Order is stabilize → denoise → sharpen → upscale → color correct. Fixed global
filter parameters avoid frame-to-frame flicker, and input timestamps/fps/audio
are preserved. Real-ESRGAN frame upscaling is optional and bounded.
"""

from __future__ import annotations

import json
import shutil
import subprocess
import time
from pathlib import Path
from typing import Any

from app.config import (
    ENABLE_MEDIA_QUALITY_AI,
    MEDIA_QUALITY_AI_MODEL_PATH,
    MEDIA_QUALITY_AI_VIDEO_MAX_SEC,
    MEDIA_QUALITY_MAX_VIDEO_DURATION_SEC,
)
from app.services.export_presets import (
    ExportPreset,
    audio_encode_args,
    normalize_export_preset,
    video_encode_args,
)
from app.services.image_quality_processor import (
    _load_cv2,
    _release_ai_upsampler,
    load_ai_upsampler,
)
from app.services.job_context import check_cancelled, report_progress, run_ffmpeg
from app.services.media_quality import (
    VIDEO_STEPS,
    capped_dimensions,
    normalize_factor,
    normalize_mode,
    normalize_range,
    parse_steps,
)
from app.services.video_processor import _has_audio_stream


def probe_video(path: str) -> dict[str, Any]:
    """Return width/height/fps/duration using ffprobe only."""
    try:
        result = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-of",
                "json",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=width,height,r_frame_rate,duration:format=duration",
                path,
            ],
            capture_output=True,
            text=True,
            check=True,
        )
        payload = json.loads(result.stdout or "{}")
    except (OSError, subprocess.CalledProcessError, ValueError) as exc:
        raise RuntimeError(f"Could not probe video: {exc}") from exc

    stream = (payload.get("streams") or [{}])[0]
    width = int(stream.get("width") or 0)
    height = int(stream.get("height") or 0)
    if width <= 0 or height <= 0:
        raise ValueError("Video has no readable video stream")

    raw_fps = str(stream.get("r_frame_rate") or "0/1")
    try:
        numerator, denominator = raw_fps.split("/", 1)
        fps = float(numerator) / max(1e-6, float(denominator))
    except (ValueError, ZeroDivisionError):
        fps = 30.0
    if not 1 <= fps <= 240:
        fps = 30.0

    raw_duration = (
        stream.get("duration") or (payload.get("format") or {}).get("duration") or 0
    )
    try:
        duration = float(raw_duration)
    except (TypeError, ValueError):
        duration = 0.0
    return {
        "width": width,
        "height": height,
        "fps": round(fps, 3),
        "duration": round(duration, 3),
        "megapixels": width * height / 1_000_000,
    }


def _filter_path(path: str | Path) -> str:
    """Escape a Windows/Unix path for use inside an FFmpeg filter value."""
    return str(path).replace("\\", "/").replace(":", "\\:").replace("'", "\\'")


def build_quality_filtergraph(
    width: int,
    height: int,
    *,
    steps: list[str],
    denoise_strength: float = 0.5,
    sharpen_amount: float = 0.7,
    upscale_factor: int = 2,
    color_strength: float = 0.5,
    mode: str = "fast",
    transform_path: str | None = None,
) -> tuple[str, int, int, float]:
    """Build the ordered filter chain and return `(graph, width, height, factor)`."""
    filters: list[str] = []
    out_w, out_h = width, height
    effective = 1.0

    for step in VIDEO_STEPS:
        if step not in steps:
            continue
        if step == "stabilize":
            if transform_path:
                filters.append(
                    "vidstabtransform=input="
                    f"{_filter_path(transform_path)}:smoothing=20:optzoom=1"
                )
        elif step == "denoise":
            strength = min(1.0, max(0.0, denoise_strength))
            if mode == "pro":
                sigma = round(1 + 4 * strength, 2)
                filters.append(f"nlmeans=s={sigma}:p=7:pc=5")
            else:
                ls = max(1, round(1 + 3 * strength))
                cs = max(1, round(1 + 2 * strength))
                lt = max(1, round(2 + 6 * strength))
                ct = max(1, round(2 + 4 * strength))
                filters.append(
                    f"hqdn3d=luma_spatial={ls}:chroma_spatial={cs}"
                    f":luma_tmp={lt}:chroma_tmp={ct}"
                )
        elif step == "sharpen":
            amount = min(2.0, max(0.0, sharpen_amount))
            filters.append(f"unsharp=5:5:{amount:.2f}:5:5:0")
        elif step == "upscale":
            factor = normalize_factor(upscale_factor)
            out_w, out_h, effective = capped_dimensions(width, height, factor)
            if (out_w, out_h) != (width, height):
                filters.append(f"scale={out_w}:{out_h}:flags=lanczos")
        elif step == "color":
            strength = min(1.0, max(0.0, color_strength))
            contrast = round(1 + 0.10 * strength, 3)
            saturation = round(1 + 0.14 * strength, 3)
            brightness = round(0.006 * strength, 3)
            filters.append(
                f"eq=contrast={contrast}:saturation={saturation}:brightness={brightness}"
            )
            if strength > 0.3:
                balance = round(0.02 * strength, 3)
                filters.append(f"colorbalance=rs={balance}:gs=0:bs=-{balance}")

    filters.extend(["format=yuv420p", "setsar=1"])
    return ",".join(filters), out_w, out_h, effective


def _stabilize(input_path: str, work_dir: Path) -> tuple[str | None, str | None]:
    transform = work_dir / "transforms.trf"
    cmd = [
        "ffmpeg",
        "-nostdin",
        "-y",
        "-i",
        input_path,
        "-vf",
        f"vidstabdetect=result={_filter_path(transform)}:shakiness=5:accuracy=15",
        "-f",
        "null",
        "-",
    ]
    try:
        run_ffmpeg(cmd)
    except Exception as exc:
        return None, f"Stabilization unavailable: {type(exc).__name__}"
    return (str(transform) if transform.is_file() else None), None


def _audio_args(input_path: str, loudnorm: bool, preset: ExportPreset) -> list[str]:
    if not _has_audio_stream(input_path):
        return []
    if loudnorm:
        return [
            "-af",
            "loudnorm=I=-16:TP=-1.5:LRA=11",
            *audio_encode_args(preset),
        ]
    return ["-c:a", "copy"]


def _encode_common(
    input_path: str,
    output_path: str,
    video_filter: str,
    loudnorm: bool,
    preset: ExportPreset,
) -> list[str]:
    cmd = [
        "ffmpeg",
        "-nostdin",
        "-y",
        "-i",
        input_path,
        "-map",
        "0:v:0",
        "-map",
        "0:a?",
        "-vf",
        video_filter,
    ]
    cmd.extend(_audio_args(input_path, loudnorm, preset))
    cmd.extend(
        [
            "-c:v",
            "libx264",
            *video_encode_args(preset),
            "-colorspace",
            "bt709",
            "-color_primaries",
            "bt709",
            "-color_trc",
            "bt709",
            "-movflags",
            "+faststart",
            "-threads",
            "0",
            output_path,
        ]
    )
    return cmd


def _ai_upscale_frames(
    input_path: str,
    work_dir: Path,
    *,
    fps: float,
    target_w: int,
    target_h: int,
) -> Path:
    """Extract every frame, upscale with one tiled model, then return frame dir."""
    cv2, cv2_error = _load_cv2()
    if cv2 is None:
        raise RuntimeError(f"OpenCV unavailable: {cv2_error}")

    frames_dir = work_dir / "ai_frames"
    out_dir = work_dir / "ai_frames_upscaled"
    if frames_dir.exists():
        shutil.rmtree(frames_dir, ignore_errors=True)
    if out_dir.exists():
        shutil.rmtree(out_dir, ignore_errors=True)
    frames_dir.mkdir(parents=True, exist_ok=True)
    out_dir.mkdir(parents=True, exist_ok=True)

    report_progress("extracting", 18)
    run_ffmpeg(
        [
            "ffmpeg",
            "-nostdin",
            "-y",
            "-i",
            input_path,
            "-map",
            "0:v:0",
            "-fps_mode",
            "passthrough",
            str(frames_dir / "frame_%06d.png"),
        ]
    )
    check_cancelled()
    frames = sorted(frames_dir.glob("frame_*.png"))
    if not frames:
        raise RuntimeError("Could not extract frames for AI upscale")

    upsampler = load_ai_upsampler()
    try:
        for index, frame in enumerate(frames):
            check_cancelled()
            image = cv2.imread(str(frame))
            if image is None:
                continue
            enhanced, _ = upsampler.enhance(image, outscale=1)
            if (enhanced.shape[1], enhanced.shape[0]) != (target_w, target_h):
                enhanced = cv2.resize(
                    enhanced, (target_w, target_h), interpolation=cv2.INTER_AREA
                )
            cv2.imwrite(str(out_dir / f"up_{index + 1:06d}.png"), enhanced)
            report_progress("ai-upscale", 20 + 55 * (index + 1) / len(frames))
    finally:
        _release_ai_upsampler(upsampler)
    return out_dir


def _encode_upscaled_frames(
    frames_dir: Path,
    input_path: str,
    output_path: str,
    *,
    fps: float,
    color_filter: str,
    loudnorm: bool,
    preset: ExportPreset,
) -> None:
    pattern = str(frames_dir / "up_%06d.png")
    cmd = [
        "ffmpeg",
        "-nostdin",
        "-y",
        "-framerate",
        str(fps),
        "-start_number",
        "1",
        "-i",
        pattern,
        "-i",
        input_path,
        "-map",
        "0:v:0",
        "-map",
        "1:a?",
        "-vf",
        color_filter,
        "-shortest",
    ]
    cmd.extend(_audio_args(input_path, loudnorm, preset))
    cmd.extend(
        [
            "-c:v",
            "libx264",
            *video_encode_args(preset),
            "-colorspace",
            "bt709",
            "-color_primaries",
            "bt709",
            "-color_trc",
            "bt709",
            "-movflags",
            "+faststart",
            "-threads",
            "0",
            output_path,
        ]
    )
    run_ffmpeg(cmd)


def improve_video(
    input_path: str,
    output_path: str,
    work_dir: str,
    *,
    mode: str = "fast",
    steps: list[str] | tuple[str, ...] | str | None = None,
    denoise: bool = True,
    denoise_strength: float = 0.5,
    sharpen: bool = True,
    sharpen_amount: float = 0.7,
    upscale: bool = True,
    upscale_factor: int | float = 2,
    color_correct: bool = True,
    color_strength: float = 0.5,
    stabilize: bool = False,
    loudnorm: bool = False,
    export_preset: Any = None,
) -> dict[str, Any]:
    """Enhance one video and return output metadata."""
    preset = normalize_export_preset(export_preset)
    started = time.perf_counter()
    check_cancelled()
    report_progress("probing", 2)
    probe = probe_video(input_path)
    duration = probe["duration"]
    if duration > MEDIA_QUALITY_MAX_VIDEO_DURATION_SEC:
        raise ValueError(
            f"Video is too long ({duration:.0f}s); max is "
            f"{MEDIA_QUALITY_MAX_VIDEO_DURATION_SEC}s"
        )

    quality_mode = normalize_mode(mode)
    selected_steps = parse_steps(
        steps
        if steps is not None
        else [
            name
            for name, enabled in (
                ("stabilize", stabilize),
                ("denoise", denoise),
                ("sharpen", sharpen),
                ("upscale", upscale),
                ("color", color_correct),
            )
            if enabled
        ],
        VIDEO_STEPS,
    )
    factor = normalize_factor(upscale_factor)
    out_w, out_h, effective = capped_dimensions(
        probe["width"], probe["height"], factor if "upscale" in selected_steps else 1
    )
    work = Path(work_dir)
    work.mkdir(parents=True, exist_ok=True)
    destination = Path(output_path)
    destination.parent.mkdir(parents=True, exist_ok=True)

    meta: dict[str, Any] = {
        "kind": "video",
        "engine_used": "ffmpeg",
        "mode": quality_mode,
        "steps": selected_steps,
        "width": probe["width"],
        "height": probe["height"],
        "output_width": out_w,
        "output_height": out_h,
        "fps": probe["fps"],
        "duration_seconds": duration,
        "requested_factor": factor,
        "effective_factor": effective,
        "ai_upscale": False,
        "stabilized": False,
        "loudnorm": bool(loudnorm and _has_audio_stream(input_path)),
        "export_preset": preset.id,
        "fallback_reason": None,
        "output_path": str(destination),
    }

    denoise_strength_n = normalize_range("denoise_strength", denoise_strength, 0, 1)
    sharpen_amount_n = normalize_range("sharpen_amount", sharpen_amount, 0, 2)
    color_strength_n = normalize_range("color_strength", color_strength, 0, 1)

    transform_path: str | None = None
    if "stabilize" in selected_steps:
        check_cancelled()
        report_progress("stabilizing", 7)
        transform_path, reason = _stabilize(input_path, work)
        meta["stabilized"] = transform_path is not None
        meta["fallback_reason"] = reason

    # Optional frame-level AI upscale: short clips, Pro mode, explicit model.
    ai_frames: Path | None = None
    if (
        "upscale" in selected_steps
        and factor > 1
        and quality_mode == "pro"
        and ENABLE_MEDIA_QUALITY_AI
        and MEDIA_QUALITY_AI_MODEL_PATH
        and 0 < duration <= MEDIA_QUALITY_AI_VIDEO_MAX_SEC
    ):
        try:
            ai_frames = _ai_upscale_frames(
                input_path, work, fps=probe["fps"], target_w=out_w, target_h=out_h
            )
            meta["engine_used"] = "realesrgan"
            meta["ai_upscale"] = True
        except Exception as exc:
            meta["fallback_reason"] = f"AI upscale unavailable: {type(exc).__name__}"
            ai_frames = None
    elif "upscale" in selected_steps and quality_mode == "pro":
        meta["fallback_reason"] = (
            "AI upscale not configured; used FFmpeg Pro filters"
            if not ENABLE_MEDIA_QUALITY_AI
            else "AI upscale skipped (duration cap or model missing)"
        )

    check_cancelled()
    report_progress("filtering", 80)
    graph, graph_w, graph_h, graph_factor = build_quality_filtergraph(
        probe["width"],
        probe["height"],
        steps=[step for step in selected_steps if step != "upscale"]
        if ai_frames
        else selected_steps,
        denoise_strength=denoise_strength_n,
        sharpen_amount=sharpen_amount_n,
        upscale_factor=factor,
        color_strength=color_strength_n,
        mode=quality_mode,
        transform_path=transform_path,
    )
    meta["output_width"] = graph_w if not ai_frames else out_w
    meta["output_height"] = graph_h if not ai_frames else out_h
    meta["effective_factor"] = graph_factor if not ai_frames else effective

    if ai_frames is not None:
        # Color correction is the only remaining frame filter; denoise/sharpen
        # are inherent to the super-resolution model.
        color_only, _, _, _ = build_quality_filtergraph(
            out_w,
            out_h,
            steps=["color"] if "color" in selected_steps else [],
            color_strength=color_strength_n,
        )
        _encode_upscaled_frames(
            ai_frames,
            input_path,
            str(destination),
            fps=probe["fps"],
            color_filter=color_only,
            loudnorm=bool(meta["loudnorm"]),
            preset=preset,
        )
    else:
        run_ffmpeg(
            _encode_common(
                input_path, str(destination), graph, bool(meta["loudnorm"]), preset
            )
        )

    if not destination.is_file() or destination.stat().st_size == 0:
        raise RuntimeError("Video enhancement produced no output")
    check_cancelled()
    report_progress("encoding", 96)
    meta["processing_ms"] = round((time.perf_counter() - started) * 1000, 1)
    return meta
