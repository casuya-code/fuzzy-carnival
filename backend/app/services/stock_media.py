"""Stock media search/import (Pexels, Pixabay, Unsplash) + optional AI image generation.

Provider API keys stay server-side. Results are normalized so the frontend
can render one shape regardless of source. Imported assets are downloaded,
validated, and stored via the existing R2/local storage layer.
"""

from __future__ import annotations

import base64
import logging
import re
import time
import uuid
from dataclasses import dataclass
from typing import Any, Optional
from urllib.parse import urlparse

import requests

from app.config import (
    OPENAI_API_KEY,
    OPENAI_IMAGE_MODEL,
    PEXELS_API_KEY,
    PIXABAY_API_KEY,
    STOCK_IMPORT_MAX_BYTES,
    STOCK_SEARCH_CACHE_SEC,
    TEMP_AUDIO_DIR,
    UNSPLASH_ACCESS_KEY,
)
from app.services.naming_utils import safe_stem
from app.services.r2_storage import _r2_configured, upload_output
from app.services.upload_validation import sniff_image_type

logger = logging.getLogger(__name__)

REQUEST_TIMEOUT = (5, 30)  # connect, read
SEARCH_TIMEOUT = (5, 15)
USER_AGENT = "YakodonyoStudio/1.0 (+stock-media)"

# Download allowlist prevents SSRF via provider-controlled URLs.
ALLOWED_DOWNLOAD_HOSTS = {
    "images.pexels.com",
    "videos.pexels.com",
    "www.pexels.com",
    "pixabay.com",
    "cdn.pixabay.com",
    "images.unsplash.com",
    "plus.unsplash.com",
    "unsplash.com",
    # OpenAI image URLs are time-limited; generation uses API response instead.
}

_IMAGE_CT_TO_EXT = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
}
_VIDEO_CT_TO_EXT = {
    "video/mp4": "mp4",
    "video/webm": "webm",
    "video/quicktime": "mov",
}
_AUDIO_CT_TO_EXT = {
    "audio/mpeg": "mp3",
    "audio/mp3": "mp3",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/ogg": "ogg",
}


@dataclass
class StockMediaItem:
    id: str
    provider: str
    kind: str  # photo | video | audio
    title: str
    thumbnail_url: str
    preview_url: str
    download_url: str
    width: Optional[int] = None
    height: Optional[int] = None
    duration_sec: Optional[float] = None
    orientation: str = "unknown"  # portrait | landscape | square | unknown
    author: str = ""
    author_url: str = ""
    source_url: str = ""
    license: str = ""
    attribution_required: bool = False
    media_type: str = "image"  # image | video | audio


class StockMediaError(ValueError):
    pass


class StockMediaConfigError(StockMediaError):
    pass


_cache: dict[str, tuple[float, Any]] = {}


def _cache_get(key: str) -> Any | None:
    if STOCK_SEARCH_CACHE_SEC <= 0:
        return None
    item = _cache.get(key)
    if not item:
        return None
    expires_at, value = item
    if expires_at < time.time():
        _cache.pop(key, None)
        return None
    return value


def _cache_set(key: str, value: Any) -> None:
    if STOCK_SEARCH_CACHE_SEC <= 0:
        return
    if len(_cache) > 500:
        for k in list(_cache.keys())[:200]:
            _cache.pop(k, None)
    _cache[key] = (time.time() + STOCK_SEARCH_CACHE_SEC, value)


def _orientation(width: Optional[int], height: Optional[int]) -> str:
    try:
        w = int(width) if width else 0
        h = int(height) if height else 0
    except Exception:
        return "unknown"
    if not w or not h:
        return "unknown"
    if w == h:
        return "square"
    return "portrait" if h > w else "landscape"


def _norm_kind(kind: str) -> str:
    k = (kind or "photo").strip().lower()
    if k in {"image", "images", "photo", "photos"}:
        return "photo"
    if k in {"video", "videos"}:
        return "video"
    if k in {"audio", "music", "sfx", "sound"}:
        return "audio"
    raise StockMediaError("kind must be photo, video, or audio")


def _norm_orientation(value: Optional[str]) -> Optional[str]:
    if not value:
        return None
    v = str(value).strip().lower()
    mapping = {
        "portrait": "portrait",
        "vertical": "portrait",
        "9:16": "portrait",
        "4:5": "portrait",
        "landscape": "landscape",
        "horizontal": "landscape",
        "16:9": "landscape",
        "square": "square",
        "1:1": "square",
    }
    return mapping.get(v)


def _safe_page(page: int, per_page: int) -> tuple[int, int]:
    # Pixabay requires per_page >= 3.
    return max(1, min(int(page or 1), 200)), max(3, min(int(per_page or 20), 40))


def _headers(extra: Optional[dict[str, str]] = None) -> dict[str, str]:
    h = {"User-Agent": USER_AGENT, "Accept": "application/json"}
    if extra:
        h.update(extra)
    return h


def _ensure_allowed_download_url(url: str) -> str:
    parsed = urlparse((url or "").strip())
    if parsed.scheme.lower() != "https":
        raise StockMediaError("Download URL must use https")
    host = (parsed.hostname or "").lower()
    if host not in ALLOWED_DOWNLOAD_HOSTS:
        raise StockMediaError(f"Download host is not allowed: {host}")
    return url


def provider_status() -> dict[str, dict[str, Any]]:
    return {
        "pexels": {
            "configured": bool(PEXELS_API_KEY),
            "label": "Pexels",
            "kinds": ["photo", "video"],
            "license": "Pexels License (free to use)",
        },
        "pixabay": {
            "configured": bool(PIXABAY_API_KEY),
            "label": "Pixabay",
            "kinds": ["photo", "video", "audio"],
            "license": "Pixabay Content License",
        },
        "unsplash": {
            "configured": bool(UNSPLASH_ACCESS_KEY),
            "label": "Unsplash",
            "kinds": ["photo"],
            "license": "Unsplash License (attribution required)",
        },
        "openai": {
            "configured": bool(OPENAI_API_KEY),
            "label": "AI Generate (OpenAI)",
            "kinds": ["photo"],
            "license": "Generated image (check your provider terms)",
        },
    }


def _require_provider(kind: str, provider: Optional[str]) -> str:
    kind = _norm_kind(kind)
    requested = (provider or "").strip().lower()
    if requested:
        status = provider_status().get(requested)
        if not status:
            raise StockMediaError(f"Unknown provider: {requested}")
        if kind not in status["kinds"]:
            raise StockMediaError(f"{status['label']} does not support {kind}")
        if not status["configured"]:
            raise StockMediaConfigError(
                f"{status['label']} is not configured. Add the server API key to enable it."
            )
        return requested

    preference = {
        "photo": ["pexels", "pixabay", "unsplash"],
        "video": ["pexels", "pixabay"],
        "audio": ["pixabay"],
    }
    for name in preference.get(kind, []):
        if provider_status()[name]["configured"]:
            return name
    raise StockMediaConfigError(
        f"No stock provider is configured for {kind}. Add PEXELS_API_KEY / PIXABAY_API_KEY / UNSPLASH_ACCESS_KEY on the server."
    )


# ----------------------------- Pexels ---------------------------------

def _pexels_photo(item: dict[str, Any]) -> StockMediaItem:
    src = item.get("src") or {}
    width = item.get("width")
    height = item.get("height")
    return StockMediaItem(
        id=f"pexels:photo:{item.get('id')}",
        provider="pexels",
        kind="photo",
        title=(item.get("alt") or "Pexels photo").strip()[:140],
        thumbnail_url=src.get("medium") or src.get("small") or src.get("tiny") or "",
        preview_url=src.get("large") or src.get("large2x") or src.get("original") or "",
        download_url=src.get("large2x") or src.get("original") or src.get("large") or "",
        width=width,
        height=height,
        duration_sec=None,
        orientation=_orientation(width, height),
        author=item.get("photographer") or "Pexels contributor",
        author_url=item.get("photographer_url") or "",
        source_url=item.get("url") or "",
        license="Pexels License",
        attribution_required=False,
        media_type="image",
    )


def _pick_pexels_video_file(files: list[dict[str, Any]]) -> dict[str, Any]:
    if not files:
        return {}
    mp4 = [f for f in files if str(f.get("file_type", "")).lower() == "video/mp4"]
    candidates = mp4 or files
    def score(f: dict[str, Any]) -> tuple[int, int]:
        w = int(f.get("width") or 0)
        h = int(f.get("height") or 0)
        pixels = w * h
        # prefer <= 1920 box for web
        penalty = 0 if max(w, h) <= 1920 else -1
        return (penalty, pixels)
    return sorted(candidates, key=score, reverse=True)[0]


def _pexels_video(item: dict[str, Any]) -> StockMediaItem:
    files = item.get("video_files") or []
    chosen = _pick_pexels_video_file(files)
    pictures = item.get("video_pictures") or []
    thumb = pictures[0].get("picture") if pictures else ""
    width = chosen.get("width") or item.get("width")
    height = chosen.get("height") or item.get("height")
    return StockMediaItem(
        id=f"pexels:video:{item.get('id')}",
        provider="pexels",
        kind="video",
        title=((item.get("url") or "Pexels video").rstrip("/").split("/")[-1].replace("-", " ")[:140] or "Pexels video"),
        thumbnail_url=thumb or "",
        preview_url=chosen.get("link") or item.get("url") or "",
        download_url=chosen.get("link") or "",
        width=width,
        height=height,
        duration_sec=float(item.get("duration")) if item.get("duration") else None,
        orientation=_orientation(width, height),
        author=((item.get("user") or {}).get("name") or "Pexels contributor"),
        author_url=((item.get("user") or {}).get("url") or ""),
        source_url=item.get("url") or "",
        license="Pexels License",
        attribution_required=False,
        media_type="video",
    )


def _search_pexels(kind: str, query: str, orientation: Optional[str], page: int, per_page: int) -> dict[str, Any]:
    if not PEXELS_API_KEY:
        raise StockMediaConfigError("Pexels is not configured. Add PEXELS_API_KEY on the server.")
    kind = _norm_kind(kind)
    page, per_page = _safe_page(page, per_page)
    if kind == "audio":
        raise StockMediaError("Pexels does not support audio search")
    base = "https://api.pexels.com/videos/search" if kind == "video" else "https://api.pexels.com/v1/search"
    if not (query or "").strip():
        base = "https://api.pexels.com/videos/popular" if kind == "video" else "https://api.pexels.com/v1/curated"
        params: dict[str, Any] = {"page": page, "per_page": per_page}
    else:
        params = {"query": (query or "").strip(), "page": page, "per_page": per_page}
    if orientation:
        params["orientation"] = orientation
    resp = requests.get(base, params=params, headers=_headers({"Authorization": PEXELS_API_KEY}), timeout=SEARCH_TIMEOUT)
    if resp.status_code >= 400:
        detail = ""
        try:
            detail = resp.json().get("error") or ""
        except Exception:
            detail = resp.text[:120]
        raise StockMediaError(f"Pexels search failed ({resp.status_code}){': ' + detail if detail else ''}")
    data = resp.json()
    raw_items = data.get("videos") if kind == "video" else data.get("photos")
    items = [(_pexels_video(x) if kind == "video" else _pexels_photo(x)).__dict__ for x in (raw_items or [])]
    total = int(data.get("total_results") or len(items))
    return {"items": items, "total": total, "page": page, "per_page": per_page, "provider": "pexels", "kind": kind}


# ----------------------------- Pixabay --------------------------------

def _pixabay_photo(item: dict[str, Any]) -> StockMediaItem:
    width = item.get("imageWidth") or item.get("webformatWidth")
    height = item.get("imageHeight") or item.get("webformatHeight")
    return StockMediaItem(
        id=f"pixabay:photo:{item.get('id')}",
        provider="pixabay",
        kind="photo",
        title=(item.get("tags") or "Pixabay photo").strip()[:140],
        thumbnail_url=item.get("webformatURL") or item.get("previewURL") or "",
        preview_url=item.get("largeImageURL") or item.get("webformatURL") or "",
        download_url=item.get("largeImageURL") or item.get("fullHDURL") or item.get("webformatURL") or "",
        width=width,
        height=height,
        duration_sec=None,
        orientation=_orientation(width, height),
        author=item.get("user") or "Pixabay contributor",
        author_url=f"https://pixabay.com/users/{item.get('user')}-{item.get('user_id')}/" if item.get("user") else "",
        source_url=item.get("pageURL") or "",
        license="Pixabay Content License",
        attribution_required=False,
        media_type="image",
    )


def _pick_pixabay_video(videos: dict[str, Any]) -> dict[str, Any]:
    # keys like large, medium, small, tiny
    for key in ("large", "medium", "small", "tiny"):
        v = videos.get(key) or {}
        if v.get("url"):
            return {"quality": key, **v}
    for key, v in (videos or {}).items():
        if isinstance(v, dict) and v.get("url"):
            return {"quality": key, **v}
    return {}


def _pixabay_video(item: dict[str, Any]) -> StockMediaItem:
    videos = item.get("videos") or {}
    chosen = _pick_pixabay_video(videos)
    width = chosen.get("width")
    height = chosen.get("height")
    # Pixabay video thumbnail pattern
    picture_id = item.get("picture_id")
    thumb = f"https://i.vimeocdn.com/video/{picture_id}_640x360.jpg" if picture_id else ""
    return StockMediaItem(
        id=f"pixabay:video:{item.get('id')}",
        provider="pixabay",
        kind="video",
        title=(item.get("tags") or "Pixabay video").strip()[:140],
        thumbnail_url=thumb,
        preview_url=chosen.get("url") or "",
        download_url=chosen.get("url") or "",
        width=width,
        height=height,
        duration_sec=float(item.get("duration")) if item.get("duration") else None,
        orientation=_orientation(width, height),
        author=item.get("user") or "Pixabay contributor",
        author_url=f"https://pixabay.com/users/{item.get('user')}-{item.get('user_id')}/" if item.get("user") else "",
        source_url=item.get("pageURL") or "",
        license="Pixabay Content License",
        attribution_required=False,
        media_type="video",
    )


def _pixabay_audio(item: dict[str, Any]) -> StockMediaItem:
    # Pixabay audio API shape (when available) includes audio URL fields.
    # We normalize defensively.
    download = item.get("audio") or item.get("url") or item.get("streamURL") or ""
    thumb = item.get("thumbnail") or item.get("image") or ""
    duration = item.get("duration")
    return StockMediaItem(
        id=f"pixabay:audio:{item.get('id')}",
        provider="pixabay",
        kind="audio",
        title=(item.get("name") or item.get("title") or item.get("tags") or "Pixabay audio").strip()[:140],
        thumbnail_url=thumb,
        preview_url=download,
        download_url=download,
        width=None,
        height=None,
        duration_sec=float(duration) if duration else None,
        orientation="unknown",
        author=item.get("user") or "Pixabay contributor",
        author_url=f"https://pixabay.com/users/{item.get('user')}-{item.get('user_id')}/" if item.get("user") else "",
        source_url=item.get("pageURL") or "",
        license="Pixabay Content License",
        attribution_required=False,
        media_type="audio",
    )


def _search_pixabay(kind: str, query: str, orientation: Optional[str], page: int, per_page: int) -> dict[str, Any]:
    if not PIXABAY_API_KEY:
        raise StockMediaConfigError("Pixabay is not configured. Add PIXABAY_API_KEY on the server.")
    kind = _norm_kind(kind)
    page, per_page = _safe_page(page, per_page)
    params: dict[str, Any] = {"key": PIXABAY_API_KEY, "page": page, "per_page": per_page, "safesearch": "true"}
    if kind == "video":
        base = "https://pixabay.com/api/videos/"
        if query.strip():
            params["q"] = query.strip()
    elif kind == "audio":
        base = "https://pixabay.com/api/audio/"
        if query.strip():
            params["q"] = query.strip()
    else:
        base = "https://pixabay.com/api/"
        params["image_type"] = "photo"
        if query.strip():
            params["q"] = query.strip()
        if orientation in {"portrait", "landscape"}:
            params["orientation"] = "vertical" if orientation == "portrait" else "horizontal"

    resp = requests.get(base, params=params, headers=_headers(), timeout=SEARCH_TIMEOUT)
    if resp.status_code >= 400:
        raise StockMediaError(f"Pixabay search failed ({resp.status_code})")
    data = resp.json()
    raw_items = data.get("hits") or []
    if kind == "video":
        items = [_pixabay_video(x).__dict__ for x in raw_items]
    elif kind == "audio":
        items = [_pixabay_audio(x).__dict__ for x in raw_items]
    else:
        items = [_pixabay_photo(x).__dict__ for x in raw_items]
    # Client-side orientation filter for video/audio fallback.
    if orientation and kind in {"video", "audio"}:
        if kind == "video":
            items = [i for i in items if i.get("orientation") == orientation]
    total = int(data.get("totalHits") or len(items))
    return {"items": items, "total": total, "page": page, "per_page": per_page, "provider": "pixabay", "kind": kind}


# ----------------------------- Unsplash --------------------------------

def _unsplash_photo(item: dict[str, Any]) -> StockMediaItem:
    urls = item.get("urls") or {}
    user = item.get("user") or {}
    width = item.get("width")
    height = item.get("height")
    name = user.get("name") or "Unsplash contributor"
    username = user.get("username")
    author_url = f"https://unsplash.com/@{username}" if username else (user.get("links", {}) or {}).get("html", "")
    return StockMediaItem(
        id=f"unsplash:photo:{item.get('id')}",
        provider="unsplash",
        kind="photo",
        title=(item.get("alt_description") or item.get("description") or "Unsplash photo").strip()[:140],
        thumbnail_url=urls.get("small") or urls.get("thumb") or "",
        preview_url=urls.get("regular") or urls.get("full") or "",
        download_url=urls.get("full") or urls.get("raw") or urls.get("regular") or "",
        width=width,
        height=height,
        duration_sec=None,
        orientation=_orientation(width, height),
        author=name,
        author_url=author_url,
        source_url=(item.get("links") or {}).get("html") or "",
        license="Unsplash License",
        attribution_required=True,
        media_type="image",
    )


def _search_unsplash(query: str, orientation: Optional[str], page: int, per_page: int) -> dict[str, Any]:
    if not UNSPLASH_ACCESS_KEY:
        raise StockMediaConfigError("Unsplash is not configured. Add UNSPLASH_ACCESS_KEY on the server.")
    page, per_page = _safe_page(page, per_page)
    if (query or "").strip():
        base = "https://api.unsplash.com/search/photos"
        params: dict[str, Any] = {"query": query.strip(), "page": page, "per_page": per_page}
        if orientation in {"portrait", "landscape", "squarish"}:
            params["orientation"] = "squarish" if orientation == "square" else orientation
        elif orientation == "square":
            params["orientation"] = "squarish"
        resp = requests.get(base, params=params, headers=_headers({"Authorization": f"Client-ID {UNSPLASH_ACCESS_KEY}"}), timeout=SEARCH_TIMEOUT)
        if resp.status_code >= 400:
            raise StockMediaError(f"Unsplash search failed ({resp.status_code})")
        data = resp.json()
        raw_items = data.get("results") or []
        total = int(data.get("total") or len(raw_items))
    else:
        base = "https://api.unsplash.com/photos"
        params = {"page": page, "per_page": per_page, "order_by": "popular"}
        resp = requests.get(base, params=params, headers=_headers({"Authorization": f"Client-ID {UNSPLASH_ACCESS_KEY}"}), timeout=SEARCH_TIMEOUT)
        if resp.status_code >= 400:
            raise StockMediaError(f"Unsplash search failed ({resp.status_code})")
        raw_items = resp.json() or []
        total = len(raw_items)
    items = [_unsplash_photo(x).__dict__ for x in raw_items]
    if orientation == "square":
        items = [i for i in items if i.get("orientation") == "square"]
    return {"items": items, "total": total, "page": page, "per_page": per_page, "provider": "unsplash", "kind": "photo"}


# ----------------------------- Dispatch --------------------------------

def search_stock_media(
    *,
    query: str = "",
    kind: str = "photo",
    provider: Optional[str] = None,
    orientation: Optional[str] = None,
    page: int = 1,
    per_page: int = 20,
) -> dict[str, Any]:
    kind = _norm_kind(kind)
    orientation = _norm_orientation(orientation)
    provider_name = _require_provider(kind, provider)
    page, per_page = _safe_page(page, per_page)
    cache_key = f"{provider_name}|{kind}|{orientation}|{page}|{per_page}|{query.strip().lower()}"
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    if provider_name == "pexels":
        result = _search_pexels(kind, query, orientation, page, per_page)
    elif provider_name == "pixabay":
        result = _search_pixabay(kind, query, orientation, page, per_page)
    elif provider_name == "unsplash":
        if kind != "photo":
            raise StockMediaError("Unsplash supports photos only")
        result = _search_unsplash(query, orientation, page, per_page)
    else:
        raise StockMediaError(f"Unsupported provider: {provider_name}")

    result["orientation"] = orientation
    result["query"] = query
    _cache_set(cache_key, result)
    return result


def suggest_stock_media(
    *,
    text: str,
    kind: str = "photo",
    provider: Optional[str] = None,
    orientation: Optional[str] = None,
    limit: int = 8,
) -> dict[str, Any]:
    """Very small keyword extraction (no LLM) for auto B-roll suggestions."""
    kind = _norm_kind(kind)
    raw = (text or "").strip()
    if not raw:
        return {"query": "", "items": [], "provider": None, "kind": kind}
    # naive keyword extraction: words, remove stopwords, keep distinctive tokens
    stop = {
        "the","a","an","and","or","but","to","of","in","on","for","with","by","is","are","was","were","be","this","that","it","as","at","from",
        "your","you","we","our","us","i","me","my","they","them","their","he","she","his","her","na","ya","wa","kwa","ni","za","la","katika",
    }
    words = re.findall(r"[A-Za-z][A-Za-z0-9\-]{2,}", raw.lower())
    seen: set[str] = set()
    keywords: list[str] = []
    for w in words:
        if w in stop or w in seen:
            continue
        seen.add(w)
        keywords.append(w)
        if len(keywords) >= 5:
            break
    query = " ".join(keywords) if keywords else raw[:60]
    result = search_stock_media(query=query, kind=kind, provider=provider, orientation=orientation, page=1, per_page=max(1, min(limit, 20)))
    return {"query": query, "items": result.get("items", []), "provider": result.get("provider"), "kind": kind, "total": result.get("total", 0)}


# ----------------------------- Import ---------------------------------

def _download_to_temp(url: str, *, prefix: str, max_bytes: int) -> tuple[str, str]:
    url = _ensure_allowed_download_url(url)
    with requests.get(url, stream=True, headers=_headers(), timeout=REQUEST_TIMEOUT) as resp:
        if resp.status_code >= 400:
            raise StockMediaError(f"Failed to download asset ({resp.status_code})")
        content_type = (resp.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
        # determine extension
        ext = ""
        if content_type in _IMAGE_CT_TO_EXT:
            ext = _IMAGE_CT_TO_EXT[content_type]
        elif content_type in _VIDEO_CT_TO_EXT:
            ext = _VIDEO_CT_TO_EXT[content_type]
        elif content_type in _AUDIO_CT_TO_EXT:
            ext = _AUDIO_CT_TO_EXT[content_type]
        else:
            # try URL path
            path_ext = os.path.splitext(urlparse(url).path)[1].lower().lstrip(".")
            if path_ext in {"jpg", "jpeg", "png", "webp", "mp4", "webm", "mov", "mp3", "wav", "ogg"}:
                ext = "jpg" if path_ext == "jpeg" else path_ext
        if not ext:
            ext = "bin"
        name = f"{safe_stem(prefix)}-{uuid.uuid4().hex[:10]}.{ext}"
        dest = TEMP_AUDIO_DIR / name
        total = 0
        with open(dest, "wb") as f:
            for chunk in resp.iter_content(chunk_size=1024 * 256):
                if not chunk:
                    continue
                total += len(chunk)
                if total > max_bytes:
                    raise StockMediaError(f"Asset is too large (max {max_bytes // (1024*1024)} MB)")
                f.write(chunk)
        if total <= 0:
            try:
                dest.unlink(missing_ok=True)
            except Exception:
                pass
            raise StockMediaError("Downloaded asset was empty")
        return str(dest), content_type


def _validate_imported_file(path: str, kind: str) -> str:
    if kind == "photo":
        with open(path, "rb") as f:
            head = f.read(32)
        sniff = (sniff_image_type(head) or "").lower()
        ct = {"png": "image/png", "jpeg": "image/jpeg", "webp": "image/webp"}.get(sniff, "")
        if ct not in _IMAGE_CT_TO_EXT:
            raise StockMediaError("Imported file is not a supported image")
        return ct
    ext = os.path.splitext(path)[1].lower().lstrip(".")
    if kind == "video" and ext not in {"mp4", "webm", "mov"}:
        raise StockMediaError("Imported video is not a supported format")
    if kind == "audio" and ext not in {"mp3", "wav", "ogg", "m4a", "aac"}:
        raise StockMediaError("Imported audio is not a supported format")
    return {
        "mp4": "video/mp4", "webm": "video/webm", "mov": "video/quicktime",
        "mp3": "audio/mpeg", "wav": "audio/wav", "ogg": "audio/ogg", "m4a": "audio/mp4", "aac": "audio/aac",
    }.get(ext, "application/octet-stream")


def import_stock_media(
    *,
    provider: str,
    asset_id: str,
    kind: str,
    download_url: str,
    title: str = "",
    source_url: str = "",
    author: str = "",
    license_name: str = "",
    attribution_required: bool = False,
) -> dict[str, Any]:
    kind = _norm_kind(kind)
    provider = (provider or "").strip().lower()
    if provider not in provider_status():
        raise StockMediaError(f"Unknown provider: {provider}")
    if not download_url:
        raise StockMediaError("download_url is required")

    local_path, content_type = _download_to_temp(download_url, prefix=f"{provider}-{kind}", max_bytes=STOCK_IMPORT_MAX_BYTES)
    try:
        detected_ct = _validate_imported_file(local_path, kind)
        ext = os.path.splitext(local_path)[1].lstrip(".") or ("jpg" if kind == "photo" else "bin")
        stem = safe_stem(title or f"{provider}-{kind}")
        key = f"outputs/stock/{provider}/{kind}/{stem}-{uuid.uuid4().hex[:10]}.{ext}"
        out_url = upload_output(local_path, key)
        stored = "r2" if _r2_configured() else "local"
    finally:
        try:
            os.remove(local_path)
        except Exception:
            pass

    return {
        "key": key,
        "url": out_url,
        "stored": stored,
        "kind": kind,
        "provider": provider,
        "asset_id": asset_id,
        "title": title,
        "source_url": source_url,
        "author": author,
        "license": license_name,
        "attribution_required": bool(attribution_required),
        "content_type": detected_ct or content_type,
    }


# ----------------------------- AI image generation --------------------

def generate_ai_image(
    *,
    prompt: str,
    size: str = "1024x1536",
) -> dict[str, Any]:
    if not OPENAI_API_KEY:
        raise StockMediaConfigError("AI image generation is not configured. Add OPENAI_API_KEY on the server.")
    prompt = (prompt or "").strip()
    if len(prompt) < 3:
        raise StockMediaError("Prompt is too short")
    if len(prompt) > 4000:
        raise StockMediaError("Prompt is too long")
    # Map friendly sizes to API sizes.
    allowed = {"1024x1024", "1024x1536", "1536x1024", "auto"}
    size = size if size in allowed else "1024x1024"

    resp = requests.post(
        "https://api.openai.com/v1/images/generations",
        headers={
            "Authorization": f"Bearer {OPENAI_API_KEY}",
            "Content-Type": "application/json",
        },
        json={
            "model": OPENAI_IMAGE_MODEL,
            "prompt": prompt,
            "size": size,
            "n": 1,
        },
        timeout=(5, 60),
    )
    if resp.status_code >= 400:
        detail = ""
        try:
            detail = (resp.json().get("error") or {}).get("message") or ""
        except Exception:
            detail = resp.text[:160]
        raise StockMediaError(f"Image generation failed ({resp.status_code}){': ' + detail if detail else ''}")
    data = resp.json()
    items = data.get("data") or []
    if not items:
        raise StockMediaError("Image generation returned no image")
    item0 = items[0]
    b64 = item0.get("b64_json")
    image_url = item0.get("url")
    if b64:
        raw = base64.b64decode(b64)
    elif image_url:
        # download
        r2 = requests.get(image_url, timeout=(5, 60))
        if r2.status_code >= 400:
            raise StockMediaError("Failed to download generated image")
        raw = r2.content
    else:
        raise StockMediaError("Image generation response was missing image data")

    if len(raw) > STOCK_IMPORT_MAX_BYTES:
        raise StockMediaError("Generated image is too large")
    ext = "png"
    name = f"ai-image-{uuid.uuid4().hex[:10]}.{ext}"
    dest = TEMP_AUDIO_DIR / name
    dest.write_bytes(raw)
    try:
        with open(dest, "rb") as f:
            sniff = sniff_image_type(f.read(32))
        ct = {"png": "image/png", "jpeg": "image/jpeg", "webp": "image/webp"}.get((sniff or "").lower(), "image/png")
        key = f"outputs/stock/ai/{name}"
        out_url = upload_output(str(dest), key)
        stored = "r2" if _r2_configured() else "local"
    finally:
        try:
            dest.unlink(missing_ok=True)
        except Exception:
            pass

    return {
        "key": key,
        "url": out_url,
        "stored": stored,
        "kind": "photo",
        "provider": "openai",
        "asset_id": name,
        "title": prompt[:120],
        "source_url": "",
        "author": "AI generated",
        "license": "Generated image (check provider terms)",
        "attribution_required": False,
        "content_type": ct,
        "prompt": prompt,
        "width": None,
        "height": None,
    }

