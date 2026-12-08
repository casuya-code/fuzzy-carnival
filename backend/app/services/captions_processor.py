"""Animated word-by-word captions (ASS / libass) with social-media safe zones.

Zero extra AI: the website already knows the narration script and the intro music
delay, so word timings are derived from character weights + punctuation pauses.
FFmpeg's libass renderer burns the generated .ass file into the video.
"""

import os
import re
import subprocess
from functools import lru_cache
from pathlib import Path

from app.config import (
    DEFAULT_INTRO_SEC,
    MAX_WORDS_PER_CHUNK,
    SOCIAL_AUDIO_BITRATE,
    SOCIAL_AUDIO_RATE,
    SOCIAL_BUFSIZE,
    SOCIAL_MAXRATE,
    SOCIAL_VIDEO_CRF,
    SOCIAL_VIDEO_PRESET,
)
from app.services.media_math import (
    DEFAULT_ASPECT_RATIO,
    SAFE_ZONES,
    upscale_dims as _upscale_dims,
)
from app.services.text_styles import (
    ass_color,
    has_lower_third,
    normalize_lower_third,
    normalize_text_style,
    style_to_ass_style,
)


@lru_cache(maxsize=256)
def _has_audio_stream_cached(path: str) -> bool:
    try:
        probe = subprocess.run(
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
        )
        return bool(probe.stdout.strip())
    except Exception:
        return True


HIGHLIGHT = "&H00FFFF&"  # ASS BGR -> bright yellow
BASE = "&HFFFFFF&"  # white
MAX_HOOK_CHARS = 120
HOOK_POSITIONS = {"top", "middle", "bottom"}


def normalize_hook_text(raw: str | None) -> str:
    """Keep opening hook text short enough for one social-video title card."""
    text = (raw or "").strip()
    if len(text) > MAX_HOOK_CHARS:
        raise ValueError(f"hook_text must be at most {MAX_HOOK_CHARS} characters")
    return text


def normalize_hook_duration(value: object) -> float:
    try:
        duration = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError("hook_duration_sec must be a number") from exc
    return max(1.0, min(15.0, duration))


def normalize_hook_position(value: str | None) -> str:
    position = (value or "top").strip().lower()
    if position not in HOOK_POSITIONS:
        allowed = ", ".join(sorted(HOOK_POSITIONS))
        raise ValueError(f"hook_position must be one of {allowed}")
    return position


def _ass_escape(value: str) -> str:
    """Escape hook text for ASS dialogue (braces, backslashes and newlines)."""
    return (
        value.replace("\\", "/")
        .replace("{", "(")
        .replace("}", ")")
        .replace("\r\n", "\n")
        .replace("\r", "\n")
        .replace("\n", "\\N")
    )


def format_ass_time(seconds: float) -> str:
    """Seconds -> ASS timestamp H:MM:SS.cs (with correct minute/second rollover)."""
    total_cs = max(0, int(round(float(seconds) * 100)))
    hrs, rem = divmod(total_cs, 360000)
    mins, rem = divmod(rem, 6000)
    secs, cs = divmod(rem, 100)
    return f"{hrs}:{mins:02d}:{secs:02d}.{cs:02d}"


def format_srt_time(seconds: float) -> str:
    """Seconds -> SRT timestamp HH:MM:SS,mmm."""
    total_ms = max(0, int(round(float(seconds) * 1000)))
    hrs, rem = divmod(total_ms, 3600000)
    mins, rem = divmod(rem, 60000)
    secs, ms = divmod(rem, 1000)
    return f"{hrs:02d}:{mins:02d}:{secs:02d},{ms:03d}"


def format_vtt_time(seconds: float) -> str:
    """Seconds -> WebVTT timestamp HH:MM:SS.mmm."""
    return format_srt_time(seconds).replace(',', '.', 1)


def _weight(word: str) -> int:
    """Character-weighted duration with small pauses for punctuation."""
    core = re.sub(r"[^\w]", "", word, flags=re.UNICODE)
    w = max(2, len(core))
    if word.endswith((",", ";", ":")):
        w += 3
    elif word.endswith((".", "!", "?")):
        w += 5
    return w


def time_words(
    script_text: str,
    voice_duration: float,
    intro_delay_sec: float = DEFAULT_INTRO_SEC,
):
    """Distribute voice_duration across words, proportional to character weight."""
    words = script_text.strip().split()
    if not words:
        return []
    # Nothing to show when the remaining speech window is tiny (M19).
    voice_duration = max(0.0, float(voice_duration))
    if voice_duration <= 0.25:
        return []
    cursor = max(0.0, float(intro_delay_sec))
    weights = [_weight(w) for w in words]
    total = float(sum(weights)) or 1.0
    out = []
    for w, weight in zip(words, weights):
        dur = (weight / total) * voice_duration
        out.append(
            {
                "word": w,
                "start": cursor,
                "end": cursor + dur,
                "duration": dur,
                "weight": weight,
            }
        )
        cursor += dur
    return out


def _resolve_font_family(font_path: str | None) -> str | None:
    if not font_path:
        return None
    path = Path(font_path)
    if not path.is_file():
        return None
    try:
        from PIL import ImageFont

        family, _style = ImageFont.truetype(str(path), 24).getname()
        return family or path.stem
    except Exception:
        return None


def _ass_style(
    zone: dict,
    font_size: int | None,
    outline: int,
    caption_style=None,
    font_path: str | None = None,
) -> tuple[str, dict]:
    """Build the caption style line and return the normalized style as well."""
    style = normalize_text_style(caption_style)
    if font_size is not None:
        style["font_scale"] = max(
            70, min(140, int(round(font_size / zone["font"] * 100)))
        )
    if outline != 5:
        style["outline_width"] = max(0, min(12, int(outline)))
    family = _resolve_font_family(font_path)
    if family:
        style["font_family"] = family
    return style_to_ass_style("ViralCap", style, zone), style


def chunk_count(word_count: int, words_per_chunk: int) -> int:
    """Number of caption chunks for a given word count."""
    n = max(1, min(int(words_per_chunk), MAX_WORDS_PER_CHUNK))
    return (max(0, int(word_count)) + n - 1) // n


def _caption_chunks(timings: list[dict], words_per_chunk: int) -> list[dict]:
    n = max(1, min(int(words_per_chunk), MAX_WORDS_PER_CHUNK))
    chunks = []
    for i in range(0, len(timings), n):
        chunk = timings[i:i + n]
        if not chunk:
            continue
        chunks.append({
            "start": float(chunk[0]["start"]),
            "end": float(chunk[-1]["end"]),
            "text": " ".join(str(item.get("word", "")).strip() for item in chunk).strip(),
        })
    return [c for c in chunks if c["text"] and c["end"] > c["start"]]


def generate_srt_from_timings(timings: list[dict], words_per_chunk: int, output_path: str) -> str:
    """Generate a simple SRT subtitle file from timed words."""
    cues = _caption_chunks(timings, words_per_chunk)
    lines: list[str] = []
    for idx, cue in enumerate(cues, 1):
        lines.append(str(idx))
        lines.append(f"{format_srt_time(cue['start'])} --> {format_srt_time(cue['end'])}")
        lines.append(cue["text"])
        lines.append("")
    dest = Path(output_path)
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text("\n".join(lines).rstrip() + ("\n" if lines else ""), encoding="utf-8")
    return str(dest)


def generate_vtt_from_timings(timings: list[dict], words_per_chunk: int, output_path: str) -> str:
    """Generate a simple WebVTT subtitle file from timed words."""
    cues = _caption_chunks(timings, words_per_chunk)
    lines: list[str] = ["WEBVTT", ""]
    for cue in cues:
        lines.append(f"{format_vtt_time(cue['start'])} --> {format_vtt_time(cue['end'])}")
        lines.append(cue["text"])
        lines.append("")
    dest = Path(output_path)
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text("\n".join(lines).rstrip() + ("\n" if lines else ""), encoding="utf-8")
    return str(dest)


def _parse_timecode(raw: str) -> float:
    text = (raw or "").strip().replace(',', '.')
    m = re.match(r'^(?:(\d+):)?(\d{2}):(\d{2})\.(\d{1,3})$', text)
    if not m:
        raise ValueError(f"Invalid subtitle timestamp: {raw!r}")
    hrs = int(m.group(1) or 0)
    mins = int(m.group(2))
    secs = int(m.group(3))
    frac = (m.group(4) + '000')[:3]
    if mins >= 60 or secs >= 60:
        raise ValueError(f"Invalid subtitle timestamp: {raw!r}")
    return hrs * 3600 + mins * 60 + secs + int(frac) / 1000.0


def parse_subtitle_cues(text: str) -> list[dict]:
    """Parse simple SRT/VTT cues into {start,end,text} items."""
    src = (text or "").replace('\ufeff', '').replace('\r\n', '\n').replace('\r', '\n').strip()
    if not src:
        return []
    blocks = re.split(r'\n\s*\n', src)
    cues: list[dict] = []
    ts_re = re.compile(r'^(?P<start>[^\n]+?)\s+-->\s+(?P<end>[^\n]+?)(?:\s+.*)?$')
    for block in blocks:
        lines = [ln.rstrip() for ln in block.split('\n') if ln.strip()]
        if not lines:
            continue
        if lines[0].strip().upper() == 'WEBVTT':
            lines = lines[1:]
        if not lines:
            continue
        if len(lines) >= 2 and lines[0].strip().isdigit() and '-->' in lines[1]:
            lines = lines[1:]
        if not lines or '-->' not in lines[0]:
            continue
        m = ts_re.match(lines[0].strip())
        if not m:
            continue
        start = _parse_timecode(m.group('start').strip())
        end = _parse_timecode(m.group('end').strip())
        if end <= start:
            continue
        body = [ln.strip() for ln in lines[1:] if ln.strip() and not ln.strip().startswith('NOTE')]
        if not body:
            continue
        cue_text = ' '.join(body)
        cue_text = re.sub(r'<[^>]+>', '', cue_text)
        cue_text = re.sub(r'\s+', ' ', cue_text).strip()
        if cue_text:
            cues.append({'start': start, 'end': end, 'text': cue_text})
    return cues


def subtitle_cues_to_script(cues: list[dict]) -> str:
    return ' '.join(str(c.get('text', '')).strip() for c in cues if str(c.get('text', '')).strip()).strip()


def subtitle_cues_to_word_timings(cues: list[dict]) -> list[dict]:
    """Approximate per-word timings from cue timings (keeps editable transcript usable)."""
    out: list[dict] = []
    for cue in cues:
        text = str(cue.get('text', '')).strip()
        if not text:
            continue
        words = text.split()
        if not words:
            continue
        start = float(cue['start'])
        end = float(cue['end'])
        if end <= start:
            continue
        weights = [_weight(w) for w in words]
        total = float(sum(weights)) or 1.0
        cursor = start
        span = end - start
        for idx, (w, weight) in enumerate(zip(words, weights)):
            dur = span * (weight / total)
            w_end = end if idx == len(words) - 1 else min(end, cursor + dur)
            out.append({
                'word': w,
                'start': cursor,
                'end': w_end,
                'duration': max(0.0, w_end - cursor),
                'weight': weight,
            })
            cursor = w_end
    return out


def generate_word_by_word_ass(
    script_text: str,
    voice_duration: float,
    ass_output_path: str,
    intro_delay_sec: float = DEFAULT_INTRO_SEC,
    aspect_ratio: str = DEFAULT_ASPECT_RATIO,
    words_per_chunk: int = 3,
    font_size: int | None = None,
    outline: int = 5,
    highlight_color: str = HIGHLIGHT,
    base_color: str = BASE,
    caption_style=None,
    lower_third=None,
    lower_third_duration_sec: float = 5.0,
    font_path: str | None = None,
    hook_text: str | None = None,
    hook_duration_sec: float = 3.0,
    hook_position: str = "top",
    timings: list[dict] | None = None,
) -> str:
    """Generate a timed .ass file with karaoke captions, lower third and hook."""
    zone = SAFE_ZONES.get(aspect_ratio, SAFE_ZONES[DEFAULT_ASPECT_RATIO])
    words_per_chunk = max(1, min(int(words_per_chunk), MAX_WORDS_PER_CHUNK))
    caption_line, style = _ass_style(
        zone, font_size, outline, caption_style, font_path=font_path
    )
    lower = normalize_lower_third(lower_third)
    show_lower = has_lower_third(lower)
    hook = normalize_hook_text(hook_text)
    hook_shown = bool(hook)
    hook_duration = normalize_hook_duration(hook_duration_sec)
    hook_pos = normalize_hook_position(hook_position)

    style_lines = [caption_line]
    if hook_shown:
        # Use a position-appropriate vertical margin so top hooks don't land in the
        # middle/bottom caption area (ASS MarginV is from top for top-aligned text).
        if hook_pos == "top":
            hook_mv = 120
        elif hook_pos == "middle":
            hook_mv = 0
        else:
            hook_mv = zone["mv"]
        style_lines.append(
            style_to_ass_style(
                "Hook",
                style,
                zone,
                font_multiplier=1.28,
                position=hook_pos,
                background_opacity=max(60, int(style["background_opacity"])),
                margin_v=hook_mv,
            )
        )
    if show_lower:
        style_lines.append(
            style_to_ass_style(
                "LowerThird",
                style,
                zone,
                font_multiplier=0.78,
                position="bottom",
                alignment="left",
                background_opacity=max(70, int(style["background_opacity"])),
                margin_v=min(zone["h"] - 80, zone["mv"] + int(zone["h"] * 0.28)),
            )
        )

    # WrapStyle 2 keeps short caption chunks on one line by default; caption/hook
    # dialogue lines also carry \q1 so very long text still wraps inside safe margins.
    header = (
        "[Script Info]\n"
        "ScriptType: v4.00+\n"
        f"PlayResX: {zone['w']}\n"
        f"PlayResY: {zone['h']}\n"
        "WrapStyle: 2\n"
        "ScaledBorderAndShadow: yes\n"
        "\n"
        "[V4+ Styles]\n"
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, "
        "OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, "
        "ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, "
        "MarginL, MarginR, MarginV, Encoding\n"
        + "".join(f"{line}\n" for line in style_lines)
        + "\n"
        "[Events]\n"
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
    )

    active_color = ass_color(style["highlight_color"])
    inactive_color = ass_color(style["base_color"])
    if timings is None:
        timings = time_words(script_text, voice_duration, intro_delay_sec)
    else:
        timings = [dict(t) for t in timings if str(t.get("word", "")).strip()]
    lines = []
    for i in range(0, len(timings), words_per_chunk):
        chunk = timings[i : i + words_per_chunk]
        for active_idx, tw in enumerate(chunk):
            styled = []
            for j, item in enumerate(chunk):
                display = item["word"].upper()
                if j == active_idx:
                    styled.append(
                        f"{{\\c{active_color}}}{display}{{\\c{inactive_color}}}"
                    )
                else:
                    styled.append(display)
            text = " ".join(styled)
            lines.append(
                f"Dialogue: 0,{format_ass_time(tw['start'])},{format_ass_time(tw['end'])},"
                "ViralCap,,0,0,0,,{\\q1}" + text
            )

    if show_lower:
        pieces = [
            (key, lower[key]) for key in ("speaker", "location", "topic") if lower[key]
        ]
        styled = [
            f"{{\\c{active_color if i == 0 else inactive_color}}}{value}"
            for i, (_key, value) in enumerate(pieces)
        ]
        shown_for = max(1.0, min(15.0, float(lower_third_duration_sec)))
        lines.append(
            f"Dialogue: 0,0:00:00.00,{format_ass_time(shown_for)},"
            "LowerThird,,0,0,0,,{\\q1}" + '  |  '.join(styled)
        )

    if hook_shown:
        # Layer 1 keeps the opening hook above karaoke/lower-third text.
        # The script uses WrapStyle 2 to keep karaoke chunks on one line, so
        # opt the hook back into wrapping (\q1) within its safe-zone margins.
        lines.append(
            f"Dialogue: 1,0:00:00.00,{format_ass_time(hook_duration)},"
            f"Hook,,0,0,0,,{{\\q1\\c{active_color}}}{_ass_escape(hook)}"
        )

    dest = Path(ass_output_path)
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(
        header + "\n".join(lines) + ("\n" if lines else ""), encoding="utf-8"
    )
    return str(dest)


def ass_filter_arg(
    ass_path: str, working_dir: str | None = None, fontsdir: str | None = None
) -> str:
    """Return a libass filter argument, escaped for FFmpeg's filtergraph parser.

    Running FFmpeg with cwd=the .ass directory lets us pass a bare filename,
    which avoids Windows drive-letter/colon escaping issues entirely.
    """

    # FFmpeg filter option values treat ':' , '\' , "'" and brackets as special.
    # Windows absolute paths include a drive-letter colon, so escape ':' too.
    def _escape(value: str) -> str:
        return (
            value.replace("\\", "/")
            .replace(":", r"\:")
            .replace("'", r"\'")
            .replace("[", r"\[")
            .replace("]", r"\]")
            .replace(",", r"\,")
            .replace(";", r"\;")
        )

    if working_dir:
        name = _escape(os.path.basename(ass_path))
    else:
        name = _escape(os.path.abspath(ass_path).replace("\\", "/"))
    arg = f"ass='{name}'"
    if fontsdir:
        fd = _escape(os.path.abspath(fontsdir).replace("\\", "/"))
        arg = f"ass='{name}':fontsdir='{fd}'"
    return arg


def burn_captions_onto_video(
    input_video_path: str,
    ass_path: str,
    output_video_path: str,
    aspect_ratio: str = DEFAULT_ASPECT_RATIO,
    upscale_2k: bool = False,
    loudnorm: bool = False,
    font_path: str | None = None,
) -> str:
    """Burn the .ass file into the video with libass and export social-ready audio/video."""
    in_abs = os.path.abspath(input_video_path)
    out_abs = os.path.abspath(output_video_path)
    ass_abs = os.path.abspath(ass_path)
    work_dir = os.path.dirname(ass_abs)
    fontsdir = (
        str(Path(font_path).parent) if font_path and Path(font_path).is_file() else None
    )

    vf_parts = [ass_filter_arg(ass_abs, working_dir=work_dir, fontsdir=fontsdir)]
    dims = _upscale_dims(aspect_ratio, upscale_2k)
    if dims:
        vf_parts.append(f"scale={dims[0]}:{dims[1]}:flags=lanczos")
    vf_parts.append("format=yuv420p")

    has_audio = _has_audio_stream_cached(in_abs)

    cmd = [
        "ffmpeg",
        "-nostdin",
        "-y",
        "-i",
        in_abs,
        "-vf",
        ",".join(vf_parts),
        "-c:v",
        "libx264",
        "-preset",
        SOCIAL_VIDEO_PRESET,
        "-crf",
        str(SOCIAL_VIDEO_CRF),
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
    ]
    if has_audio:
        if loudnorm:
            cmd += ["-af", "loudnorm=I=-16:TP=-1.5:LRA=11"]
        cmd += [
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
        "-movflags",
        "+faststart",
        "-threads",
        "0",
        out_abs,
    ]
    subprocess.run(
        cmd, cwd=work_dir, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True
    )
    return output_video_path
