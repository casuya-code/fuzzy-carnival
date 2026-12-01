"""Tests for removing a time interval from video and audio."""

import subprocess
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.routers import storage, video
from app.services import media_cut
from app.services.media_cut import CutResult, CutValidationError

client = TestClient(app)


@pytest.fixture(autouse=True)
def _auth_override():
    from app.auth import require_user
    from app.rate_limit import rate_limit

    app.dependency_overrides[require_user] = lambda: {
        "id": 1,
        "email": "cut@example.com",
    }
    app.dependency_overrides[rate_limit] = lambda: None
    yield
    app.dependency_overrides.clear()


@pytest.fixture
def fake_cut(monkeypatch):
    result = CutResult(duration_seconds=7.0, removed_start_sec=1.0, removed_end_sec=3.0)
    monkeypatch.setattr(media_cut, "cut_media", lambda *a, **k: result)
    monkeypatch.setattr(storage, "cut_media", lambda *a, **k: result)
    monkeypatch.setattr(video, "cut_media", lambda *a, **k: result)
    monkeypatch.setattr(
        storage, "upload_output", lambda path, key: f"https://cdn.example/{key}"
    )
    monkeypatch.setattr(
        video, "upload_output", lambda path, key: f"https://cdn.example/{key}"
    )
    return result


def test_cut_media_commands_and_result(monkeypatch, tmp_path):
    monkeypatch.setattr(
        media_cut,
        "get_duration",
        lambda path: 10.0 if str(path).endswith("source.mp4") else 8.0,
    )
    calls: list[list[str]] = []

    def runner(cmd):
        calls.append(cmd)
        Path(cmd[-1]).write_bytes(b"part")
        return subprocess.CompletedProcess(cmd, 0)

    output = tmp_path / "cut.mp4"
    result = media_cut.cut_media(
        str(tmp_path / "source.mp4"), str(output), 2, 4, "video", runner=runner
    )

    assert result == CutResult(8.0, 2.0, 4.0)
    assert len(calls) == 3
    assert "-ss" in calls[0] and "-t" in calls[0]
    assert "-ss" in calls[1] and "-t" not in calls[1]
    assert calls[2][:4] == ["ffmpeg", "-y", "-f", "concat"]
    concat = (tmp_path / "concat.txt").read_text(encoding="utf-8")
    assert concat.count("file '") == 2
    assert "\\n" not in concat
    assert "\\" not in concat.replace("\\'", "")


def test_cut_media_validates_interval(monkeypatch, tmp_path):
    monkeypatch.setattr(media_cut, "get_duration", lambda path: 10.0)

    with pytest.raises(CutValidationError):
        media_cut.cut_media("source.mp4", "out.mp4", 5, 3, "video")
    with pytest.raises(CutValidationError):
        media_cut.cut_media("source.mp4", "out.mp4", 1, 12, "video")
    with pytest.raises(CutValidationError):
        media_cut.cut_media("source.mp4", "out.mp4", 0, 10, "video")


def test_video_cut_upload(tmp_path, monkeypatch, fake_cut):
    monkeypatch.setattr(video, "TEMP_AUDIO_DIR", tmp_path)
    monkeypatch.setattr(video, "_media_tools_available", lambda: True)

    response = client.post(
        "/api/v1/video/cut",
        files={"video": ("clip.mp4", b"ftypclip", "video/mp4")},
        data={"remove_start_sec": "1", "remove_end_sec": "3", "topic": "Cut Test"},
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["duration_seconds"] == 7.0
    assert body["removed_start_sec"] == 1.0
    assert body["removed_end_sec"] == 3.0
    assert "Video_Cut" in body["video_r2_key"]


def test_video_cut_rejects_unsupported_upload(tmp_path, monkeypatch, fake_cut):
    monkeypatch.setattr(video, "TEMP_AUDIO_DIR", tmp_path)
    monkeypatch.setattr(video, "_media_tools_available", lambda: True)

    response = client.post(
        "/api/v1/video/cut",
        files={"video": ("clip.txt", b"not a video", "text/plain")},
        data={"remove_start_sec": "1", "remove_end_sec": "3"},
    )

    assert response.status_code == 400


def test_audio_cut_saved_key(tmp_path, monkeypatch, fake_cut):
    monkeypatch.setattr(storage, "TEMP_AUDIO_DIR", tmp_path)
    monkeypatch.setattr(storage, "_ffmpeg_available", lambda: True)

    def fake_resolve(key, dest=None):
        Path(dest).write_bytes(b"audio")
        return str(dest)

    monkeypatch.setattr(storage, "_resolve_audio_key", fake_resolve)

    response = client.post(
        "/api/v1/audio/cut",
        json={
            "audio_r2_key": "audio/voice.mp3",
            "remove_start_sec": 1,
            "remove_end_sec": 3,
        },
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["audio_r2_key"].startswith("audio/")
    assert body["duration_seconds"] == 7.0


def test_audio_cut_upload(tmp_path, monkeypatch, fake_cut):
    monkeypatch.setattr(storage, "TEMP_AUDIO_DIR", tmp_path)
    monkeypatch.setattr(storage, "_ffmpeg_available", lambda: True)

    response = client.post(
        "/api/v1/audio/cut/upload",
        files={"audio": ("tone.mp3", b"ID3tone", "audio/mpeg")},
        data={"remove_start_sec": "1", "remove_end_sec": "3", "topic": "Voice"},
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["audio_r2_key"].startswith("audio/")
    assert body["audio_url"].startswith("https://cdn.example/")


def test_audio_cut_upload_rejects_mismatched_content(tmp_path, monkeypatch, fake_cut):
    monkeypatch.setattr(storage, "TEMP_AUDIO_DIR", tmp_path)
    monkeypatch.setattr(storage, "_ffmpeg_available", lambda: True)

    response = client.post(
        "/api/v1/audio/cut/upload",
        files={"audio": ("tone.mp3", b"not audio", "audio/mpeg")},
        data={"remove_start_sec": "1", "remove_end_sec": "3"},
    )

    assert response.status_code == 400
