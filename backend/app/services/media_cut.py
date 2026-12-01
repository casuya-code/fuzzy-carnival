"""Shared precise "remove a time interval" logic for video and audio.

The two remaining pieces are extracted with FFmpeg and re-encoded so the cut
points are frame-accurate, then joined with the concat demuxer. Keeping this in
one place avoids the video and audio endpoints drifting apart.
"""

from __future__ import annotations

import math
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Literal

from app.services.audio_processor import get_duration
from app.services.job_context import run_ffmpeg

Runner = Callable[[list[str]], subprocess.CompletedProcess]

# Ignore sub-millisecond slivers at the edges: they make ffmpeg emit useless
# tiny segments and can break concat when the source duration is rounded.
EDGE_EPSILON_SEC = 1e-3
DURATION_TOLERANCE_SEC = 1e-6


class CutValidationError(ValueError):
    """The requested interval cannot be applied to this source."""


class MediaCutError(RuntimeError):
    """FFmpeg failed while producing the cut file."""


@dataclass(frozen=True)
class CutResult:
    duration_seconds: float
    removed_start_sec: float
    removed_end_sec: float


def _number(value: object, label: str) -> float:
    try:
        number = float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError) as exc:
        raise CutValidationError(f"{label} must be a number") from exc
    if not math.isfinite(number):
        raise CutValidationError(f"{label} must be a finite number")
    return number


def _ffmpeg_error(exc: subprocess.CalledProcessError) -> str:
    raw = exc.stderr
    if isinstance(raw, (bytes, bytearray)):
        text = raw.decode("utf-8", errors="ignore")
    else:
        text = str(raw or exc)
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    message = lines[-1] if lines else str(exc)
    return message[-500:]


def _extract_command(
    src: str,
    output: str,
    start_sec: float,
    end_sec: float | None,
    kind: Literal["video", "audio"],
) -> list[str]:
    # Put -ss before -i for fast input seeking (accurate with default
    # accurate_seek). This is dramatically faster than -ss after -i on long
    # files while remaining frame-accurate.
    cmd = ["ffmpeg", "-y"]
    cmd += ["-ss", f"{start_sec:.6f}"]
    if end_sec is not None:
        cmd += ["-t", f"{max(0.0, end_sec - start_sec):.6f}"]
    cmd += ["-i", src]
    cmd += ["-avoid_negative_ts", "make_zero"]
    if kind == "video":
        cmd += [
            "-map",
            "0:v:0",
            "-map",
            "0:a?",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "23",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-movflags",
            "+faststart",
            "-threads",
            "0",
            output,
        ]
    else:
        cmd += [
            "-map",
            "0:a:0",
            "-vn",
            "-c:a",
            "libmp3lame",
            "-q:a",
            "4",
            "-threads",
            "0",
            output,
        ]
    return cmd


def _concat_line(path: str | Path) -> str:
    # FFmpeg concat files treat backslashes as escapes and single quotes as
    # quoting. Forward slashes work on Windows too.
    safe = Path(path).as_posix().replace("'", r"'\''")
    return f"file '{safe}'\n"


def cut_media(
    src: str,
    output: str,
    remove_start_sec: object,
    remove_end_sec: object,
    kind: Literal["video", "audio"],
    *,
    runner: Runner = run_ffmpeg,
) -> CutResult:
    """Remove ``[remove_start_sec, remove_end_sec]`` and describe the result."""
    start = _number(remove_start_sec, "remove_start_sec")
    end = _number(remove_end_sec, "remove_end_sec")

    duration = _number(get_duration(src), "source duration")
    if duration <= 0:
        raise MediaCutError("Could not determine source duration")

    if start < 0:
        raise CutValidationError("remove_start_sec must be 0 or greater")
    if end <= start:
        raise CutValidationError("remove_end_sec must be greater than remove_start_sec")
    if end > duration + DURATION_TOLERANCE_SEC:
        raise CutValidationError(
            f"remove_end_sec exceeds source duration ({duration:.2f}s)"
        )

    start = min(max(start, 0.0), duration)
    end = min(end, duration)
    has_head = start > EDGE_EPSILON_SEC
    has_tail = duration - end > EDGE_EPSILON_SEC
    if not has_head and not has_tail:
        raise CutValidationError("Nothing left after removing the requested interval")

    output_path = Path(output)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    ext = "mp4" if kind == "video" else "mp3"
    part1 = output_path.parent / f"part1.{ext}"
    part2 = output_path.parent / f"part2.{ext}"

    try:
        if has_head:
            runner(_extract_command(src, str(part1), 0.0, start, kind))
        if has_tail:
            runner(_extract_command(src, str(part2), end, None, kind))

        if has_head and has_tail:
            list_file = output_path.parent / "concat.txt"
            list_file.write_text(
                _concat_line(part1) + _concat_line(part2), encoding="utf-8"
            )
            runner(
                [
                    "ffmpeg",
                    "-y",
                    "-f",
                    "concat",
                    "-safe",
                    "0",
                    "-i",
                    str(list_file),
                    "-c",
                    "copy",
                    "-movflags",
                    "+faststart",
                    "-threads",
                    "0",
                    str(output_path),
                ]
            )
        elif has_head:
            shutil.copyfile(part1, output_path)
        else:
            shutil.copyfile(part2, output_path)
    except subprocess.CalledProcessError as exc:
        raise MediaCutError(_ffmpeg_error(exc)) from exc
    except OSError as exc:
        raise MediaCutError(f"Could not write cut file: {exc}") from exc

    try:
        output_duration = _number(get_duration(str(output_path)), "output duration")
    except CutValidationError as exc:
        raise MediaCutError(str(exc)) from exc
    return CutResult(
        duration_seconds=output_duration,
        removed_start_sec=start,
        removed_end_sec=end,
    )
