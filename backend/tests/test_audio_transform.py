import subprocess
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.routers import storage
from app.services import audio_processor


client = TestClient(app)


@pytest.fixture(autouse=True)
def _auth_override():
    from app.auth import require_user
    from app.rate_limit import rate_limit

    app.dependency_overrides[require_user] = lambda: {"id": 1, "email": "t@example.com"}
    app.dependency_overrides[rate_limit] = lambda: None
    yield
    app.dependency_overrides.clear()


def test_transform_audio_builds_rubberband_filter_for_pitch(monkeypatch, tmp_path):
    calls = []

    def fake_run(cmd, **kwargs):
        calls.append(cmd)
        Path(cmd[-1]).write_bytes(b"ok")
        return subprocess.CompletedProcess(cmd, 0)

    monkeypatch.setattr(audio_processor, "_ffmpeg_available", lambda: True)
    monkeypatch.setattr(audio_processor, "has_ffmpeg_filter", lambda name: name == "rubberband")
    monkeypatch.setattr(audio_processor.subprocess, "run", fake_run)

    out = tmp_path / "out.mp3"
    audio_processor.transform_audio("in.wav", str(out), speed=1.25, pitch_semitones=2, volume=0.8)

    af = calls[0][calls[0].index("-af") + 1]
    assert "rubberband=" in af
    assert "tempo=1.250000" in af
    assert "pitch=" in af
    assert "volume=0.8000" in af


def test_transform_audio_uses_atempo_without_pitch(monkeypatch, tmp_path):
    calls = []

    def fake_run(cmd, **kwargs):
        calls.append(cmd)
        Path(cmd[-1]).write_bytes(b"ok")
        return subprocess.CompletedProcess(cmd, 0)

    monkeypatch.setattr(audio_processor, "_ffmpeg_available", lambda: True)
    monkeypatch.setattr(audio_processor.subprocess, "run", fake_run)

    out = tmp_path / "out.mp3"
    audio_processor.transform_audio("in.wav", str(out), speed=1.5, pitch_semitones=0)

    af = calls[0][calls[0].index("-af") + 1]
    assert af.startswith("atempo=")
    assert "rubberband" not in af


def test_transform_endpoint_passes_pitch(tmp_path, monkeypatch):
    monkeypatch.setattr(storage, "TEMP_AUDIO_DIR", tmp_path)
    monkeypatch.setattr(storage, "_ffmpeg_available", lambda: True)
    monkeypatch.setattr(storage, "_resolve_audio_key", lambda key, dest=None: str(dest.write_bytes(b"src") or dest))
    captured = {}

    def fake_transform(src, out, **kwargs):
        captured.update(kwargs)
        Path(out).write_bytes(b"audio")
        return out

    monkeypatch.setattr(storage, "transform_audio", fake_transform)
    monkeypatch.setattr(storage, "upload_output", lambda path, key: f"https://cdn/{key}")
    monkeypatch.setattr(storage, "get_duration", lambda p: 3.5)

    res = client.post("/api/v1/audio/transform", json={
        "audio_r2_key": "audio/voice.mp3",
        "speed": 1.1,
        "pitch_semitones": -3,
        "volume": 0.9,
        "output_format": "mp3",
    })
    assert res.status_code == 200, res.text
    assert captured["speed"] == 1.1
    assert captured["pitch_semitones"] == -3
    assert captured["volume"] == 0.9
    assert res.json()["duration_seconds"] == 3.5


def test_transform_upload_endpoint_passes_pitch(tmp_path, monkeypatch):
    monkeypatch.setattr(storage, "TEMP_AUDIO_DIR", tmp_path)
    monkeypatch.setattr(storage, "_ffmpeg_available", lambda: True)
    captured = {}

    def fake_transform(src, out, **kwargs):
        captured.update(kwargs)
        Path(out).write_bytes(b"audio")
        return out

    monkeypatch.setattr(storage, "transform_audio", fake_transform)
    monkeypatch.setattr(storage, "upload_output", lambda path, key: f"https://cdn/{key}")
    monkeypatch.setattr(storage, "get_duration", lambda p: 2.0)
    monkeypatch.setattr(storage, "validate_audio_upload", lambda *a, **k: None)

    res = client.post("/api/v1/audio/transform/upload", files={"audio": ("a.mp3", b"ID3data", "audio/mpeg")}, data={
        "speed": "0.9",
        "pitch_semitones": "2",
        "volume": "1.0",
        "output_format": "mp3",
    })
    assert res.status_code == 200, res.text
    assert captured["pitch_semitones"] == 2.0
    assert captured["speed"] == 0.9


def test_transform_upload_rejects_out_of_bounds(tmp_path, monkeypatch):
    monkeypatch.setattr(storage, "TEMP_AUDIO_DIR", tmp_path)
    monkeypatch.setattr(storage, "_ffmpeg_available", lambda: True)

    res = client.post("/api/v1/audio/transform/upload", files={"audio": ("a.mp3", b"ID3data", "audio/mpeg")}, data={
        "speed": "8.0",
        "pitch_semitones": "0",
        "volume": "1.0",
        "output_format": "mp3",
    })
    assert res.status_code == 400
    assert "speed" in res.json()["detail"]


def test_transform_audio_rejects_non_finite():
    with pytest.raises(ValueError):
        audio_processor.transform_audio("in.wav", "out.mp3", speed=float("nan"))
