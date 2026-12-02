"""Tests for beat/zero-crossing cut snapping."""

import numpy as np

from app.services import beat_snap


def _click_track(duration: float = 3.0) -> np.ndarray:
    sr = beat_snap.ANALYSIS_SR
    rng = np.random.default_rng(7)
    samples = np.zeros(int(sr * duration), dtype=np.float32)
    click = np.hanning(int(0.02 * sr)).astype(np.float32)
    for time in np.arange(0.0, duration, 0.5):
        start = int(time * sr)
        samples[start : start + click.size] += 0.8 * click
    samples += 0.002 * rng.standard_normal(samples.size).astype(np.float32)
    return samples


def test_choose_onset_snaps_to_nearby_click():
    samples = _click_track()
    # 1.48s sits between the clicks at 1.0s and 1.5s; the near one wins.
    snapped = beat_snap._choose_onset(samples, 1.48, 0.35)
    assert abs(snapped - 1.5) < 0.06


def test_choose_onset_respects_max_shift():
    samples = _click_track()
    # No onset within 5 ms of 1.05 -> keep the requested time.
    assert beat_snap._choose_onset(samples, 1.05, 0.005) == 1.05


def test_zero_crossing_snap_is_close_to_sine_phase():
    sr = beat_snap.ANALYSIS_SR
    t = np.arange(int(sr * 1.0)) / sr
    samples = np.sin(2 * np.pi * 100 * t).astype(np.float32)
    snapped = beat_snap._nearest_zero_crossing(samples, 0.505, 0.01)
    assert abs(np.sin(2 * np.pi * 100 * snapped)) < 0.05


def test_zero_crossing_keeps_target_when_crossing_is_too_far():
    sr = beat_snap.ANALYSIS_SR
    t = np.arange(int(sr * 1.0)) / sr
    samples = np.sin(2 * np.pi * 100 * t).astype(np.float32)
    assert beat_snap._nearest_zero_crossing(samples, 0.505, 1e-6) == 0.505


def test_snap_boundary_skips_file_edges(monkeypatch):
    def fail(*args, **kwargs):
        raise AssertionError("file edges should not be decoded")

    monkeypatch.setattr(beat_snap, "_decode_window", fail)
    assert beat_snap._snap_boundary("src.mp3", 0.0, 10.0, 0.35, None) == 0.0
    assert beat_snap._snap_boundary("src.mp3", 10.0, 10.0, 0.35, None) == 10.0


def test_snap_boundary_clamps_to_max_shift(monkeypatch):
    samples = np.zeros(beat_snap.ANALYSIS_SR, dtype=np.float32)
    monkeypatch.setattr(beat_snap, "_decode_window", lambda *a: (samples, 0.0))
    monkeypatch.setattr(beat_snap, "_choose_onset", lambda *a: 99.0)
    monkeypatch.setattr(beat_snap, "_nearest_zero_crossing", lambda s, t, m: t)
    assert beat_snap._snap_boundary("src.mp3", 5.0, 10.0, 0.35, None) == 5.35


def test_snap_cut_points_with_zero_shift_is_a_noop(monkeypatch):
    def fail(*args, **kwargs):
        raise AssertionError("zero max_shift should skip analysis")

    monkeypatch.setattr(beat_snap, "_snap_boundary", fail)
    assert beat_snap.snap_cut_points("src.mp3", 2.0, 4.0, 10.0, max_shift=0) == (
        2.0,
        4.0,
    )


def test_snap_cut_points_falls_back_when_analysis_raises(monkeypatch):
    def boom(*args, **kwargs):
        raise RuntimeError("ffmpeg exploded")

    monkeypatch.setattr(beat_snap, "_snap_boundary", boom)
    assert beat_snap.snap_cut_points("src.mp3", 2.0, 4.0, 10.0) == (2.0, 4.0)


def test_snap_cut_points_keeps_valid_interval(monkeypatch):
    monkeypatch.setattr(
        beat_snap, "_snap_boundary", lambda *a, **k: 6.0
    )
    start, end = beat_snap.snap_cut_points("src.mp3", 2.0, 4.0, 10.0)
    assert (start, end) == (2.0, 4.0)


def test_snap_cut_points_returns_snapped_bounds(monkeypatch):
    values = iter([2.1, 4.2])
    monkeypatch.setattr(
        beat_snap, "_snap_boundary", lambda *a, **k: next(values)
    )
    start, end = beat_snap.snap_cut_points("src.mp3", 2.0, 4.0, 10.0)
    assert (start, end) == (2.1, 4.2)
