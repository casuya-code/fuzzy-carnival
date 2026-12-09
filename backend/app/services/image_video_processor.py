"""Turn ordered still images into uniform video clips for photo animations.

Each image becomes a short MP4 clip with an optional Ken Burns style motion.
The existing video stitcher then joins those clips with transitions, so photo
exports get every transition/caption/audio path the video editor already has.
"""

from __future__ import annotations

from app.config import (
    SOCIAL_AUDIO_BITRATE,
    SOCIAL_AUDIO_RATE,
    SOCIAL_BUFSIZE,
    SOCIAL_MAXRATE,
    SOCIAL_VIDEO_CRF,
    SOCIAL_VIDEO_PRESET,
)
from app.services.job_context import check_cancelled, run_ffmpeg
from app.services.keyframes import normalize_keyframes, opacity_expr_from_keyframes, zoompan_expr_from_keyframes
from app.services.media_math import DEFAULT_ASPECT_RATIO, SAFE_ZONES
from app.services.video_processor import preview_dims

DEFAULT_IMAGE_DURATION_SEC = 30.0
MIN_IMAGE_DURATION_SEC = 0.5
MAX_IMAGE_DURATION_SEC = 55.0

DEFAULT_MOTION = "none"
MOTION_MODES = ("none", "zoom-in", "zoom-out", "pan-left", "pan-right")

__all__ = [
    "DEFAULT_IMAGE_DURATION_SEC",
    "MIN_IMAGE_DURATION_SEC",
    "MAX_IMAGE_DURATION_SEC",
    "DEFAULT_MOTION",
    "MOTION_MODES",
    "normalize_motion",
    "normalize_image_duration",
    "image_to_video_clip",
]


def normalize_motion(value: str | None) -> str:
    """Validate and canonicalize a motion mode."""
    mode = str(value or DEFAULT_MOTION).strip().lower()
    if mode not in MOTION_MODES:
        allowed = ", ".join(MOTION_MODES)
        raise ValueError(f"Unsupported motion '{value}'. Choose one of: {allowed}")
    return mode


def normalize_image_duration(value: object) -> float:
    """Clamp a still-image duration to the supported range."""
    try:
        seconds = float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError) as exc:
        raise ValueError("Image duration must be a number") from exc
    if seconds != seconds or seconds in (float("inf"), float("-inf")):
        raise ValueError("Image duration must be a finite number")
    return max(MIN_IMAGE_DURATION_SEC, min(seconds, MAX_IMAGE_DURATION_SEC))


def _motion_expr(mode: str, frames: int) -> tuple[str, str, str]:
    """Return zoom/x/y expressions for a Ken Burns motion."""
    progress = f"on/{max(1, frames - 1)}"
    # Keep motion subtle for readability (text/tutorial slides). "none" is default/safest.
    if mode == "zoom-in":
        return f"1+0.03*{progress}", "iw/2-(iw/zoom/2)", "ih/2-(ih/zoom/2)"
    if mode == "zoom-out":
        return f"1.03-0.03*{progress}", "iw/2-(iw/zoom/2)", "ih/2-(ih/zoom/2)"
    if mode == "pan-left":
        return "1.03", f"(iw-iw/zoom)*(1-{progress})", "ih/2-(ih/zoom/2)"
    if mode == "pan-right":
        return "1.03", f"(iw-iw/zoom)*{progress}", "ih/2-(ih/zoom/2)"
    return "1", "iw/2-(iw/zoom/2)", "ih/2-(ih/zoom/2)"


def _resolve_motion(mode: str, frames: int, fps: int, motion_keyframes: list[dict] | None):
    kfs = normalize_keyframes(motion_keyframes or [])
    expr = zoompan_expr_from_keyframes(kfs, fps=fps, default_scale=1.0)
    opacity_expr = opacity_expr_from_keyframes(kfs, fps=fps)
    if expr:
        z, x, y = expr
        return z, x, y, opacity_expr, "keyframes"
    z, x, y = _motion_expr(mode, frames)
    return z, x, y, opacity_expr, mode


def _opacity_filter(opacity_expr: str | None) -> str:
    if not opacity_expr:
        return ""
    # apply alpha to rgba fg stream
    return f",colorchannelmixer=aa='{opacity_expr}'"


def _motion_filter(
    mode: str,
    frames: int,
    target_w: int,
    target_h: int,
    fps: int,
    motion_keyframes: list[dict] | None = None,
) -> str:
    """Build the zoompan filter for one still image.

    Renders on a blurred same-image background (cover) and fits the full image
    inside a 90% safe area (contain, no crop, no stretch) so text/edges are never
    cut off on phones.
    """
    z, x, y, opacity_expr, resolved_mode = _resolve_motion(mode, frames, fps, motion_keyframes)
    inner_w = max(2, int(round(target_w * 0.9)))
    inner_h = max(2, int(round(target_h * 0.9)))
    if inner_w % 2:
        inner_w -= 1
    if inner_h % 2:
        inner_h -= 1
    if resolved_mode == "none" and not opacity_expr:
        motion_fg = f"fps={fps}"
    else:
        motion_fg = f"zoompan=z='{z}':x='{x}':y='{y}':d=1:s={inner_w}x{inner_h}:fps={fps}"
    alpha = _opacity_filter(opacity_expr)
    return (
        f"split=2[bgsrc][fgsrc];"
        f"[bgsrc]scale={target_w}:{target_h}:force_original_aspect_ratio=increase:flags=lanczos,"
        f"crop={target_w}:{target_h},gblur=sigma=20:steps=2,setsar=1,format=rgba[bg];"
        f"[fgsrc]scale={inner_w}:{inner_h}:force_original_aspect_ratio=decrease:flags=lanczos,"
        f"pad={inner_w}:{inner_h}:(ow-iw)/2:(oh-ih)/2:color=black@0,setsar=1,"
        f"{motion_fg},"
        f"format=rgba{alpha}[fg];"
        f"[bg][fg]overlay=(W-w)/2:(H-h)/2:format=auto,format=yuv420p"
    )


def _portrait_card_canvas_filter(mode: str, frames: int, fps: int, motion_keyframes: list[dict] | None = None) -> str:
    """Build a 1080x1920 canvas: blurred/stretched bg + centered foreground.

    Foreground is fit (contain, no crop, no stretch) inside a 1080x1350 (4:5)
    safe card area, then inset to 90% (972x1215 max) so text is never cut off.
    The same source image fills the background (cover) and is blurred.
    """
    z, x, y, opacity_expr, resolved_mode = _resolve_motion(mode, frames, fps, motion_keyframes)
    # Fit whole image inside 972x1215 safe area (90% of 1080x1350), preserve aspect.
    if resolved_mode == "none" and not opacity_expr:
        motion_fg = f"fps={fps}"
    else:
        motion_fg = f"zoompan=z='{z}':x='{x}':y='{y}':d=1:s=972x1215:fps={fps}"
    alpha = _opacity_filter(opacity_expr)
    return (
        "[0:v]split=2[bgsrc][fgsrc];"
        "[bgsrc]scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,"
        "crop=1080:1920,gblur=sigma=24:steps=2,setsar=1,format=rgba[bg];"
        "[fgsrc]scale=972:1215:force_original_aspect_ratio=decrease:flags=lanczos,"
        "pad=972:1215:(ow-iw)/2:(oh-ih)/2:color=black@0,setsar=1,"
        f"{motion_fg},"
        f"format=rgba{alpha}[fg];"
        "[bg][fg]overlay=(W-w)/2:(H-h)/2:format=auto,format=yuv420p"
    )


def image_to_video_clip(
    input_path: str,
    output_path: str,
    duration_sec: float = DEFAULT_IMAGE_DURATION_SEC,
    aspect_ratio: str = DEFAULT_ASPECT_RATIO,
    motion: str = DEFAULT_MOTION,
    fps: int = 30,
    preview: bool = False,
    silent_audio: bool = False,
    motion_keyframes: list[dict] | None = None,
) -> str:
    """Render one image into a uniform silent (or silent-audio) MP4 clip.

    ``silent_audio`` adds a real silent audio stream so the standard clip-audio
    stitcher can join photo clips without a unified audio track.
    """
    check_cancelled()
    duration = normalize_image_duration(duration_sec)
    mode = normalize_motion(motion)
    fps = max(1, min(int(fps), 60))
    zone = SAFE_ZONES.get(aspect_ratio, SAFE_ZONES[DEFAULT_ASPECT_RATIO])
    target_w, target_h = (
        preview_dims(aspect_ratio) if preview else (zone["w"], zone["h"])
    )
    frames = max(2, int(round(duration * fps)))

    # 9:16 photo posts: keep image content at exact 4:5 (1080x1350) centered on a
    # blurred 1080x1920 canvas (no stretch). Other aspect ratios use full-frame.
    use_portrait_canvas = (not preview) and aspect_ratio == "9:16"
    if use_portrait_canvas:
        target_w, target_h = 1080, 1920
        vf_filter = _portrait_card_canvas_filter(mode, frames, fps, motion_keyframes)
    else:
        vf_filter = _motion_filter(mode, frames, target_w, target_h, fps, motion_keyframes)
    cmd = [
        "ffmpeg",
        "-nostdin",
        "-y",
        "-loop",
        "1",
        "-framerate",
        str(fps),
        "-i",
        input_path,
    ]
    if silent_audio:
        cmd += [
            "-f",
            "lavfi",
            "-t",
            f"{duration:.3f}",
            "-i",
            f"anullsrc=channel_layout=stereo:sample_rate={SOCIAL_AUDIO_RATE}",
        ]
    cmd += [
        "-t",
        f"{duration:.3f}",
        "-vf",
        vf_filter,
        "-map",
        "0:v:0",
    ]
    if silent_audio:
        cmd += [
            "-map",
            "1:a:0",
            "-c:a",
            "aac",
            "-b:a",
            SOCIAL_AUDIO_BITRATE,
            "-ar",
            str(SOCIAL_AUDIO_RATE),
        ]
    else:
        cmd += ["-an"]

    cmd += [
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast" if preview else SOCIAL_VIDEO_PRESET,
        "-crf",
        "28" if preview else str(SOCIAL_VIDEO_CRF),
        "-maxrate",
        SOCIAL_MAXRATE,
        "-bufsize",
        SOCIAL_BUFSIZE,
        "-pix_fmt",
        "yuv420p",
        "-colorspace",
        "bt709",
        "-color_primaries",
        "bt709",
        "-color_trc",
        "bt709",
        "-movflags",
        "+faststart",
        output_path,
    ]
    run_ffmpeg(cmd)
    return output_path
