import io

import pytest

from app.services import stock_media


class _FakeResp:
    def __init__(self, payload, status_code=200, headers=None, content=b""):
        self._payload = payload
        self.status_code = status_code
        self.headers = headers or {"Content-Type": "application/json"}
        self.content = content
        self.text = str(payload)

    def json(self):
        return self._payload

    def iter_content(self, chunk_size=8192):
        yield self.content

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False


def test_provider_status_shape(monkeypatch):
    monkeypatch.setattr(stock_media, "PEXELS_API_KEY", "x")
    monkeypatch.setattr(stock_media, "PIXABAY_API_KEY", "")
    monkeypatch.setattr(stock_media, "UNSPLASH_ACCESS_KEY", "")
    monkeypatch.setattr(stock_media, "OPENAI_API_KEY", "")
    status = stock_media.provider_status()
    assert status["pexels"]["configured"] is True
    assert "photo" in status["pexels"]["kinds"]
    assert "video" in status["pexels"]["kinds"]


def test_search_pexels_photos_normalizes(monkeypatch):
    monkeypatch.setattr(stock_media, "PEXELS_API_KEY", "test-key")
    payload = {
        "total_results": 1,
        "photos": [
            {
                "id": 42,
                "alt": "Ocean wave",
                "width": 1000,
                "height": 1500,
                "url": "https://www.pexels.com/photo/42/",
                "photographer": "Jane",
                "photographer_url": "https://www.pexels.com/@jane",
                "src": {
                    "medium": "https://images.pexels.com/photos/42/medium.jpg",
                    "large2x": "https://images.pexels.com/photos/42/large2x.jpg",
                    "original": "https://images.pexels.com/photos/42/original.jpg",
                },
            }
        ],
    }

    def fake_get(url, params=None, headers=None, timeout=None):
        assert "api.pexels.com" in url
        assert headers["Authorization"] == "test-key"
        return _FakeResp(payload)

    monkeypatch.setattr(stock_media.requests, "get", fake_get)
    res = stock_media.search_stock_media(query="ocean", kind="photo", provider="pexels", orientation="portrait")
    assert res["provider"] == "pexels"
    assert res["total"] == 1
    item = res["items"][0]
    assert item["id"] == "pexels:photo:42"
    assert item["kind"] == "photo"
    assert item["orientation"] == "portrait"
    assert item["author"] == "Jane"
    assert item["download_url"].startswith("https://images.pexels.com/")


def test_import_rejects_unapproved_host(monkeypatch):
    monkeypatch.setattr(stock_media, "PEXELS_API_KEY", "test")
    with pytest.raises(stock_media.StockMediaError):
        stock_media.import_stock_media(
            provider="pexels",
            asset_id="pexels:photo:1",
            kind="photo",
            download_url="https://evil.example.com/image.jpg",
            title="bad",
        )


def test_suggest_stock_media_builds_query(monkeypatch):
    monkeypatch.setattr(stock_media, "PEXELS_API_KEY", "test-key")

    def fake_search(**kwargs):
        return {"items": [{"id": "1"}], "provider": "pexels", "kind": "photo", "total": 1}

    monkeypatch.setattr(stock_media, "search_stock_media", fake_search)
    res = stock_media.suggest_stock_media(text="How to grow tomatoes in a small garden", kind="photo", provider="pexels")
    assert res["query"]
    assert "tomatoes" in res["query"]
    assert res["items"][0]["id"] == "1"
