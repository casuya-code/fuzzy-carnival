"""Stock media search/import endpoints (Pexels, Pixabay, Unsplash) + AI image generation."""

from __future__ import annotations

import logging
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from app.auth import require_user as require_api_key
from app.rate_limit import rate_limit
from app.services.stock_media import (
    StockMediaConfigError,
    StockMediaError,
    generate_ai_image,
    import_stock_media,
    provider_status,
    search_stock_media,
    suggest_stock_media,
)

router = APIRouter(
    prefix="/api/v1/stock",
    tags=["stock-media"],
    dependencies=[Depends(require_api_key), Depends(rate_limit)],
)
logger = logging.getLogger(__name__)


class StockImportRequest(BaseModel):
    provider: str = Field(..., min_length=1, max_length=40)
    asset_id: str = Field(..., min_length=1, max_length=200)
    kind: str = Field("photo", min_length=1, max_length=20)
    download_url: str = Field(..., min_length=8, max_length=2000)
    title: str = Field("", max_length=200)
    source_url: str = Field("", max_length=2000)
    author: str = Field("", max_length=200)
    license: str = Field("", max_length=200)
    attribution_required: bool = False


class StockGenerateRequest(BaseModel):
    prompt: str = Field(..., min_length=3, max_length=4000)
    size: str = Field("1024x1536", max_length=20)
    # optional: orientation hint from UI
    orientation: Optional[str] = Field(None, max_length=20)


def _orientation_to_size(orientation: Optional[str], size: str) -> str:
    if size and size != "auto":
        return size
    o = (orientation or "").lower().strip()
    if o in {"portrait", "vertical", "9:16", "4:5"}:
        return "1024x1536"
    if o in {"landscape", "horizontal", "16:9"}:
        return "1536x1024"
    return "1024x1024"


@router.get("/status")
async def stock_status():
    """Report which stock/AI providers are configured (no secrets)."""
    return {"providers": provider_status()}


@router.get("/search")
async def stock_search(
    query: str = Query("", max_length=200),
    kind: str = Query("photo", max_length=20),
    provider: Optional[str] = Query(None, max_length=40),
    orientation: Optional[str] = Query(None, max_length=20),
    page: int = Query(1, ge=1, le=200),
    per_page: int = Query(20, ge=1, le=40),
):
    try:
        return search_stock_media(
            query=query,
            kind=kind,
            provider=provider,
            orientation=orientation,
            page=page,
            per_page=per_page,
        )
    except StockMediaConfigError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except StockMediaError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.exception("Stock search failed")
        raise HTTPException(status_code=502, detail="Stock search failed")


@router.get("/suggest")
async def stock_suggest(
    text: str = Query("", max_length=1000),
    kind: str = Query("photo", max_length=20),
    provider: Optional[str] = Query(None, max_length=40),
    orientation: Optional[str] = Query(None, max_length=20),
    limit: int = Query(8, ge=1, le=20),
):
    """Auto B-roll suggestions from script/hook text (simple keyword extraction)."""
    try:
        return suggest_stock_media(
            text=text,
            kind=kind,
            provider=provider,
            orientation=orientation,
            limit=limit,
        )
    except StockMediaConfigError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except StockMediaError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.exception("Stock suggest failed")
        raise HTTPException(status_code=502, detail="Stock suggestion failed")


@router.post("/import")
async def stock_import(req: StockImportRequest):
    try:
        return import_stock_media(
            provider=req.provider,
            asset_id=req.asset_id,
            kind=req.kind,
            download_url=req.download_url,
            title=req.title,
            source_url=req.source_url,
            author=req.author,
            license_name=req.license,
            attribution_required=req.attribution_required,
        )
    except StockMediaConfigError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except StockMediaError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.exception("Stock import failed")
        raise HTTPException(status_code=502, detail="Stock import failed")


@router.post("/generate")
async def stock_generate(req: StockGenerateRequest):
    """Generate an image with the configured AI provider (optional)."""
    try:
        return generate_ai_image(
            prompt=req.prompt,
            size=_orientation_to_size(req.orientation, req.size),
        )
    except StockMediaConfigError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except StockMediaError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.exception("AI image generation failed")
        raise HTTPException(status_code=502, detail="Image generation failed")
