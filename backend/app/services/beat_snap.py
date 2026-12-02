"""Snap cut points to the nearest musical beat/onset and zero crossing.

Lossy sources and arbitrary typed timestamps can land mid-beat or mid-cycle,
which makes the join sound clipped. This module decodes a short window around
each proposed boundary, finds the nearest strong transient (spectral-flux
onset) and then nudges the boundary to the closest zero crossing so the waveform
continues cleanly at the seam. It is deliberately dependency-light: numpy +
scipy + the FFmpeg binary already required by the cut pipeline.
"""

from __future__ import annotations

import io
import logging
import subprocess
import wave
from typing import Callable

import numpy as np
from scipy.signal import find_peaks

from app.services.job_context import run_ffmpeg

logger = logging.getLogger(__name__)

Runner = Callable[..., subprocess.CompletedProcess]

ANALYSIS_SR = 22050
FRAME_SIZE = 1024
HOP_SIZE = 256
# Keep the analysis window local: beat/tempo can change across a long clip.
ANALYSIS_WINDOW_SEC = 1.6
MAX_SHIFT_SEC = 0.35
MIN_INTERVAL_SEC = 0.05
ZERO_CROSS_SEARCH_SEC = 0.01
EDGE_EPSILON_SEC = 1e-3


def _decode_window(
    src: str,
    center_sec: float,
    duration_sec: float,
    runner: Runner,
) -> tuple[np.ndarray, float] | None:
    """Decode a mono analysis window around ``center_sec``.

    Returns (samples in [-1, 1], window start time) or None when the source has
    no usable audio at that point.
    """
    start = max(0.0, center_sec - ANALYSIS_WINDOW_SEC)
    end = min(duration_sec, center_sec + ANALYSIS_WINDOW_SEC)
    length = end - start
    if length < 0.25:
        return None
    cmd = [
        "ffmpeg",
        "-nostdin",
        "-hide_banner",
        "-v",
        "error",
        "-ss",
        f"{start:.6f}",
        "-t",
        f"{length:.6f}",
        "-i",
        src,
        "-vn",
        "-map",
        "0:a:0",
        "-ac",
        "1",
        "-ar",
        str(ANALYSIS_SR),
        "-f",
        "wav",
        "pipe:1",
    ]
    try:
        proc = runner(cmd)
    except (subprocess.CalledProcessError, OSError):
        return None
    raw = proc.stdout or b""
    if not raw:
        return None
    try:
        with wave.open(io.BytesIO(raw), "rb") as handle:
            width = handle.getsampwidth()
            channels = handle.getnchannels()
            frames = handle.readframes(handle.getnframes())
    except (wave.Error, EOFError):
        return None
    if width != 2 or not frames:
        return None
    samples = np.frombuffer(frames, dtype="<i2").astype(np.float32) / 32768.0
    if channels > 1:
        samples = samples.reshape(-1, channels).mean(axis=1)
    return samples, start


def _onset_times(samples: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Return candidate onset times (window-relative) and their strengths."""
    if samples.size < FRAME_SIZE:
        return np.empty(0), np.empty(0)
    peak = float(np.max(np.abs(samples)))
    if peak <= 1e-6:
        return np.empty(0), np.empty(0)
    x = samples / peak
    count = 1 + (x.size - FRAME_SIZE) // HOP_SIZE
    offsets = np.arange(FRAME_SIZE)[None, :] + HOP_SIZE * np.arange(count)[:, None]
    frames = x[offsets] * np.hanning(FRAME_SIZE)
    spectrum = np.abs(np.fft.rfft(frames, axis=1))
    # Plain positive spectral flux: a transient raises energy in every band,
    # while a sustained tone barely changes from frame to frame.
    flux = np.maximum(0.0, np.diff(spectrum, axis=0)).sum(axis=1)
    if flux.size == 0:
        return np.empty(0), np.empty(0)
    times = (
        np.arange(flux.size) * HOP_SIZE + HOP_SIZE + FRAME_SIZE / 2.0
    ) / ANALYSIS_SR
    return times, flux


def _choose_onset(
    samples: np.ndarray,
    target_sec: float,
    max_shift: float,
) -> float:
    """Pick the nearest strong onset to the target, or keep the target."""
    times, strength = _onset_times(samples)
    if times.size == 0:
        return target_sec
    top = float(np.max(strength))
    if top <= 1e-9:
        return target_sec
    peaks, _ = find_peaks(
        strength,
        height=0.08 * top,
        prominence=0.05 * top,
        distance=max(1, int(0.08 * ANALYSIS_SR / HOP_SIZE)),
    )
    if peaks.size == 0:
        return target_sec
    candidates = times[peaks]
    distances = np.abs(candidates - target_sec)
    in_range = distances <= max_shift
    if not np.any(in_range):
        return target_sec
    candidates = candidates[in_range]
    distances = distances[in_range]
    strengths = strength[peaks][in_range]
    # Nearest wins; strength only breaks ties inside one analysis hop.
    order = np.lexsort((-strengths, distances))
    return float(candidates[order[0]])


def _nearest_zero_crossing(
    samples: np.ndarray,
    target_sec: float,
    max_shift: float,
) -> float:
    """Move to the closest sign change within a few milliseconds."""
    index = int(round(target_sec * ANALYSIS_SR))
    if index <= 0 or index >= samples.size:
        return target_sec
    radius = max(1, int(ZERO_CROSS_SEARCH_SEC * ANALYSIS_SR))
    lo = max(0, index - radius)
    hi = min(samples.size, index + radius + 1)
    segment = samples[lo:hi]
    crossings = np.where(np.signbit(segment[:-1]) != np.signbit(segment[1:]))[0]
    if crossings.size == 0:
        return target_sec
    absolute = crossings + lo
    nearest = int(absolute[np.argmin(np.abs(absolute - index))])
    snapped = nearest / ANALYSIS_SR
    if abs(snapped - target_sec) > max_shift:
        return target_sec
    return snapped


def _snap_boundary(
    src: str,
    target_sec: float,
    duration_sec: float,
    max_shift: float,
    runner: Runner,
) -> float:
    if target_sec <= EDGE_EPSILON_SEC or duration_sec - target_sec <= EDGE_EPSILON_SEC:
        return target_sec
    decoded = _decode_window(src, target_sec, duration_sec, runner)
    if decoded is None:
        return target_sec
    samples, window_start = decoded
    relative_target = target_sec - window_start
    onset = _choose_onset(samples, relative_target, max_shift)
    snapped = window_start + _nearest_zero_crossing(
        samples, onset, min(0.01, max_shift)
    )
    # Never move further than the caller allows.
    snapped = min(max(snapped, target_sec - max_shift), target_sec + max_shift)
    return snapped


def snap_cut_points(
    src: str,
    start_sec: float,
    end_sec: float,
    duration_sec: float,
    *,
    max_shift: float = MAX_SHIFT_SEC,
    runner: Runner = run_ffmpeg,
) -> tuple[float, float]:
    """Return beat/zero-crossing-aligned ``(start, end)`` for a removal range.

    Falls back to the original bounds when snapping would invert the range,
    leave the file, or when the source has no audio at a boundary.
    """
    if max_shift <= 0:
        return start_sec, end_sec
    try:
        new_start = _snap_boundary(
            src, start_sec, duration_sec, max_shift, runner
        )
        new_end = _snap_boundary(src, end_sec, duration_sec, max_shift, runner)
    except Exception:
        return start_sec, end_sec
    if (
        new_start < 0
        or new_end > duration_sec
        or new_end - new_start < MIN_INTERVAL_SEC
    ):
        return start_sec, end_sec
    if (
        abs(new_start - start_sec) > EDGE_EPSILON_SEC
        or abs(new_end - end_sec) > EDGE_EPSILON_SEC
    ):
        logger.debug(
            "beat-snap moved cut %.3fs-%.3fs to %.3fs-%.3fs",
            start_sec,
            end_sec,
            new_start,
            new_end,
        )
    return new_start, new_end


__all__ = [
    "ANALYSIS_SR",
    "MAX_SHIFT_SEC",
    "snap_cut_points",
    "_choose_onset",
    "_decode_window",
    "_nearest_zero_crossing",
    "_onset_times",
]
