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
    monkeypatch.setattr(media_cut, "_has_audio", lambda path: True)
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
    join = calls[2]
    assert join[:3] == ["ffmpeg", "-y", "-i"]
    graph = join[join.index("-filter_complex") + 1]
    assert "concat=n=2:v=1:a=0" in graph
    assert "concat=n=2:v=0:a=1" in graph
    assert str(output) == join[-1]


def test_cut_media_silent_video_skips_audio_concat(monkeypatch, tmp_path):
    monkeypatch.setattr(media_cut, "get_duration", lambda path: 10.0)
    monkeypatch.setattr(media_cut, "_has_audio", lambda path: False)
    calls: list[list[str]] = []

    def runner(cmd):
        calls.append(cmd)
        Path(cmd[-1]).write_bytes(b"part")
        return subprocess.CompletedProcess(cmd, 0)

    media_cut.cut_media(
        str(tmp_path / "source.mp4"), str(tmp_path / "cut.mp4"), 2, 4, "video",
        runner=runner,
    )

    graph = calls[2][calls[2].index("-filter_complex") + 1]
    assert "concat=n=2:v=1:a=0" in graph
    assert "concat=n=2:v=0:a=1" not in graph
    assert "[a]" not in calls[2]


def test_cut_audio_uses_sample_accurate_concat(monkeypatch, tmp_path):
    monkeypatch.setattr(media_cut, "get_duration", lambda path: 10.0)
    calls: list[list[str]] = []

    def runner(cmd):
        calls.append(cmd)
        Path(cmd[-1]).write_bytes(b"part")
        return subprocess.CompletedProcess(cmd, 0)

    media_cut.cut_media(
        str(tmp_path / "source.mp3"), str(tmp_path / "cut.mp3"), 3, 5, "audio",
        runner=runner,
    )

    join = calls[2]
    graph = join[join.index("-filter_complex") + 1]
    assert "concat=n=2:v=0:a=1" in graph
    assert join[join.index("-c:a") + 1] == "libmp3lame"


def test_cut_media_snaps_before_extracting(monkeypatch, tmp_path):
    monkeypatch.setattr(media_cut, "get_duration", lambda path: 10.0)
    monkeypatch.setattr(media_cut, "_has_audio", lambda path: True)
    monkeypatch.setattr(
        media_cut, "snap_cut_points", lambda *a, **k: (2.13, 4.27)
    )
    calls: list[list[str]] = []

    def runner(cmd):
        calls.append(cmd)
        Path(cmd[-1]).write_bytes(b"part")
        return subprocess.CompletedProcess(cmd, 0)

    result = media_cut.cut_media(
        str(tmp_path / "source.mp4"),
        str(tmp_path / "cut.mp4"),
        2,
        4,
        "video",
        snap_to_beat=True,
        runner=runner,
    )

    assert result.removed_start_sec == 2.13
    assert result.removed_end_sec == 4.27
    assert calls[0][calls[0].index("-t") + 1] == "2.130000"
    assert calls[1][calls[1].index("-ss") + 1] == "4.270000"


def test_cut_media_can_skip_snapping(monkeypatch, tmp_path):
    monkeypatch.setattr(media_cut, "get_duration", lambda path: 10.0)

    def fail(*args, **kwargs):
        raise AssertionError("snapping should not run when disabled")

    monkeypatch.setattr(media_cut, "snap_cut_points", fail)

    def runner(cmd):
        Path(cmd[-1]).write_bytes(b"part")
        return subprocess.CompletedProcess(cmd, 0)

    result = media_cut.cut_media(
        str(tmp_path / "source.mp4"),
        str(tmp_path / "cut.mp4"),
        2,
        4,
        "video",
        snap_to_beat=False,
        runner=runner,
    )
    assert result.removed_start_sec == 2.0
    assert result.removed_end_sec == 4.0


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


def test_video_cut_passes_snap_flag(tmp_path, monkeypatch):
    monkeypatch.setattr(video, "TEMP_AUDIO_DIR", tmp_path)
    monkeypatch.setattr(video, "_media_tools_available", lambda: True)
    monkeypatch.setattr(
        video, "upload_output", lambda path, key: f"https://cdn.example/{key}"
    )
    captured: dict = {}

    def fake_cut(*args, **kwargs):
        captured.update(kwargs)
        return CutResult(duration_seconds=7.0, removed_start_sec=1.0, removed_end_sec=3.0)

    monkeypatch.setattr(video, "cut_media", fake_cut)

    response = client.post(
        "/api/v1/video/cut",
        files={"video": ("clip.mp4", b"ftypclip", "video/mp4")},
        data={
            "remove_start_sec": "1",
            "remove_end_sec": "3",
            "snap_to_beat": "false",
        },
    )

    assert response.status_code == 200, response.text
    assert captured["snap_to_beat"] is False


def test_video_cut_snaps_by_default(tmp_path, monkeypatch, fake_cut):
    monkeypatch.setattr(video, "TEMP_AUDIO_DIR", tmp_path)
    monkeypatch.setattr(video, "_media_tools_available", lambda: True)
    captured: dict = {}

    def fake_cut(*args, **kwargs):
        captured.update(kwargs)
        return CutResult(duration_seconds=7.0, removed_start_sec=1.0, removed_end_sec=3.0)

    monkeypatch.setattr(video, "cut_media", fake_cut)

    response = client.post(
        "/api/v1/video/cut",
        files={"video": ("clip.mp4", b"ftypclip", "video/mp4")},
        data={"remove_start_sec": "1", "remove_end_sec": "3"},
    )

    assert response.status_code == 200, response.text
    assert captured["snap_to_beat"] is True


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


def test_audio_cut_snaps_by_default(tmp_path, monkeypatch, fake_cut):
    monkeypatch.setattr(storage, "TEMP_AUDIO_DIR", tmp_path)
    monkeypatch.setattr(storage, "_ffmpeg_available", lambda: True)

    def fake_resolve(key, dest=None):
        Path(dest).write_bytes(b"audio")
        return str(dest)

    monkeypatch.setattr(storage, "_resolve_audio_key", fake_resolve)
    captured: dict = {}

    def fake_cut(*args, **kwargs):
        captured.update(kwargs)
        return CutResult(duration_seconds=7.0, removed_start_sec=1.0, removed_end_sec=3.0)

    monkeypatch.setattr(storage, "cut_media", fake_cut)

    response = client.post(
        "/api/v1/audio/cut",
        json={
            "audio_r2_key": "audio/voice.mp3",
            "remove_start_sec": 1,
            "remove_end_sec": 3,
        },
    )

    assert response.status_code == 200, response.text
    assert captured["snap_to_beat"] is True


def test_audio_cut_upload_snaps_by_default(tmp_path, monkeypatch, fake_cut):
    monkeypatch.setattr(storage, "TEMP_AUDIO_DIR", tmp_path)
    monkeypatch.setattr(storage, "_ffmpeg_available", lambda: True)
    captured: dict = {}

    def fake_cut(*args, **kwargs):
        captured.update(kwargs)
        return CutResult(duration_seconds=7.0, removed_start_sec=1.0, removed_end_sec=3.0)

    monkeypatch.setattr(storage, "cut_media", fake_cut)

    response = client.post(
        "/api/v1/audio/cut/upload",
        files={"audio": ("tone.mp3", b"ID3tone", "audio/mpeg")},
        data={"remove_start_sec": "1", "remove_end_sec": "3"},
    )

    assert response.status_code == 200, response.text
    assert captured["snap_to_beat"] is True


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
