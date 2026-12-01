"""Media Quality hub: normalization, filter ordering and router/job transport."""

from __future__ import annotations

import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

import app.routers.media_quality_common as mqc
import app.routers.video_quality as vq
import app.services.image_quality_processor as iqp
from app.main import app
from app.services.media_quality import (
    IMAGE_STEPS,
    VIDEO_STEPS,
    capped_dimensions,
    normalize_factor,
    normalize_mode,
    normalize_output_format,
    parse_steps,
    preset_settings,
)
from app.services.video_jobs import VideoJobStore
from app.services.video_quality_processor import build_quality_filtergraph

PNG = b"\x89PNG\r\n\x1a\n" + b"fake image bytes"
MP4 = b"\x00\x00\x00\x18ftypmp42" + b"fake video bytes"


@pytest.fixture()
def client():
    with TestClient(app) as c:
        yield c


@pytest.fixture()
def auth_headers(tmp_path, monkeypatch):
    import app.services.user_store as us

    monkeypatch.setattr(us, "APP_DB_PATH", str(tmp_path / "auth.db"))
    us.init_db()
    user = us.create_user("quality@example.com", "password123")
    return {"Authorization": f"Bearer {us.create_access_token(user)}"}


def _wait(client, url, headers, timeout=5.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        body = client.get(url, headers=headers).json()
        if body["status"] in ("succeeded", "failed", "cancelled"):
            return body
        time.sleep(0.02)
    raise AssertionError("job did not finish")


def test_quality_values_are_normalized():
    assert normalize_mode(" PRO ") == "pro"
    assert normalize_factor("2.1") == 2
    assert normalize_factor(5) == 4
    assert normalize_output_format("jpeg") == "jpg"
    assert parse_steps("denoise, upscale", VIDEO_STEPS) == ["denoise", "upscale"]
    assert preset_settings("video", "old-shaky")["stabilize"] is True
    with pytest.raises(ValueError):
        normalize_mode("ultra")
    with pytest.raises(ValueError):
        parse_steps("sharpen,blur", IMAGE_STEPS)


def test_output_dimensions_respect_cap():
    width, height, effective = capped_dimensions(1920, 1080, 4, max_side=4096)
    assert width <= 4096 and height <= 4096
    assert width % 2 == 0 and height % 2 == 0
    assert 1.0 < effective < 4.0


def test_video_filtergraph_keeps_requested_pipeline_order():
    graph, width, height, effective = build_quality_filtergraph(
        1920,
        1080,
        steps=VIDEO_STEPS,
        denoise_strength=0.5,
        sharpen_amount=0.7,
        upscale_factor=2,
        color_strength=0.5,
        transform_path="C:/tmp/transforms.trf",
    )
    markers = [
        graph.index("vidstabtransform"),
        graph.index("hqdn3d"),
        graph.index("unsharp"),
        graph.index("scale="),
        graph.index("eq="),
        graph.index("format=yuv420p"),
        graph.index("setsar=1"),
    ]
    assert markers == sorted(markers)
    assert "C\\:/tmp/transforms.trf" in graph
    assert width % 2 == 0 and height % 2 == 0
    assert effective > 1


def test_pro_video_uses_nlmeans():
    graph, _, _, _ = build_quality_filtergraph(
        640, 360, steps=["denoise"], denoise_strength=0.8, mode="pro"
    )
    assert "nlmeans" in graph
    assert "hqdn3d" not in graph


def test_mov_upload_accepts_ftyp_magic():
    # QuickTime and MP4 both start with an ftyp box.
    mqc.validate_video_upload_file("clip.mov", "video/quicktime", MP4)


def test_pro_image_falls_back_when_ai_disabled(tmp_path, monkeypatch):
    monkeypatch.setattr(iqp, "ENABLE_MEDIA_QUALITY_AI", False)
    source = tmp_path / "input.png"
    Image.new("RGB", (120, 90), (30, 60, 90)).save(source)

    meta = iqp.improve_image(
        str(source),
        str(tmp_path / "out"),
        mode="pro",
        steps="upscale",
        upscale_factor=2,
    )

    assert meta["ai_upscale"] is False
    assert meta["fallback_reason"]
    assert meta["output_width"] == 240 and meta["output_height"] == 180
    assert Path(meta["output_path"]).is_file()


@pytest.fixture()
def fake_quality(monkeypatch):
    captured: dict = {}
    store = VideoJobStore(max_concurrent=1)

    def render(kind, work_dir, spec, params):
        captured[kind] = {"params": dict(params), "spec": dict(spec)}
        return {
            "r2_key": "thumbs/quality.mp4",
            "url": "https://example.test/quality.mp4",
            "image_url": "https://example.test/quality.mp4",
            "video_url": "https://example.test/quality.mp4",
        }

    def probe_image(_):
        return {"width": 800, "height": 600, "megapixels": 0.48}

    def probe_video(_):
        return {
            "width": 640,
            "height": 360,
            "fps": 30,
            "duration": 5.0,
            "megapixels": 0.23,
        }

    monkeypatch.setattr(mqc, "probe_image", probe_image)
    monkeypatch.setattr(vq, "_media_tools_available", lambda: True)
    monkeypatch.setattr(vq, "probe_video", probe_video)
    monkeypatch.setattr(mqc, "get_job_store", lambda: store)
    monkeypatch.setattr(mqc, "render_media_quality", render)
    return captured, store


def test_image_process_forwards_settings_and_returns_result(
    client, auth_headers, fake_quality
):
    captured, _ = fake_quality
    response = client.post(
        "/api/v1/image-quality/process",
        files={"image": ("photo.png", PNG, "image/png")},
        data={
            "mode": "fast",
            "denoise_strength": "8",
            "sharpen_amount": "1.2",
            "upscale_factor": "4",
            "output_format": "png",
            "preset": "text",
            "topic": "My photo",
            "language": "en",
        },
        headers=auth_headers,
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["url"] == "https://example.test/quality.mp4"
    params = captured["image-quality"]["params"]
    assert params["steps"] == ["denoise", "sharpen", "upscale", "color"]
    assert params["denoise_strength"] == 8.0
    assert params["upscale_factor"] == 4
    assert params["output_format"] == "png"
    assert params["preset"] == "text"


def test_image_process_rejects_unknown_preset(client, auth_headers, fake_quality):
    response = client.post(
        "/api/v1/image-quality/process",
        files={"image": ("photo.png", PNG, "image/png")},
        data={"preset": "unknown"},
        headers=auth_headers,
    )
    assert response.status_code == 400
    assert "preset" in response.json()["detail"]


def test_image_job_runs_in_background_with_progress(client, auth_headers, fake_quality):
    captured, _ = fake_quality
    response = client.post(
        "/api/v1/image-quality/jobs",
        files={"image": ("photo.png", PNG, "image/png")},
        data={"mode": "pro", "topic": "Pro photo"},
        headers=auth_headers,
    )
    assert response.status_code == 202, response.text
    accepted = response.json()
    done = _wait(client, accepted["status_url"], auth_headers)
    assert done["status"] == "succeeded", done
    assert done["result"]["url"] == "https://example.test/quality.mp4"
    assert captured["image-quality"]["params"]["mode"] == "pro"


def test_video_process_forwards_settings_and_preserves_audio_option(
    client, auth_headers, fake_quality
):
    captured, _ = fake_quality
    response = client.post(
        "/api/v1/video-quality/process",
        files={"video": ("clip.mp4", MP4, "video/mp4")},
        data={
            "mode": "fast",
            "steps": "stabilize,denoise,sharpen,upscale,color",
            "denoise_strength": "0.7",
            "sharpen_amount": "1.1",
            "upscale_factor": "2",
            "color_strength": "0.4",
            "loudnorm": "true",
            "topic": "Clip",
        },
        headers=auth_headers,
    )
    assert response.status_code == 200, response.text
    params = captured["video-quality"]["params"]
    assert params["steps"] == list(VIDEO_STEPS)
    assert params["stabilize"] is True
    assert params["loudnorm"] is True
    assert params["denoise_strength"] == 0.7


@pytest.fixture()
def long_video(monkeypatch):
    monkeypatch.setattr(vq, "_media_tools_available", lambda: True)
    monkeypatch.setattr(
        vq,
        "probe_video",
        lambda _: {
            "width": 640,
            "height": 360,
            "fps": 30,
            "duration": 25.0,
            "megapixels": 0.23,
        },
    )


def test_long_video_is_queued_as_job(client, auth_headers, fake_quality, long_video):
    captured, _ = fake_quality
    response = client.post(
        "/api/v1/video-quality/process",
        files={"video": ("clip.mp4", MP4, "video/mp4")},
        data={"topic": "Long clip"},
        headers=auth_headers,
    )
    assert response.status_code == 202, response.text
    done = _wait(client, response.json()["status_url"], auth_headers)
    assert done["status"] == "succeeded", done
    assert captured["video-quality"]["params"]["topic"] == "Long clip"
