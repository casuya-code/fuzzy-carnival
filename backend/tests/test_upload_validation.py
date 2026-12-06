"""Tests for upload magic-byte validation helpers."""

from pathlib import Path

import pytest

from app.services.upload_validation import (
    sniff_audio_type,
    sniff_video_type,
    validate_audio_upload,
    validate_video_upload,
)


@pytest.mark.parametrize(
    "data,ext,expected",
    [
        # Real MP4: 4-byte size, then "ftyp" at offset 4, brand at offset 8.
        (b"\x00\x00\x00\x20ftypisom", "mp4", "mp4"),
        (b"\x00\x00\x00\x20ftypmp42", "mp4", "mp4"),
        (b"\x00\x00\x00\x20ftypqt  ", "mov", "mov"),
        (b"\x1a\x45\xdf\xa3", "webm", "webm"),
        # Synthetic data with ftyp at offset 0.
        (b"ftypisom", "mp4", "mp4"),
    ],
)
def test_sniff_video_type(data, ext, expected):
    assert sniff_video_type(data) == expected


def test_sniff_video_type_rejects_unknown():
    assert sniff_video_type(b"not a video file") is None
    assert sniff_video_type(b"") is None


@pytest.mark.parametrize(
    "data,ext,should_pass",
    [
        (b"\x00\x00\x00\x20ftypisom", "mp4", True),
        (b"\x00\x00\x00\x20ftypqt  ", "mov", True),
        (b"\x1a\x45\xdf\xa3", "webm", True),
        (b"\x00\x00\x00\x20ftypisom", "mov", False),  # ext mismatch
        (b"not a video", "mp4", False),
        (b"", "mp4", False),
    ],
)
def test_validate_video_upload(data, ext, should_pass):
    if should_pass:
        validate_video_upload(f"file.{ext}", None, data)
    else:
        with pytest.raises(ValueError):
            validate_video_upload(f"file.{ext}", None, data)


def test_scan_upload_stream_noop_without_url(monkeypatch):
    from app.services import upload_validation as uv

    monkeypatch.setattr(uv, "UPLOAD_SCAN_URL", "")
    uv.scan_upload_stream("a.mp3", "audio/mpeg", 3, "abc")  # should not raise


def test_scan_upload_stream_rejects_non_2xx(monkeypatch):
    from app.services import upload_validation as uv

    class R:
        status_code = 403

    monkeypatch.setattr(uv, "UPLOAD_SCAN_URL", "https://scanner.example/scan")
    monkeypatch.setattr(uv, "UPLOAD_SCAN_FAIL_CLOSED", True)
    monkeypatch.setattr(uv.requests, "post", lambda *a, **k: R())
    with pytest.raises(ValueError, match="rejected"):
        uv.scan_upload_stream("a.mp3", "audio/mpeg", 3, "abc")


def test_scan_upload_stream_fails_closed_on_scanner_error(monkeypatch):
    from app.services import upload_validation as uv

    def boom(*a, **k):
        raise RuntimeError("timeout")

    monkeypatch.setattr(uv, "UPLOAD_SCAN_URL", "https://scanner.example/scan")
    monkeypatch.setattr(uv, "UPLOAD_SCAN_FAIL_CLOSED", True)
    monkeypatch.setattr(uv.requests, "post", boom)
    with pytest.raises(ValueError, match="unavailable"):
        uv.scan_upload_stream("a.mp3", "audio/mpeg", 3, "abc")


def test_scan_upload_stream_allows_advisory_failure(monkeypatch):
    from app.services import upload_validation as uv

    def boom(*a, **k):
        raise RuntimeError("timeout")

    monkeypatch.setattr(uv, "UPLOAD_SCAN_URL", "https://scanner.example/scan")
    monkeypatch.setattr(uv, "UPLOAD_SCAN_FAIL_CLOSED", False)
    monkeypatch.setattr(uv.requests, "post", boom)
    uv.scan_upload_stream("a.mp3", "audio/mpeg", 3, "abc")  # advisory mode


@pytest.mark.parametrize(
    "data,expected",
    [
        (b"ID3", "mp3"),
        (b"\xff\xfb", "mp3"),
        (b"fLaC", "flac"),
        (b"OggS", "ogg"),
        (b"RIFF....WAVE", "wav"),
        (b"\x1a\x45\xdf\xa3", "webm"),
        (b"\x00\x00\x00\x20ftypisom", "mp4"),
        # 0xFFF1 is matched as MP3 because the MP3 check runs before AAC.
        (b"\xff\xf1", "mp3"),
    ],
)
def test_sniff_audio_type(data, expected):
    assert sniff_audio_type(data) == expected


def test_sniff_audio_type_rejects_unknown():
    assert sniff_audio_type(b"not audio") is None
    assert sniff_audio_type(b"") is None


@pytest.mark.parametrize(
    "data,ext,should_pass",
    [
        (b"ID3", "mp3", True),
        (b"fLaC", "flac", True),
        (b"OggS", "ogg", True),
        (b"RIFF....WAVE", "wav", True),
        (b"\x1a\x45\xdf\xa3", "webm", True),
        (b"\x00\x00\x00\x20ftypisom", "mp4", True),
        (b"\x00\x00\x00\x20ftypisom", "m4a", True),  # container overlap
        (b"not audio", "mp3", False),
        (b"", "mp3", False),
    ],
)
def test_validate_audio_upload(data, ext, should_pass):
    if should_pass:
        validate_audio_upload(f"file.{ext}", None, data)
    else:
        with pytest.raises(ValueError):
            validate_audio_upload(f"file.{ext}", None, data)


def _brand_font_root(tmp_path, monkeypatch):
    from app.services import upload_validation as uv

    monkeypatch.setattr(uv, "TEMP_AUDIO_DIR", tmp_path)
    root = tmp_path / "brand_fonts"
    root.mkdir(parents=True, exist_ok=True)
    return uv, root


def test_resolve_brand_font_rejects_foreign_path(tmp_path, monkeypatch):
    uv, _root = _brand_font_root(tmp_path, monkeypatch)
    with pytest.raises(ValueError):
        uv.resolve_brand_font_path(str(tmp_path / "elsewhere.ttf"))


def test_resolve_brand_font_returns_existing_file(tmp_path, monkeypatch):
    uv, root = _brand_font_root(tmp_path, monkeypatch)
    font = root / "abc.ttf"
    font.write_bytes(b"font")
    assert uv.resolve_brand_font_path(str(font)) == str(font.resolve())


def test_resolve_brand_font_restores_missing_file_from_storage(tmp_path, monkeypatch):
    uv, root = _brand_font_root(tmp_path, monkeypatch)
    font = root / "abc.ttf"
    calls = {}

    def fake_download(key, dest=None):
        calls["key"] = key
        Path(dest).write_bytes(b"font")
        return str(dest)

    monkeypatch.setattr(uv, "download_reference", fake_download)
    restored = uv.resolve_brand_font_path(str(font))
    assert restored == str(font.resolve())
    assert calls["key"] == "brand_fonts/abc.ttf"


def test_resolve_brand_font_falls_back_when_restore_fails(tmp_path, monkeypatch):
    uv, root = _brand_font_root(tmp_path, monkeypatch)

    def fail_download(key, dest=None):
        raise RuntimeError("missing")

    monkeypatch.setattr(uv, "download_reference", fail_download)
    assert uv.resolve_brand_font_path(str(root / "gone.ttf")) is None


def test_resolve_brand_font_accepts_logical_key(tmp_path, monkeypatch):
    uv, root = _brand_font_root(tmp_path, monkeypatch)
    calls = {}

    def fake_download(key, dest=None):
        calls["key"] = key
        Path(dest).write_bytes(b"font")
        return str(dest)

    monkeypatch.setattr(uv, "download_reference", fake_download)
    restored = uv.resolve_brand_font_path("brand_fonts/key.ttf")
    assert restored == str((root / "key.ttf").resolve())
    assert calls["key"] == "brand_fonts/key.ttf"


def test_resolve_brand_font_rejects_key_traversal(tmp_path, monkeypatch):
    uv, _root = _brand_font_root(tmp_path, monkeypatch)
    with pytest.raises(ValueError):
        uv.resolve_brand_font_path("brand_fonts/../escape.ttf")
