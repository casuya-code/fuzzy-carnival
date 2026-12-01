from app.services.export_presets import (
    DEFAULT_EXPORT_PRESET,
    QUALITY_MODE_PRESETS,
    audio_encode_args,
    normalize_export_preset,
    preset_catalog,
    video_encode_args,
)


def test_default_preset_matches_social_config():
    assert DEFAULT_EXPORT_PRESET.id == "default"
    assert normalize_export_preset(None) == DEFAULT_EXPORT_PRESET
    assert normalize_export_preset("social") == DEFAULT_EXPORT_PRESET


def test_quality_modes_resolve():
    assert normalize_export_preset("fast").crf == 26
    assert normalize_export_preset("high").crf == 20
    assert normalize_export_preset("max").crf == 18
    assert normalize_export_preset("max").audio_bitrate == "320k"


def test_platform_presets_resolve():
    assert normalize_export_preset("facebook-reels").maxrate == "16M"
    assert normalize_export_preset("instagram-reels").audio_bitrate == "192k"
    assert normalize_export_preset("youtube-4k").maxrate == "45M"


def test_unknown_preset_raises_value_error():
    try:
        normalize_export_preset("not-a-preset")
    except ValueError as exc:
        assert "Unknown export preset" in str(exc)
    else:
        raise AssertionError("expected ValueError")


def test_encode_flag_builders():
    preset = QUALITY_MODE_PRESETS["high"]
    video = video_encode_args(preset)
    assert video[video.index("-preset") + 1] == "fast"
    assert video[video.index("-crf") + 1] == "20"
    assert video[video.index("-maxrate") + 1] == "16M"
    assert "-pix_fmt" in video

    audio = audio_encode_args(preset)
    assert audio[audio.index("-b:a") + 1] == "192k"
    assert audio[audio.index("-ar") + 1] == "44100"


def test_preview_flags_override_quality():
    video = video_encode_args(QUALITY_MODE_PRESETS["max"], preview=True)
    assert video[video.index("-preset") + 1] == "ultrafast"
    assert video[video.index("-crf") + 1] == "28"


def test_catalog_is_serializable():
    catalog = preset_catalog()
    assert catalog["default"]["id"] == "default"
    assert "high" in catalog["quality_modes"]
    assert "youtube-1080" in catalog["platform_presets"]
