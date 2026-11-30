"""Tests for upload magic-byte validation helpers."""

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
