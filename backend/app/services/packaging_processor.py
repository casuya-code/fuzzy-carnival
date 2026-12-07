"""Automated YouTube release packaging: designed thumbnail + 3 vertical Shorts.

Runs on the $5 Railway CPU container with FFmpeg, Pillow and OpenCV (all
lightweight). No Canva, no CapCut, no GPU.
"""

import logging
import os
import shutil
import subprocess
from functools import lru_cache
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageFont, ImageStat

from app.services.export_presets import (
    audio_encode_args,
    normalize_export_preset,
    normalize_export_fps,
    normalize_export_resolution,
    target_dims,
    video_encode_args,
)
from app.services.text_styles import (
    hex_rgb,
    normalize_lower_third,
    normalize_text_style,
)

_FFMPEG_TIMEOUT_SEC = 600

ACCENTS = {
    "yellow": (255, 215, 0),
    "red": (235, 45, 45),
    "white": (255, 255, 255),
}

FONT_CANDIDATES = [
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation2/LiberationSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    r"C:\Windows\Fonts\arialbd.ttf",
    r"C:\Windows\Fonts\segoeuib.ttf",
]
REGULAR_CANDIDATES = [
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/liberation2/LiberationSans-Regular.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
    r"C:\Windows\Fonts\arial.ttf",
    r"C:\Windows\Fonts\segoeui.ttf",
]


def _font_candidates(family: str, bold: bool) -> list[str]:
    """Map a shared style font family to locally available font files."""
    if "Mono" in family:
        name = "DejaVuSansMono-Bold.ttf" if bold else "DejaVuSansMono.ttf"
        return [
            f"/usr/share/fonts/truetype/dejavu/{name}",
            r"C:\Windows\Fonts\consolab.ttf"
            if bold
            else r"C:\Windows\Fonts\consola.ttf",
        ]
    if "Serif" in family:
        name = "DejaVuSerif-Bold.ttf" if bold else "DejaVuSerif.ttf"
        return [
            f"/usr/share/fonts/truetype/dejavu/{name}",
            r"C:\Windows\Fonts\timesbd.ttf" if bold else r"C:\Windows\Fonts\times.ttf",
        ]
    return FONT_CANDIDATES if bold else REGULAR_CANDIDATES


def resolve_font(
    size: int,
    preferred: str | None = None,
    style: dict | None = None,
    bold: bool | None = None,
) -> ImageFont.FreeTypeFont:
    """Find a matching font on Linux (Railway) or Windows (local dev)."""
    use_bold = (
        bold if bold is not None else (bool(style.get("bold")) if style else True)
    )
    family = str(style.get("font_family", "")) if style else ""
    candidates = ([preferred] if preferred else []) + _font_candidates(family, use_bold)
    for path in candidates + FONT_CANDIDATES + REGULAR_CANDIDATES:
        if path and os.path.exists(path):
            try:
                return ImageFont.truetype(path, size)
            except Exception:
                pass
    return ImageFont.load_default()


def _sharpness(path: str) -> float:
    """Variance-of-Laplacian sharpness (OpenCV) with a Pillow fallback."""
    try:
        import cv2  # type: ignore

        img = cv2.imread(path, cv2.IMREAD_GRAYSCALE)
        if img is not None:
            return float(cv2.Laplacian(img, cv2.CV_64F).var())
    except Exception:
        pass
    try:
        img = Image.open(path).convert("L").filter(ImageFilter.FIND_EDGES)
        return float(ImageStat.Stat(img).var[0])
    except Exception:
        return 0.0


def extract_best_frame(
    video_path: str,
    out_path: str,
    width: int = 1280,
    height: int = 720,
    sample_sec: float = 5.0,
) -> str:
    """Sample frames across the video and keep the sharpest (avoids blurry transitions)."""
    work = str(Path(out_path).parent)
    prefix = Path(out_path).with_name("cand_")
    pattern = prefix.name + "%03d.jpg"
    vf = (
        f"fps=1/{sample_sec},scale={width}:{height}:force_original_aspect_ratio=increase,"
        f"crop={width}:{height}"
    )
    try:
        subprocess.run(
            [
                "ffmpeg",
                "-nostdin",
                "-y",
                "-i",
                video_path,
                "-vf",
                vf,
                "-q:v",
                "2",
                pattern,
            ],
            cwd=work,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=True,
            timeout=_FFMPEG_TIMEOUT_SEC,
        )
        candidates = sorted(Path(work).glob(prefix.name + "*.jpg"))
        if candidates:
            best = max(candidates, key=lambda p: _sharpness(str(p)))
            shutil.copyfile(best, out_path)
            for c in candidates:
                try:
                    c.unlink(missing_ok=True)
                except Exception:
                    pass
            return out_path
    except subprocess.CalledProcessError:
        pass
    # Fallback: FFmpeg's own representative-frame filter
    subprocess.run(
        [
            "ffmpeg",
            "-nostdin",
            "-y",
            "-i",
            video_path,
            "-vf",
            f"thumbnail=150,scale={width}:{height}:force_original_aspect_ratio=increase,crop={width}:{height}",
            "-frames:v",
            "1",
            out_path,
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=True,
        timeout=_FFMPEG_TIMEOUT_SEC,
    )
    return out_path


def _fit_font(
    draw,
    word: str,
    base_size: int,
    max_w: int,
    font_path: str | None,
    style: dict | None = None,
):
    size = base_size
    font = resolve_font(size, font_path, style)
    bbox = draw.textbbox((0, 0), word, font=font)
    while (bbox[2] - bbox[0]) > max_w and size > 18:
        size -= 4
        font = resolve_font(size, font_path, style)
        bbox = draw.textbbox((0, 0), word, font=font)
    return font, bbox


def _draw_text(draw, xy, text, font, fill, stroke_width=0, stroke_fill=None) -> None:
    """Pillow versions before stroke support simply ignore the outline."""
    try:
        draw.text(
            xy,
            text,
            font=font,
            fill=fill,
            stroke_width=int(stroke_width),
            stroke_fill=stroke_fill,
        )
    except TypeError:
        draw.text(xy, text, font=font, fill=fill)


FRAMES = ("none", "solid", "double", "film")
SHAPES = ("none", "circle", "rect")


def generate_viral_thumbnail(
    video_path: str,
    output_thumb_path: str,
    hook_words: str = "AFRICA'S HIGHEST PEAK",
    font_path: str | None = None,
    accent: str = "yellow",
    gradient: str = "left",
    border: bool = True,
    width: int = 1280,
    height: int = 720,
    text_style: dict | None = None,
    frame: str | None = None,
    shape: str | None = None,
    frame_time_sec: float | None = None,
) -> str:
    """Design a 1280x720 thumbnail: sharp/selected frame + contrast boost + gradient + 3-word hook."""
    raw = str(Path(output_thumb_path).with_name("raw_best_frame.jpg"))
    if frame_time_sec is not None and frame_time_sec >= 0:
        # Manual frame pick: extract exact frame, then fall back to sharpest if it fails.
        try:
            subprocess.run(
                [
                    "ffmpeg", "-nostdin", "-y",
                    "-ss", str(float(frame_time_sec)),
                    "-i", video_path,
                    "-vf", f"scale={width}:{height}:force_original_aspect_ratio=increase,crop={width}:{height}",
                    "-frames:v", "1", raw,
                ],
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True, timeout=_FFMPEG_TIMEOUT_SEC,
            )
        except Exception:
            extract_best_frame(video_path, raw, width=width, height=height)
    else:
        extract_best_frame(video_path, raw, width=width, height=height)

    img = Image.open(raw).convert("RGBA")
    img = ImageEnhance.Contrast(img).enhance(1.22)
    img = ImageEnhance.Color(img).enhance(1.25)

    overlay = Image.new("RGBA", img.size, (0, 0, 0, 0))
    gd = ImageDraw.Draw(overlay)
    if gradient == "bottom":
        band = int(height * 0.62)
        for i in range(band):
            alpha = int(210 * (i / band))  # darkest at bottom edge
            gd.line(
                [(0, height - band + i), (width, height - band + i)],
                fill=(10, 10, 15, alpha),
            )
    else:
        band = int(width * 0.62)
        for x in range(band):
            alpha = int(210 * (1 - x / band))  # darkest at left edge
            gd.line([(x, 0), (x, height)], fill=(10, 10, 15, alpha))
    img = Image.alpha_composite(img, overlay)

    draw = ImageDraw.Draw(img)
    accent_rgb = ACCENTS.get(accent, ACCENTS["yellow"])
    style = normalize_text_style(text_style) if text_style is not None else None
    styled = style is not None and style["preset"] != "default"
    words = hook_words.upper().split()[:3]
    x = int(width * 0.0586)  # ~75px at 720p
    y = int(height * 0.208)  # ~150px at 720p
    scale = style["font_scale"] / 100.0 if styled else 1.0
    base_size = int(height * 0.146 * scale)  # ~105px at 720p

    # Simple shape behind text area (Plan 8)
    shape_kind = (shape or "none").lower().strip()
    if shape_kind not in SHAPES:
        shape_kind = "none"
    if shape_kind == "rect":
        bar_w = int(width * 0.018)
        draw.rectangle(
            [
                int(width * 0.03),
                int(height * 0.16),
                int(width * 0.03) + bar_w,
                int(height * 0.78),
            ],
            fill=accent_rgb + (220,),
        )
    elif shape_kind == "circle":
        r = int(height * 0.09)
        cx, cy = width - int(width * 0.1), int(height * 0.14)
        draw.ellipse(
            [cx - r, cy - r, cx + r, cy + r],
            fill=accent_rgb + (210,),
            outline=(255, 255, 255, 220),
            width=4,
        )

    for idx, word in enumerate(words):
        font, bbox = _fit_font(
            draw, word, base_size, width - 2 * x, font_path, style if styled else None
        )
        tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
        if styled:
            outline_rgb = hex_rgb(style["outline_color"])
            stroke = int(style["outline_width"]) // 2
            alpha = int(round(255 * (1 - style["background_opacity"] / 100.0)))
            if style["background_opacity"] > 0:
                draw.rounded_rectangle(
                    [x - 16, y - 8, x + tw + 16, y + th + 10],
                    radius=12,
                    fill=hex_rgb(style["background_color"]) + (alpha,),
                )
            if idx == len(words) - 1:
                pad_x, pad_y = 22, 14
                draw.rounded_rectangle(
                    [x - pad_x, y - pad_y, x + tw + pad_x, y + th + pad_y + 10],
                    radius=18,
                    fill=accent_rgb + (255,),
                )
                _draw_text(
                    draw,
                    (x, y),
                    word,
                    font,
                    (15, 15, 15, 255),
                    stroke,
                    outline_rgb + (255,),
                )
            else:
                _draw_text(
                    draw,
                    (x, y),
                    word,
                    font,
                    hex_rgb(style["base_color"]) + (255,),
                    stroke,
                    outline_rgb + (255,),
                )
        elif idx == len(words) - 1:
            pad_x, pad_y = 22, 14
            draw.rounded_rectangle(
                [x - pad_x, y - pad_y, x + tw + pad_x, y + th + pad_y + 10],
                radius=18,
                fill=accent_rgb + (255,),
            )
            fill = (15, 15, 15, 255) if accent != "white" else (15, 15, 15, 255)
            draw.text((x, y), word, font=font, fill=fill)
        else:
            draw.text((x + 6, y + 6), word, font=font, fill=(0, 0, 0, 230))
            draw.text((x, y), word, font=font, fill=(255, 255, 255, 255))
        y += th + int(height * 0.0625)

    frame_kind = (frame or ("solid" if border else "none")).lower().strip()
    if frame_kind not in FRAMES:
        frame_kind = "solid" if border else "none"
    if frame_kind == "solid":
        draw.rectangle(
            [0, 0, width - 1, height - 1], outline=accent_rgb + (255,), width=8
        )
    elif frame_kind == "double":
        draw.rectangle(
            [0, 0, width - 1, height - 1], outline=accent_rgb + (255,), width=8
        )
        inset = 18
        draw.rectangle(
            [inset, inset, width - 1 - inset, height - 1 - inset],
            outline=(255, 255, 255, 210),
            width=3,
        )
    elif frame_kind == "film":
        draw.rectangle(
            [0, 0, width - 1, height - 1], outline=(20, 20, 20, 255), width=14
        )
        hole_w, hole_h, gap, margin = 18, 12, 28, 18
        for hx in range(margin, width - margin, gap):
            draw.rounded_rectangle(
                [hx, 6, hx + hole_w, 6 + hole_h], radius=3, fill=(230, 230, 230, 230)
            )
            draw.rounded_rectangle(
                [hx, height - 6 - hole_h, hx + hole_w, height - 6],
                radius=3,
                fill=(230, 230, 230, 230),
            )

    Path(output_thumb_path).parent.mkdir(parents=True, exist_ok=True)
    img.convert("RGB").save(output_thumb_path, "JPEG", quality=90, optimize=True)
    Path(raw).unlink(missing_ok=True)
    return output_thumb_path


@lru_cache(maxsize=256)
def _has_audio(path: str) -> bool:
    try:
        res = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-select_streams",
                "a",
                "-show_entries",
                "stream=index",
                "-of",
                "csv=p=0",
                path,
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            check=True,
            timeout=_FFMPEG_TIMEOUT_SEC,
        )
        return bool(res.stdout.strip())
    except Exception as e:
        # If probing fails, avoid mapping a non-existent audio stream in FFmpeg.
        logging.getLogger(__name__).warning(
            "Could not probe audio stream for %s (%s); assuming no audio", path, e
        )
        return False


HOOK_BANNER_W = 300
HOOK_BANNER_H = 1920
HOOK_BANNER_MARGIN = 36
SAFE_TOP = 120
SAFE_BOTTOM = 260  # keep clear of captions/buttons
SAFE_RIGHT = 120   # keep clear of like/share UI

CROP_POSITIONS = {
    "center": ("(iw-ow)/2", "(ih-oh)/2"),
    "top": ("(iw-ow)/2", "0"),
    "bottom": ("(iw-ow)/2", "(ih-oh)"),
    "left": ("0", "(ih-oh)/2"),
    "right": ("(iw-ow)", "(ih-oh)/2"),
}
HOOK_POSITIONS = ("top", "middle", "bottom")


def _vertical_column(
    draw: ImageDraw.ImageDraw,
    text: str,
    max_height: int,
    base_size: int,
    min_size: int,
    font_path: str | None,
    style: dict | None,
    fill: tuple[int, int, int],
    outline: tuple[int, int, int] | None,
    stroke: int,
) -> Image.Image:
    """Render text rotated 90° CCW so it reads bottom → top, shrunk to fit."""
    size = base_size
    while True:
        font = resolve_font(size, font_path, style)
        bbox = draw.textbbox((0, 0), text, font=font, stroke_width=stroke)
        width = bbox[2] - bbox[0] + 2 * stroke + 10
        if width <= max_height or size <= min_size:
            break
        size -= 4
    pad = stroke + 5
    layer = Image.new(
        "RGBA",
        (width, bbox[3] - bbox[1] + 2 * pad),
        (0, 0, 0, 0),
    )
    _draw_text(
        ImageDraw.Draw(layer),
        (pad - bbox[0], pad - bbox[1]),
        text,
        font,
        fill + (255,),
        stroke,
        outline + (255,) if outline else None,
    )
    return layer.rotate(90, expand=True)


def _make_banner(
    path: str,
    label: str,
    title: str,
    accent: str,
    font_path: str | None,
    style: dict | None = None,
    lower_third: dict | None = None,
    hook_position: str = "top",
) -> None:
    """Vertical 9:16 hook banner: left side, safe-area aware (keeps right/bottom UI clear)."""
    w, h = HOOK_BANNER_W, HOOK_BANNER_H
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    styled = style is not None and style["preset"] != "default"
    accent_rgb = ACCENTS.get(accent, ACCENTS["yellow"])
    if styled and style["background_opacity"] > 0:
        alpha = int(round(255 * (1 - style["background_opacity"] / 100.0)))
        bg = hex_rgb(style["background_color"]) + (alpha,)
    else:
        bg = (8, 8, 12, 205)
    d.rounded_rectangle([0, 0, w - 1, h - 1], radius=30, fill=bg)

    scale = style["font_scale"] / 100.0 if styled else 1.0
    stroke = max(1, style["outline_width"] // 2) if styled else 2
    outline = hex_rgb(style["outline_color"]) if styled else (0, 0, 0)
    base_rgb = hex_rgb(style["base_color"]) if styled else (255, 255, 255)
    active_rgb = hex_rgb(style["highlight_color"]) if styled else accent_rgb
    render_style = style if styled else None

    lower = normalize_lower_third(lower_third)
    labels = [lower[key] for key in ("speaker", "location", "topic") if lower[key]]

    hook_text = (title or label).upper()
    sub_parts: list[str] = []
    if title:
        sub_parts.append(label.upper())
    if labels:
        sub_parts.append("  |  ".join(labels))
    sub_text = "  /  ".join(sub_parts)

    max_height = h - (SAFE_TOP + SAFE_BOTTOM)
    hook_col = _vertical_column(
        d, hook_text, max_height, int(72 * scale), 18,
        font_path, render_style, active_rgb, outline, stroke,
    )
    columns = [hook_col]

    if hook_col.height > max_height and " " in hook_text:
        words = hook_text.split()
        middle = len(words) // 2
        columns = [
            _vertical_column(d, " ".join(words[:middle]), max_height, int(66 * scale), 18,
                font_path, render_style, active_rgb, outline, stroke),
            _vertical_column(d, " ".join(words[middle:]), max_height, int(66 * scale), 18,
                font_path, render_style, active_rgb, outline, stroke),
        ]
    elif sub_text:
        columns.append(_vertical_column(
            d, sub_text, max_height, int(40 * scale), 16,
            font_path, render_style, base_rgb, outline, stroke,
        ))

    total_h = max(c.height for c in columns)
    pos = (hook_position or "top").lower().strip()
    if pos == "bottom":
        y0 = max(SAFE_TOP, h - SAFE_BOTTOM - total_h)
    elif pos == "middle":
        y0 = max(SAFE_TOP, (h - total_h) // 2)
    else:
        y0 = SAFE_TOP

    x = w - 22
    for col in columns:
        x -= col.width
        img.alpha_composite(col, (max(0, x), y0 + (total_h - col.height) // 2))
        x -= 14

    Path(path).parent.mkdir(parents=True, exist_ok=True)
    img.save(path)


def _crop_filter(target_w: int, target_h: int, crop_position: str = "center") -> str:
    pos = (crop_position or "center").lower().strip()
    cx, cy = CROP_POSITIONS.get(pos, CROP_POSITIONS["center"])
    return (
        f"crop='min(iw,ih*{target_w}/{target_h})':'min(ih,iw*{target_h}/{target_w})':{cx}:{cy},"
        f"scale={target_w}:{target_h},setsar=1"
    )


def export_three_vertical_shorts(
    master_16_9_video: str,
    output_dir: str,
    clip_length_sec: int = 40,
    start_times: list[float] | None = None,
    title: str = "",
    phases: list[str] | None = None,
    accent: str = "yellow",
    font_path: str | None = None,
    banner_sec: float = 5.0,
    text_style: dict | None = None,
    lower_third: dict | None = None,
    export_preset: Any = None,
    export_fps: Any = None,
    crop_position: str = "center",
    hook_position: str = "top",
) -> list[str]:
    """Slice a master into 3 safe-cropped 9:16 Shorts with a safe-area hook banner."""
    preset = normalize_export_preset(export_preset)
    fps = normalize_export_fps(export_fps)
    out_dir = Path(output_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    starts = start_times or [0, 45, 90]
    phases = phases or ["THE HOOK", "THE CLIMAX", "THE REVEAL"]
    audio = _has_audio(master_16_9_video)
    style = normalize_text_style(text_style) if text_style is not None else None
    lower = normalize_lower_third(lower_third)
    short_paths: list[str] = []

    vf = _crop_filter(1080, 1920, crop_position)
    if fps:
        vf += f",fps={fps}"
    for idx, start in enumerate(starts[:3], start=1):
        phase = phases[idx - 1] if idx - 1 < len(phases) else f"PART {idx}"
        label = f"PART {idx}: {phase}"
        banner = str(out_dir / f"banner_{idx}.png")
        _make_banner(banner, label, title, accent, font_path, style, lower, hook_position=hook_position)
        out_path = str(out_dir / f"short_part_{idx}_9x16.mp4")

        # Banner is a full-height transparent PNG with content positioned inside safe areas.
        overlay_x = HOOK_BANNER_MARGIN
        filter_complex = (
            f"[0:v]{vf}[v];"
            f"[v][1:v]overlay={overlay_x}:0:"
            f"enable='between(t,0,{banner_sec})':"
            "eof_action=pass,format=yuv420p[out]"
        )
        cmd = [
            "ffmpeg", "-nostdin", "-y",
            "-ss", str(start), "-i", master_16_9_video,
            "-loop", "1", "-t", str(banner_sec), "-i", banner,
            "-t", str(clip_length_sec),
            "-filter_complex", filter_complex,
            "-map", "[out]",
        ]
        if audio:
            cmd += ["-map", "0:a:0"] + audio_encode_args(preset)
        else:
            cmd += ["-an"]
        cmd += [
            "-c:v", "libx264", *video_encode_args(preset),
            "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
            "-movflags", "+faststart", "-threads", "0", out_path,
        ]
        subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True, timeout=_FFMPEG_TIMEOUT_SEC)
        short_paths.append(out_path)
        try:
            Path(banner).unlink(missing_ok=True)
        except Exception:
            pass

    return short_paths

def _video_dims(path: str) -> tuple[int, int] | None:
    try:
        res = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=width,height",
                "-of",
                "csv=p=0:s=x",
                path,
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            check=True,
            timeout=_FFMPEG_TIMEOUT_SEC,
        )
        raw = (res.stdout or "").strip()
        if "x" in raw:
            w, h = raw.split("x", 1)
            return int(w), int(h)
    except Exception as e:
        logging.getLogger(__name__).warning(
            "Could not probe video dimensions for %s: %s", path, e
        )
    return None


def _target_2k_dims(width: int, height: int) -> tuple[int, int]:
    if width <= 0 or height <= 0:
        return (2560, 1440)
    ratio = width / height
    if ratio >= 1.2:
        return (2560, 1440)  # landscape
    if ratio <= 1 / 1.2:
        return (1440, 2560)  # portrait
    return (1440, 1440)  # square-ish


def reexport_master_video(
    input_path: str,
    output_path: str,
    upscale_2k: bool = False,
    loudnorm: bool = False,
    export_preset: Any = None,
    export_resolution: Any = "source",
    export_fps: Any = None,
    target_aspect: str = "source",
    crop_position: str = "center",
) -> str:
    """Re-export a master video with social-ready encoding and optional geometry changes."""
    preset = normalize_export_preset(export_preset)
    resolution = normalize_export_resolution(export_resolution)
    fps = normalize_export_fps(export_fps)
    vf_parts = []
    dims = _video_dims(input_path) or (1920, 1080)
    tw, th = target_dims(*dims, resolution) or (0, 0)
    if not tw and upscale_2k:
        tw, th = _target_2k_dims(*dims)
    if not tw:
        tw, th = dims
    # ensure even
    tw = max(2, int(tw) - (int(tw) % 2))
    th = max(2, int(th) - (int(th) % 2))
    aspect = (target_aspect or "source").lower().strip()
    if aspect in ("1:1", "4:5", "9:16", "16:9"):
        # Social-native sizes by aspect; respect explicit resolution when selected.
        if resolution == "4k":
            targets = {"16:9": (3840,2160), "9:16": (2160,3840), "1:1": (2160,2160), "4:5": (2160,2700)}
            tw, th = targets[aspect]
        elif resolution == "2k":
            targets = {"16:9": (2560,1440), "9:16": (1440,2560), "1:1": (1440,1440), "4:5": (1440,1800)}
            tw, th = targets[aspect]
        elif resolution == "1080p":
            targets = {"16:9": (1920,1080), "9:16": (1080,1920), "1:1": (1080,1080), "4:5": (1080,1350)}
            tw, th = targets[aspect]
        else:
            # source: keep source scale but enforce aspect (no upscale beyond source long side)
            sw, sh = dims
            long_side = max(sw, sh)
            if aspect == "16:9":
                tw, th = long_side, int(round(long_side * 9/16))
            elif aspect == "9:16":
                th2 = long_side
                tw, th = int(round(th2 * 9/16)), th2
            elif aspect == "1:1":
                tw = th = min(sw, sh)
            else: # 4:5
                tw = min(sw, sh)
                th = int(round(tw * 5/4))
                if th > max(sw,sh):
                    th = max(sw,sh); tw = int(round(th*4/5))
        tw = max(2, int(tw) - (int(tw) % 2))
        th = max(2, int(th) - (int(th) % 2))
        vf_parts.append(_crop_filter(tw, th, crop_position))
    else:
        if (tw, th) != dims:
            vf_parts.append(f"scale={tw}:{th}:force_original_aspect_ratio=decrease")
            vf_parts.append(f"pad={tw}:{th}:(ow-iw)/2:(oh-ih)/2:black")
    if fps:
        vf_parts.append(f"fps={fps}")
    vf_parts.append("format=yuv420p")

    has_audio = _has_audio(input_path)
    cmd = [
        "ffmpeg",
        "-nostdin",
        "-y",
        "-i",
        input_path,
        "-map",
        "0:v:0",
    ]
    if has_audio:
        cmd += ["-map", "0:a:0"]
    cmd += [
        "-vf",
        ",".join(vf_parts),
        "-c:v",
        "libx264",
        *video_encode_args(preset),
        "-colorspace",
        "bt709",
        "-color_primaries",
        "bt709",
        "-color_trc",
        "bt709",
    ]
    if has_audio:
        if loudnorm:
            cmd += ["-af", "loudnorm=I=-16:TP=-1.5:LRA=11"]
        cmd += audio_encode_args(preset)
    else:
        cmd += ["-an"]
    cmd += [
        "-movflags",
        "+faststart",
        "-threads",
        "0",
        output_path,
    ]
    subprocess.run(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=True,
        timeout=_FFMPEG_TIMEOUT_SEC,
    )
    return output_path
