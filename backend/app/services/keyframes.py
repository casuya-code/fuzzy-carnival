"""Keyframe parsing and FFmpeg expression helpers for simple motion animation.

Supported animated properties (normalized where noted):
- scale: zoom factor (1.0 = 100%)
- x: horizontal center offset in pixels relative to frame center (0 = centered)
- y: vertical center offset in pixels relative to frame center (0 = centered)
- opacity: 0..1 (applied where supported)

Keyframes are evaluated over clip time in seconds. Between keyframes we interpolate
linearly or with easing. Outside the range we hold the nearest value.
"""
from __future__ import annotations

import json
import math
from typing import Any

EASINGS = {"linear", "ease-in", "ease-out", "ease-in-out", "step"}
PROPS = {"scale", "x", "y", "opacity", "maskX", "maskY", "maskSize", "maskFeather", "maskOpacity"}
MASK_SHAPES = {"none", "circle", "rect"}


def _num(v: Any, default: float) -> float:
    try:
        n = float(v)
    except Exception:
        return default
    if not math.isfinite(n):
        return default
    return n


def _clamp(v: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, v))


def normalize_keyframes(raw: Any, *, duration_sec: float | None = None) -> list[dict[str, Any]]:
    """Validate/normalize a keyframe list.

    Accepts a JSON string or a list of dicts. Unknown props are ignored.
    """
    if raw is None or raw == "" or raw == []:
        return []
    if isinstance(raw, str):
        raw = raw.strip()
        if not raw:
            return []
        try:
            data = json.loads(raw)
        except Exception as exc:
            raise ValueError("motion_keyframes must be valid JSON") from exc
    else:
        data = raw
    if not isinstance(data, list):
        raise ValueError("motion_keyframes must be a list")

    out: list[dict[str, Any]] = []
    for item in data[:120]:
        if not isinstance(item, dict):
            continue
        t = _num(item.get("time", item.get("t", 0)), 0.0)
        if duration_sec is not None and duration_sec > 0:
            t = _clamp(t, 0.0, duration_sec)
        else:
            t = max(0.0, t)
        k: dict[str, Any] = {"time": round(t, 4)}
        easing = str(item.get("easing", "linear") or "linear").lower()
        if easing not in EASINGS:
            easing = "linear"
        k["easing"] = easing
        for prop in PROPS:
            if prop in item and item[prop] is not None:
                val = _num(item[prop], 0.0)
                if prop == "scale":
                    val = _clamp(val, 0.2, 4.0)
                elif prop == "opacity":
                    val = _clamp(val, 0.0, 1.0)
                elif prop in {"x", "y"}:
                    val = _clamp(val, -4000.0, 4000.0)
                k[prop] = round(val, 6)
        # keep only frames that actually animate something
        if any(p in k for p in PROPS):
            out.append(k)

    out.sort(key=lambda x: x["time"])
    # Collapse duplicate timestamps (last wins) to keep expressions simple.
    dedup: list[dict[str, Any]] = []
    for k in out:
        if dedup and abs(dedup[-1]["time"] - k["time"]) < 0.0001:
            dedup[-1].update({p: v for p, v in k.items() if p != "time"})
            dedup[-1]["easing"] = k.get("easing", dedup[-1].get("easing", "linear"))
        else:
            dedup.append(k)
    return dedup


def _ease_expr(p: str, easing: str) -> str:
    # p is an expression in [0,1]
    if easing == "step":
        return "0"
    if easing == "ease-in":
        return f"({p})*({p})"
    if easing == "ease-out":
        return f"(1-(1-({p}))*(1-({p})))"
    if easing == "ease-in-out":
        return f"(({p})*({p})*(3-2*({p})))"
    return p


def _interp_expr(var_t: str, k1: dict[str, Any], k2: dict[str, Any], prop: str, default: float) -> str:
    v1 = float(k1.get(prop, default))
    v2 = float(k2.get(prop, v1))
    t1 = float(k1["time"])
    t2 = float(k2["time"])
    if t2 <= t1 + 1e-6:
        return f"{v2:.6f}"
    easing = str(k2.get("easing", "linear") or "linear")
    p = f"(({var_t}-{t1:.4f})/{(t2 - t1):.4f})"
    pe = _ease_expr(p, easing)
    return f"({v1:.6f}+({v2 - v1:.6f})*{pe})"


def property_expr(keyframes: list[dict[str, Any]], prop: str, default: float, *, var_t: str = "t") -> str:
    """Build a nested FFmpeg expression for a property over time."""
    ks = [k for k in keyframes if prop in k]
    if not ks:
        return f"{default:.6f}"
    if len(ks) == 1:
        return f"{float(ks[0][prop]):.6f}"

    # before first
    expr = f"{float(ks[-1][prop]):.6f}"  # after last
    # build from end backwards
    for i in range(len(ks) - 2, -1, -1):
        a = ks[i]
        b = ks[i + 1]
        mid = _interp_expr(var_t, a, b, prop, default)
        cond = f"lt({var_t},{b['time']:.4f})"
        expr = f"if({cond},{mid},{expr})"
    # before first hold
    first = float(ks[0][prop])
    expr = f"if(lt({var_t},{ks[0]['time']:.4f}),{first:.6f},{expr})"
    return expr


def has_motion(keyframes: list[dict[str, Any]]) -> bool:
    return any(any(p in k for p in ("scale", "x", "y")) for k in keyframes)


def has_opacity(keyframes: list[dict[str, Any]]) -> bool:
    return any("opacity" in k for k in keyframes)


def motion_defaults() -> dict[str, float]:
    return {"scale": 1.0, "x": 0.0, "y": 0.0, "opacity": 1.0}


def zoompan_expr_from_keyframes(
    keyframes: list[dict[str, Any]], *, fps: int, default_scale: float = 1.0
) -> tuple[str, str, str] | None:
    """Return (z, x, y) expressions for ffmpeg zoompan using frame number `on`.

    x/y are offsets from center in pixels (positive x moves view right by moving crop left).
    """
    if not has_motion(keyframes):
        return None
    # convert time-based keyframes to frame variable expressions via t=on/fps
    var_t = f"(on/{max(1, fps)})"
    z = property_expr(keyframes, "scale", default_scale, var_t=var_t)
    # x/y keyframes are offsets in output pixels from center; convert to zoompan x/y.
    dx = property_expr(keyframes, "x", 0.0, var_t=var_t)
    dy = property_expr(keyframes, "y", 0.0, var_t=var_t)
    x = f"(iw/2-(iw/zoom/2)-({dx}))"
    y = f"(ih/2-(ih/zoom/2)-({dy}))"
    return z, x, y


def opacity_expr_from_keyframes(keyframes: list[dict[str, Any]], *, fps: int, var_t: str | None = None) -> str | None:
    if not has_opacity(keyframes):
        return None
    # Default to T (seconds) which works in geq/overlay expressions; zoompan uses on/fps.
    if var_t is None:
        var_t = "T"
    return property_expr(keyframes, "opacity", 1.0, var_t=var_t)
