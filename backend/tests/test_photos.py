"""Photo-to-video rendering: command construction, ordering, and job transport."""

import json
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import app.routers.photos as photos
import app.routers.video_jobs as vj
import app.services.image_video_processor as ivp
from app.main import app
from app.services.video_jobs import VideoJobStore

PNG = b"\x89PNG\r\n\x1a\n" + b"fake image bytes"


def _png(name: str, content: bytes = PNG):
    return ("images", (name, content, "image/png"))


@pytest.fixture()
def client():
    with TestClient(app) as c:
        yield c


@pytest.fixture()
def auth_headers(tmp_path, monkeypatch):
    import app.services.user_store as us

    monkeypatch.setattr(us, "APP_DB_PATH", str(tmp_path / "auth.db"))
    us.init_db()
    user = us.create_user("photos@example.com", "password123")
    return {"Authorization": f"Bearer {us.create_access_token(user)}"}, tmp_path


@pytest.fixture()
def fake_render(monkeypatch):
    captured: dict = {}
    store = VideoJobStore()

    monkeypatch.setattr(photos, "_media_tools_available", lambda: True)
    monkeypatch.setattr(vj, "_media_tools_available", lambda: True)
    monkeypatch.setattr(vj, "get_video_job_store", lambda: store)

    def clip(**kwargs):
        payload = Path(kwargs["input_path"]).read_bytes()
        captured.setdefault("clips", []).append({**kwargs, "payload": payload})
        Path(kwargs["output_path"]).write_bytes(b"clip")
        return kwargs["output_path"]

    def stitch(paths, audio_path, final_path, **kwargs):
        captured["stitch"] = {"paths": list(paths), "audio_path": audio_path, **kwargs}
        Path(final_path).write_bytes(b"final")
        return final_path

    monkeypatch.setattr(photos, "image_to_video_clip", clip)
    monkeypatch.setattr(photos, "stitch_clips_with_audio", stitch)
    monkeypatch.setattr(
        photos, "upload_output", lambda path, key: f"https://example.test/{key}"
    )
    monkeypatch.setattr(photos, "get_duration", lambda _: 6.0)
    return captured, store


def _wait(client, job_id, headers, timeout=5.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        body = client.get(f"/api/v1/video/jobs/{job_id}", headers=headers).json()
        if body["status"] in ("succeeded", "failed", "cancelled"):
            return body
        time.sleep(0.02)
    raise AssertionError("job did not finish")


def test_image_clip_command_uses_motion_duration_and_silence(monkeypatch, tmp_path):
    commands = []
    monkeypatch.setattr(ivp, "run_ffmpeg", lambda cmd, **kwargs: commands.append(cmd))

    ivp.image_to_video_clip(
        str(tmp_path / "photo.png"),
        str(tmp_path / "clip.mp4"),
        duration_sec=4.0,
        aspect_ratio="9:16",
        motion="pan-right",
        preview=True,
        silent_audio=True,
    )

    cmd = commands[0]
    joined = " ".join(cmd)
    assert "-loop" in cmd and "1" in cmd
    assert "-t" in cmd and "4.000" in cmd
    assert "zoompan" in joined
    assert "1.10" in joined  # pan mode keeps a 1.10x crop for horizontal travel
    assert "on/119" in joined  # FFmpeg sees the resolved frame count
    assert "anullsrc" in joined
    assert "1:a:0" in cmd
    assert "-an" not in cmd
    assert "ultrafast" in cmd


def test_normalize_motion_and_duration():
    assert ivp.normalize_motion("ZOOM-IN") == "zoom-in"
    assert ivp.normalize_motion(None) == "zoom-in"
    with pytest.raises(ValueError):
        ivp.normalize_motion("spin")
    assert ivp.normalize_image_duration(0.1) == ivp.MIN_IMAGE_DURATION_SEC
    assert ivp.normalize_image_duration(99) == ivp.MAX_IMAGE_DURATION_SEC


def test_parse_order_rejects_bad_permutations():
    assert photos.parse_image_order(None, 3) == [0, 1, 2]
    assert photos.parse_image_order("[2,0,1]", 3) == [2, 0, 1]
    with pytest.raises(ValueError):
        photos.parse_image_order("[0,0,1]", 3)
    with pytest.raises(ValueError):
        photos.parse_image_order("[0,1]", 3)


def test_process_photos_preserves_user_order_and_durations(
    client, fake_render, auth_headers
):
    captured, _ = fake_render
    headers, _ = auth_headers
    files = [
        _png("a.png", PNG + b"aaa"),
        _png("b.png", PNG + b"bbb"),
        _png("c.png", PNG + b"ccc"),
    ]
    r = client.post(
        "/api/v1/photos/process",
        files=files,
        data={
            "image_order": "[2,0,1]",
            "durations": "[1,2,3]",
            "motion": "pan-left",
            "aspect_ratio": "1:1",
            "transition": "fade",
            "transition_sfx": "off",
            "loudnorm": "true",
        },
        headers=headers,
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["images_processed"] == 3
    assert body["motion"] == "pan-left"
    assert [clip["payload"] for clip in captured["clips"]] == [
        PNG + b"ccc",
        PNG + b"aaa",
        PNG + b"bbb",
    ]
    assert [clip["duration_sec"] for clip in captured["clips"]] == [1.0, 2.0, 3.0]
    assert all(clip["silent_audio"] is True for clip in captured["clips"])
    assert captured["stitch"]["audio_path"] is None
    assert (
        captured["stitch"]["loudnorm"] is False
    )  # generated silence must not be normalized


def test_process_photos_keeps_loudnorm_for_real_audio(
    client, fake_render, auth_headers
):
    captured, _ = fake_render
    headers, _ = auth_headers
    files = [
        _png("a.png"),
        ("audio", ("track.mp3", b"audio bytes", "audio/mpeg")),
    ]
    r = client.post(
        "/api/v1/photos/process",
        files=files,
        data={"loudnorm": "true", "transition_sfx": "off"},
        headers=headers,
    )
    assert r.status_code == 200, r.text
    assert captured["stitch"]["audio_path"]
    assert captured["stitch"]["loudnorm"] is True
    assert all(clip["silent_audio"] is False for clip in captured["clips"])


def test_process_photos_burns_reels_hook(
    client, fake_render, auth_headers, monkeypatch
):
    captured, _ = fake_render
    headers, _ = auth_headers
    hook_calls: list[dict] = []
    monkeypatch.setattr(
        photos,
        "generate_word_by_word_ass",
        lambda **kwargs: hook_calls.append(kwargs),
    )

    r = client.post(
        "/api/v1/photos/process",
        files=[_png("a.png")],
        data={
            "aspect_ratio": "9:16",
            "hook_text": "STOP SCROLLING",
            "hook_duration_sec": "4",
            "hook_position": "bottom",
            "text_style": json.dumps({"preset": "neon"}),
        },
        headers=headers,
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["hook_text"] == "STOP SCROLLING"
    assert body["hook_duration_sec"] == 4.0
    assert body["hook_position"] == "bottom"
    assert len(hook_calls) == 1
    assert hook_calls[0]["hook_text"] == "STOP SCROLLING"
    assert hook_calls[0]["hook_duration_sec"] == 4.0
    assert hook_calls[0]["hook_position"] == "bottom"
    assert captured["stitch"]["ass_path"] == hook_calls[0]["ass_output_path"]


def test_process_photos_rejects_non_image_content(client, fake_render, auth_headers):
    headers, _ = auth_headers
    r = client.post(
        "/api/v1/photos/process",
        files=[("images", ("fake.png", b"not a png", "image/png"))],
        headers=headers,
    )
    assert r.status_code == 400
    assert "image" in r.json()["detail"].lower()


def test_photos_job_accepts_large_ordered_batch(client, fake_render, auth_headers):
    captured, _ = fake_render
    headers, _ = auth_headers
    files = [_png("first.png", PNG + b"first"), _png("second.png", PNG + b"second")]
    r = client.post(
        "/api/v1/video/jobs/photos",
        files=files,
        data={
            "durations": "[1.5,2.5]",
            "motion": "zoom-out",
            "aspect_ratio": "9:16",
            "transition": "fade",
            "preview": "true",
            "hook_text": "FIRST LOOK",
            "hook_position": "middle",
        },
        headers=headers,
    )
    assert r.status_code == 202, r.text
    done = _wait(client, r.json()["job_id"], headers)
    assert done["status"] == "succeeded", done
    assert done["result"]["images_processed"] == 2
    assert done["result"]["hook_text"] == "FIRST LOOK"
    assert done["result"]["hook_position"] == "middle"
    assert [clip["payload"] for clip in captured["clips"]] == [
        PNG + b"first",
        PNG + b"second",
    ]
    assert captured["clips"][0]["preview"] is True
    assert captured["stitch"]["audio_path"] is None


def test_photos_job_keeps_uploaded_audio(client, fake_render, auth_headers):
    captured, _ = fake_render
    headers, _ = auth_headers
    files = [
        _png("first.png"),
        ("audio", ("track.mp3", b"audio bytes", "audio/mpeg")),
    ]
    r = client.post(
        "/api/v1/video/jobs/photos",
        files=files,
        data={"loudnorm": "true", "transition_sfx": "off"},
        headers=headers,
    )
    assert r.status_code == 202, r.text
    done = _wait(client, r.json()["job_id"], headers)
    assert done["status"] == "succeeded", done
    assert captured["stitch"]["audio_path"]
    assert captured["stitch"]["audio_path"].endswith(".mp3")
    assert captured["stitch"]["loudnorm"] is True
    assert all(clip["silent_audio"] is False for clip in captured["clips"])
