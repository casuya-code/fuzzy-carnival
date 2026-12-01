"""Public catalog of export-quality presets for the frontend quality guide."""

from fastapi import APIRouter

from app.services.export_presets import preset_catalog

router = APIRouter(prefix="/api/v1/quality", tags=["quality"])


@router.get("/presets")
def quality_presets():
    return preset_catalog()
