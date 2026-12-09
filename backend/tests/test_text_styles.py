"""Stage 0/1: shared text styles, presets and lower thirds."""

from fastapi import HTTPException
from fastapi.testclient import TestClient
from PIL import Image
import pytest

from app.main import app
from app.routers.captions import _lower_third_or_400, _text_style_or_400
from app.services.captions_processor import (
    ass_filter_arg,
    generate_word_by_word_ass,
    normalize_hook_duration,
    normalize_hook_position,
    normalize_hook_text,
)
from app.services.media_math import SAFE_ZONES
from app.services.packaging_processor import _make_banner
from app.services.text_styles import (
    DEFAULT_TEXT_STYLE,
    TEXT_STYLE_PRESETS,
    ass_color,
    normalize_lower_third,
    normalize_text_style,
    style_to_ass_style,
)

client = TestClient(app)


@pytest.fixture()
def auth_headers(tmp_path, monkeypatch):
    import app.services.user_store as us

    monkeypatch.setattr(us, "APP_DB_PATH", str(tmp_path / "auth.db"))
    us.init_db()
    user = us.create_user("tester@example.com", "password123")
    token = us.create_access_token(user)
    return {"Authorization": f"Bearer {token}"}


def test_default_style_stays_visually_compatible():
    zone = SAFE_ZONES["9:16"]
    line = style_to_ass_style(
        "ViralCap", normalize_text_style(DEFAULT_TEXT_STYLE), zone
    )
    assert line == (
        f"Style: ViralCap,DejaVu Sans,{zone['font']},&H00FFFFFF&,&H0000FFFF&,"
        f"&H00000000&,&H80000000&,-1,0,0,0,100,100,0,0,1,5,2,"
        f"{zone['align']},{zone['ml']},{zone['mr']},{zone['mv']},1"
    )


import sys

import pytest


@pytest.mark.skipif(sys.platform != "win32", reason="Windows path escaping test")
def test_ass_filter_escapes_windows_paths_for_ffmpeg():
    arg = ass_filter_arg(
        r"C:\Users\Admin\temp_audio\captions.ass",
        working_dir=r"C:\Users\Admin\temp_audio",
        fontsdir=r"C:\Users\Admin\temp_audio\brand_fonts, [v2];final",
    )

    assert arg.startswith("ass='captions.ass'")
    assert ":fontsdir='" in arg
    fontsdir = arg.split("fontsdir='", 1)[1][:-1]
    # The drive-letter colon must be escaped so FFmpeg does not treat it as
    # the start of the next filter option (H35).
    assert fontsdir.endswith(
        "C\\:/Users/Admin/temp_audio/brand_fonts\\, \\[v2\\]\\;final"
    )
    assert ":" not in fontsdir.replace("\\:", "")


def test_default_ass_dialogue_uses_legacy_colors(tmp_path):
    path = tmp_path / "default.ass"
    generate_word_by_word_ass(
        "one two",
        2.0,
        str(path),
        intro_delay_sec=0.0,
        aspect_ratio="9:16",
        caption_style=DEFAULT_TEXT_STYLE,
    )
    text = path.read_text(encoding="utf-8")
    assert "{\\c&H00FFFF&}ONE{\\c&HFFFFFF&}" in text
    assert "Style: LowerThird" not in text


@pytest.mark.parametrize(
    "preset", ["creator", "neon", "vintage", "bubble", "cute", "stencil", "boho"]
)
def test_presets_change_the_rendered_ass(preset, tmp_path):
    path = tmp_path / f"{preset}.ass"
    generate_word_by_word_ass(
        "one two",
        2.0,
        str(path),
        intro_delay_sec=0.0,
        aspect_ratio="9:16",
        caption_style=TEXT_STYLE_PRESETS[preset],
    )
    text = path.read_text(encoding="utf-8")
    style = TEXT_STYLE_PRESETS[preset]
    assert f"Style: ViralCap,{style['font_family']}," in text
    expected_font = round(SAFE_ZONES["9:16"]["font"] * style["font_scale"] / 100)
    assert f",{expected_font}," in text
    assert f"\\c{ass_color(style['highlight_color'])}" in text


def test_hook_text_is_timed_escaped_and_styled(tmp_path):
    path = tmp_path / "hook.ass"
    generate_word_by_word_ass(
        "",
        0,
        str(path),
        intro_delay_sec=0.0,
        aspect_ratio="9:16",
        caption_style=TEXT_STYLE_PRESETS["neon"],
        hook_text=" STOP {SCROLL}\nNOW ",
        hook_duration_sec=99,
        hook_position="bottom",
    )
    text = path.read_text(encoding="utf-8")
    assert "Style: Hook," in text
    assert "Dialogue: 1,0:00:00.00,0:00:15.00,Hook" in text
    assert "STOP (SCROLL)\\NNOW" in text
    # WrapStyle 2 keeps karaoke chunks unwrapped, but the hook opts back into
    # wrapping so long hooks stay inside the frame width.
    assert "WrapStyle: 2" in text
    assert "{\\q1\\c" in text
    assert "Style: ViralCap," in text


def test_hook_values_are_normalized():
    assert normalize_hook_text("  WATCH THIS  ") == "WATCH THIS"
    assert normalize_hook_duration(0) == 1.0
    assert normalize_hook_duration(99) == 15.0
    assert normalize_hook_position(" BOTTOM ") == "bottom"
    with pytest.raises(ValueError):
        normalize_hook_text("x" * 121)
    with pytest.raises(ValueError):
        normalize_hook_position("sideways")


def test_invalid_style_fields_fall_back_and_bad_json_is_rejected():
    style = normalize_text_style(
        {
            "font_family": "Bad,Font",
            "font_scale": 999,
            "outline_width": -4,
            "highlight_color": "red",
            "alignment": "sideways",
            "position": "somewhere",
            "bold": "yes",
        }
    )
    assert style["font_family"] == "DejaVu Sans"
    assert style["font_scale"] == 180
    assert style["outline_width"] == 0
    assert style["highlight_color"] == "#FFFF00"
    assert style["alignment"] == "center"
    assert style["position"] == "bottom"
    assert style["bold"] is True
    with pytest.raises(ValueError):
        normalize_text_style("{not json")


def test_bad_style_json_becomes_400_at_the_api_boundary():
    for helper in (_text_style_or_400, _lower_third_or_400):
        with pytest.raises(HTTPException) as exc:
            helper("{not json")
        assert exc.value.status_code == 400


def test_lower_third_is_sanitized_and_rendered(tmp_path):
    lower = normalize_lower_third(
        {
            "speaker": "  A {bold}\nB  ",
            "location": "Kili\\x",
            "topic": "Story" * 40,
        }
    )
    assert lower["speaker"] == "A bold B"
    assert lower["location"] == "Kilix"
    assert len(lower["topic"]) == 80

    path = tmp_path / "lower.ass"
    generate_word_by_word_ass(
        "",
        2.0,
        str(path),
        intro_delay_sec=0.0,
        aspect_ratio="9:16",
        lower_third=lower,
    )
    text = path.read_text(encoding="utf-8")
    assert "Style: LowerThird," in text
    assert "Dialogue: 0,0:00:00.00,0:00:05.00,LowerThird" in text
    assert "A bold B" in text
    assert "Kilix" in text


def test_preview_endpoint_accepts_style_and_lower_third(auth_headers):
    r = client.post(
        "/api/v1/captions/preview",
        json={
            "script_text": "one two three",
            "voice_duration": 5.0,
            "caption_style": TEXT_STYLE_PRESETS["neon"],
            "lower_third": {"speaker": "Amina", "topic": "Summit"},
        },
        headers=auth_headers,
    )
    assert r.status_code == 200
    body = r.json()
    assert body["style"]["preset"] == "neon"
    assert body["style"]["font_family"] == "DejaVu Sans"
    assert body["lower_third"]["speaker"] == "Amina"
    assert body["lower_third"]["location"] == ""


def test_preview_endpoint_accepts_reels_hook(auth_headers):
    r = client.post(
        "/api/v1/captions/preview",
        json={
            "script_text": "",
            "voice_duration": 5.0,
            "hook_text": "WATCH THIS",
            "hook_duration_sec": 4.0,
            "hook_position": "middle",
        },
        headers=auth_headers,
    )
    assert r.status_code == 200
    body = r.json()
    assert body["hook_text"] == "WATCH THIS"
    assert body["hook_duration_sec"] == 4.0
    assert body["hook_position"] == "middle"
    assert body["sample_lines"][0].startswith("HOOK 0.00 -> 4.00")


def test_shorts_banner_reuses_shared_style_and_labels(tmp_path):
    plain = tmp_path / "plain.png"
    styled = tmp_path / "styled.png"
    _make_banner(str(plain), "PART 1: HOOK", "TITLE", "yellow", None)
    _make_banner(
        str(styled),
        "PART 1: HOOK",
        "TITLE",
        "yellow",
        None,
        style=TEXT_STYLE_PRESETS["neon"],
        lower_third={"speaker": "Amina", "location": "Kilimanjaro"},
    )
    assert plain.read_bytes() != styled.read_bytes()
    with Image.open(styled) as img:
        assert img.size == (300, 1920)
