from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.services import music_studio_store


client = TestClient(app)


@pytest.fixture(autouse=True)
def _auth_override():
    from app.auth import get_current_user
    from app.rate_limit import rate_limit

    app.dependency_overrides[get_current_user] = lambda: {"id": 1, "email": "t@example.com"}
    app.dependency_overrides[rate_limit] = lambda: None
    yield
    app.dependency_overrides.clear()


@pytest.fixture()
def isolated_db(tmp_path, monkeypatch):
    db_path = tmp_path / "test.db"
    monkeypatch.setattr(music_studio_store, "APP_DB_PATH", db_path)
    monkeypatch.setattr(music_studio_store, "_init_done", False)
    music_studio_store.init_music_studio_db()
    return db_path


def test_music_studio_project_crud_and_provenance(isolated_db, monkeypatch):
    # avoid real storage
    monkeypatch.setattr("app.routers.music_studio.upload_output", lambda src, key: f"https://cdn/{key}")
    monkeypatch.setattr("app.routers.music_studio.public_url", lambda key: f"https://cdn/{key}")
    monkeypatch.setattr("app.routers.music_studio.delete_object", lambda key: True)

    # create project
    r = client.post("/api/v1/music-studio/projects", json={"title": "Beat 1", "bpm": 120, "time_signature": "4/4"})
    assert r.status_code == 200
    project = r.json()
    pid = project["id"]
    assert project["title"] == "Beat 1"

    # list projects
    r = client.get("/api/v1/music-studio/projects")
    assert r.status_code == 200
    assert any(p["id"] == pid for p in r.json()["items"])

    # save project
    r = client.put(f"/api/v1/music-studio/projects/{pid}", json={"title": "Beat 2", "bpm": 128, "state": {"version": 1, "tracks": [], "clips": [], "notes": [{"id":"n1"}], "assets": []}})
    assert r.status_code == 200
    assert r.json()["title"] == "Beat 2"
    assert r.json()["bpm"] == 128

    # upload asset
    files = {"file": ("sample.wav", b"RIFFfakewavdata", "audio/wav")}
    data = {"kind": "sample", "project_id": pid}
    r = client.post("/api/v1/music-studio/assets/upload", files=files, data=data)
    assert r.status_code == 200
    asset = r.json()
    assert asset["sha256"]
    assert asset["url"].startswith("https://cdn/")

    # provenance includes upload
    r = client.get(f"/api/v1/music-studio/projects/{pid}/provenance")
    assert r.status_code == 200
    events = r.json()["events"]
    assert any(e["event_type"] == "upload" for e in events)

    # certificate
    r = client.get(f"/api/v1/music-studio/projects/{pid}/certificate")
    assert r.status_code == 200
    cert = r.json()
    assert cert["certificate_sha256"]
    assert cert["project"]["id"] == pid
    assert len(cert["assets"]) >= 1

    # delete asset
    r = client.delete(f"/api/v1/music-studio/assets/{asset['id']}")
    assert r.status_code == 200

    # delete project
    r = client.delete(f"/api/v1/music-studio/projects/{pid}")
    assert r.status_code == 200
    r = client.get(f"/api/v1/music-studio/projects/{pid}")
    assert r.status_code == 404


def test_duplicate_uploads_share_object_until_last_reference(isolated_db, monkeypatch):
    deleted_keys: list[str] = []
    monkeypatch.setattr("app.routers.music_studio.upload_output", lambda src, key: f"https://cdn/{key}")
    monkeypatch.setattr("app.routers.music_studio.public_url", lambda key: f"https://cdn/{key}")
    monkeypatch.setattr(
        "app.routers.music_studio.delete_object",
        lambda key: deleted_keys.append(key) or True,
    )

    files = {"file": ("dup.wav", b"identical-bytes", "audio/wav")}
    a1 = client.post("/api/v1/music-studio/assets/upload", files=files, data={"kind": "sample"}).json()
    a2 = client.post("/api/v1/music-studio/assets/upload", files=files, data={"kind": "sample"}).json()

    # Content-addressed uploads share one stored object and resolve under the
    # mounted `audio/` subtree so local fallback URLs work.
    assert a1["r2_key"] == a2["r2_key"]
    assert a1["r2_key"].startswith("audio/music-studio/")

    # Removing one duplicate row must not delete the object the other needs.
    assert client.delete(f"/api/v1/music-studio/assets/{a1['id']}").status_code == 200
    assert deleted_keys == []

    # Removing the final reference releases the object.
    assert client.delete(f"/api/v1/music-studio/assets/{a2['id']}").status_code == 200
    assert deleted_keys == [a1["r2_key"]]


def test_upload_clamps_invalid_duration(isolated_db, monkeypatch):
    monkeypatch.setattr("app.routers.music_studio.upload_output", lambda src, key: f"https://cdn/{key}")
    monkeypatch.setattr("app.routers.music_studio.public_url", lambda key: f"https://cdn/{key}")
    monkeypatch.setattr("app.routers.music_studio.delete_object", lambda key: True)

    files = {"file": ("clip.wav", b"RIFFdata", "audio/wav")}
    r = client.post(
        "/api/v1/music-studio/assets/upload",
        files=files,
        data={"kind": "sample", "duration_sec": "-12.5", "sample_rate": "-1", "channels": "-2"},
    )
    assert r.status_code == 200
    asset = r.json()
    assert asset["duration_sec"] == 0.0
    assert asset["sample_rate"] == 0
    assert asset["channels"] == 0


def test_upload_ignores_unknown_project_id(isolated_db, monkeypatch):
    monkeypatch.setattr("app.routers.music_studio.upload_output", lambda src, key: f"https://cdn/{key}")
    files = {"file": ("clip.wav", b"RIFFdata", "audio/wav")}
    r = client.post(
        "/api/v1/music-studio/assets/upload",
        files=files,
        data={"kind": "sample", "project_id": "does-not-exist"},
    )
    assert r.status_code == 200
    # The upload still succeeds, but provenance must not be stamped onto a
    # project id the caller does not own.
    assert music_studio_store.list_provenance(1, "does-not-exist") == []


def test_upload_preserves_extension_for_long_filename(isolated_db, monkeypatch):
    monkeypatch.setattr("app.routers.music_studio.upload_output", lambda src, key: f"https://cdn/{key}")
    files = {"file": ("a" * 130 + ".wav", b"RIFFdata", "audio/wav")}
    r = client.post("/api/v1/music-studio/assets/upload", files=files, data={"kind": "sample"})
    assert r.status_code == 200
    stored = r.json()["filename"]
    assert stored.endswith(".wav")
    assert len(stored) <= 120


def test_save_project_coerces_malformed_title_and_bpm(isolated_db):
    r = client.post("/api/v1/music-studio/projects", json={"title": "Keep Me", "bpm": 120})
    assert r.status_code == 200
    pid = r.json()["id"]

    # Non-string titles and non-numeric / non-finite BPMs must not 500.
    r = client.put(
        f"/api/v1/music-studio/projects/{pid}",
        json={"title": 123, "bpm": "not-a-number", "state": {"version": 1, "tracks": [], "clips": [], "notes": [], "assets": []}},
    )
    assert r.status_code == 200
    body = r.json()
    assert body["title"] == "Keep Me"
    assert body["bpm"] == 120

    r = client.put(
        f"/api/v1/music-studio/projects/{pid}",
        json={"bpm": "nan", "state": {"version": 1, "tracks": [], "clips": [], "notes": [], "assets": []}},
    )
    assert r.status_code == 200
    assert r.json()["bpm"] == 120

    # Unhashable JSON values for time_signature must not raise a 500 either.
    r = client.put(
        f"/api/v1/music-studio/projects/{pid}",
        json={"time_signature": [], "state": {"version": 1, "tracks": [], "clips": [], "notes": [], "assets": []}},
    )
    assert r.status_code == 200
    assert r.json()["time_signature"] == "4/4"

    r = client.post("/api/v1/music-studio/projects", json={"title": "NaN", "bpm": "nan"})
    assert r.status_code == 200
    assert r.json()["bpm"] == 120
