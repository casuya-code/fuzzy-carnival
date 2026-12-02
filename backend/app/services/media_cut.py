"""Shared precise "remove a time interval" logic for video and audio.

The two remaining pieces are extracted with FFmpeg and re-encoded so the cut
points are frame-accurate, then joined with FFmpeg's concat *filter*. Unlike the
concat demuxer with stream copy, the filter decodes both pieces first, so codec
encoder delay/padding cannot leave a silent gap or overlap at the seam. Keeping
this in one place avoids the video and audio endpoints drifting apart.
"""

from __future__ import annotations

import logging
import math
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Literal

from app.services.audio_processor import get_duration
from app.services.beat_snap import snap_cut_points
from app.services.job_context import run_ffmpeg

logger = logging.getLogger(__name__)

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
            "-ar",
            "48000",
            "-ac",
            "2",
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


def _has_audio(path: Path) -> bool:
    """True when the piece carries an audio stream, so video joins map it."""
    try:
        probe = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-select_streams",
                "a:0",
                "-show_entries",
                "stream=codec_type",
                "-of",
                "csv=p=0",
                str(path),
            ],
            capture_output=True,
            text=True,
            check=False,
        )
    except OSError:
        return False
    return bool(probe.stdout.strip())


def _concat_demuxer_fallback(
    part1: Path,
    part2: Path,
    output: Path,
    runner: Runner,
) -> None:
    """Last-resort join: concat demuxer with re-encode for timestamp safety."""
    concat_list = output.parent / "concat_list.txt"
    concat_list.write_text(
        f"file '{part1.resolve().as_posix()}'\nfile '{part2.resolve().as_posix()}'\n",
        encoding="utf-8",
    )
    has_audio = _has_audio(part1) and _has_audio(part2)
    cmd = [
        "ffmpeg",
        "-y",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        str(concat_list),
        "-fflags",
        "+genpts",
        "-map",
        "0:v:0",
    ]
    if has_audio:
        cmd += ["-map", "0:a:0"]
    cmd += [
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "23",
        "-pix_fmt",
        "yuv420p",
        "-r",
        "30",
        "-vsync",
        "cfr",
    ]
    if has_audio:
        cmd += ["-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2"]
    else:
        cmd += ["-an"]
    cmd += ["-movflags", "+faststart", "-threads", "0", str(output)]
    logger.info("cut join: fallback concat demuxer reencode %s+%s", part1, part2)
    runner(cmd)


def _join_command(
    part1: Path,
    part2: Path,
    kind: Literal["video", "audio"],
    has_audio: bool,
    output: Path,
) -> list[str]:
    """Join two re-encoded pieces with the concat filter (no codec-delay gap)."""
    if kind == "video":
        # Normalize stream params so concat never fails on SAR/fps/format mismatch.
        vgraph = (
            "[0:v:0]settb=AVTB,setpts=PTS-STARTPTS,scale=trunc(iw/2)*2:trunc(ih/2)*2,"
            "setsar=1,fps=30,format=yuv420p[v0];"
            "[1:v:0]settb=AVTB,setpts=PTS-STARTPTS,scale=trunc(iw/2)*2:trunc(ih/2)*2,"
            "setsar=1,fps=30,format=yuv420p[v1tmp];"
            "[v1tmp][v0]scale2ref[v1][v0ref];"
            "[v0ref][v1]concat=n=2:v=1:a=0[v]"
        )
        maps = ["-map", "[v]"]
        audio_codec: list[str] = ["-an"]
        if has_audio:
            vgraph += (
                ";[0:a:0]aformat=sample_rates=48000:channel_layouts=stereo,"
                "asetpts=PTS-STARTPTS[a0];"
                "[1:a:0]aformat=sample_rates=48000:channel_layouts=stereo,"
                "asetpts=PTS-STARTPTS[a1];"
                "[a0][a1]concat=n=2:v=0:a=1[a]"
            )
            maps += ["-map", "[a]"]
            audio_codec = ["-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2"]
        return [
            "ffmpeg",
            "-y",
            "-i",
            str(part1),
            "-i",
            str(part2),
            "-filter_complex",
            vgraph,
            *maps,
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "23",
            *audio_codec,
            "-movflags",
            "+faststart",
            "-threads",
            "0",
            str(output),
        ]
    graph = (
        "[0:a:0]aformat=sample_rates=48000:channel_layouts=stereo,asetpts=PTS-STARTPTS[a0];"
        "[1:a:0]aformat=sample_rates=48000:channel_layouts=stereo,asetpts=PTS-STARTPTS[a1];"
        "[a0][a1]concat=n=2:v=0:a=1[a]"
    )
    return [
        "ffmpeg",
        "-y",
        "-i",
        str(part1),
        "-i",
        str(part2),
        "-filter_complex",
        graph,
        "-map",
        "[a]",
        "-c:a",
        "libmp3lame",
        "-q:a",
        "4",
        "-threads",
        "0",
        str(output),
    ]


def cut_media(
    src: str,
    output: str,
    remove_start_sec: object,
    remove_end_sec: object,
    kind: Literal["video", "audio"],
    *,
    snap_to_beat: bool = False,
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
    if snap_to_beat:
        start, end = snap_cut_points(
            src, start, end, duration, runner=runner
        )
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
            has_audio = kind == "audio" or (
                _has_audio(part1) and _has_audio(part2)
            )
            try:
                logger.info(
                    "cut join: kind=%s has_audio=%s parts=%s,%s src=%s",
                    kind,
                    has_audio,
                    part1,
                    part2,
                    src,
                )
                runner(
                    _join_command(part1, part2, kind, has_audio, output_path)
                )
            except subprocess.CalledProcessError as exc:
                logger.error(
                    "cut join failed (has_audio=%s): %s", has_audio, _ffmpeg_error(exc)
                )
                # Fallback 1: drop audio for video joins.
                if kind == "video" and has_audio:
                    logger.info("cut join: retrying video-only")
                    try:
                        runner(_join_command(part1, part2, kind, False, output_path))
                    except subprocess.CalledProcessError as exc2:
                        logger.error("cut join video-only failed: %s", _ffmpeg_error(exc2))
                        _concat_demuxer_fallback(part1, part2, output_path, runner)
                else:
                    _concat_demuxer_fallback(part1, part2, output_path, runner)
        elif has_head:
            shutil.copyfile(part1, output_path)
        else:
            shutil.copyfile(part2, output_path)
    except subprocess.CalledProcessError as exc:
        logger.error("cut ffmpeg failed: %s", _ffmpeg_error(exc))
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
