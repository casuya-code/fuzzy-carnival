from __future__ import annotations

import hashlib
import json
import math
import uuid
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile

from app.auth import get_current_user
from app.config import TEMP_AUDIO_DIR
from app.rate_limit import rate_limit
from app.services.music_studio_store import (
    add_provenance,
    asset_key_in_use,
    create_asset,
    create_project,
    delete_asset,
    delete_project,
    get_asset,
    get_project,
    init_music_studio_db,
    list_assets,
    list_projects,
    list_provenance,
    save_project,
)
from app.services.r2_storage import delete_object, public_url, upload_output

router = APIRouter(
    prefix="/api/v1/music-studio",
    tags=["music-studio"],
    dependencies=[Depends(rate_limit)],
)

ALLOWED_AUDIO_EXTS = {".wav", ".mp3", ".ogg", ".m4a", ".flac", ".webm"}
ALLOWED_MIME_PREFIXES = ("audio/", "video/webm")
MAX_ASSET_BYTES = 50 * 1024 * 1024


def _safe_name(name: str) -> str:
    base = "".join(ch if ch.isalnum() or ch in "._-" else "_" for ch in (name or "asset"))
    base = base.strip("._") or "asset"
    # Truncate the stem, not the tail: cutting blindly at 120 chars can remove
    # the extension and make a legitimate long filename fail extension checks.
    stem, dot, ext = base.rpartition(".")
    if dot and ext and len(ext) <= 10:
        return f"{stem[: 120 - len(ext) - 1]}.{ext}"
    return base[:120]


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def _asset_public(asset: dict[str, Any]) -> dict[str, Any]:
    out = dict(asset)
    try:
        out["url"] = public_url(asset["r2_key"])
    except Exception:
        out["url"] = None
    return out


@router.get("/assets")
def api_list_assets(limit: int = 100, offset: int = 0, user: dict[str, Any] = Depends(get_current_user)):
    return {"items": [_asset_public(a) for a in list_assets(int(user["id"]), limit=limit, offset=offset)]}


@router.post("/assets/upload")
async def api_upload_asset(
    file: UploadFile = File(...),
    kind: str = Form("sample"),
    project_id: str | None = Form(None),
    duration_sec: float = Form(0),
    sample_rate: int = Form(0),
    channels: int = Form(0),
    user: dict[str, Any] = Depends(get_current_user),
):
    init_music_studio_db()
    filename = _safe_name(file.filename or "asset")
    ext = Path(filename).suffix.lower()
    if ext not in ALLOWED_AUDIO_EXTS:
        raise HTTPException(status_code=400, detail="Unsupported audio file type")
    content_type = (file.content_type or "").split(";")[0].strip().lower()
    if content_type and not any(content_type.startswith(p) for p in ALLOWED_MIME_PREFIXES):
        # allow octet-stream but require audio extension
        if content_type != "application/octet-stream":
            raise HTTPException(status_code=400, detail="Unsupported content type")

    kind = (kind or "sample").strip().lower()
    if kind not in {"sample", "ir", "recording", "export", "instrument"}:
        kind = "sample"

    uid = int(user["id"])
    # A caller-supplied project_id must be one of *their* projects; otherwise an
    # upload could stamp provenance rows onto an arbitrary/foreign project id.
    if project_id and not get_project(uid, project_id):
        project_id = None
    work_dir = TEMP_AUDIO_DIR / "music_studio_uploads" / uuid.uuid4().hex
    work_dir.mkdir(parents=True, exist_ok=True)
    tmp_path = work_dir / filename
    size = 0
    try:
        with tmp_path.open("wb") as f:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                size += len(chunk)
                if size > MAX_ASSET_BYTES:
                    raise HTTPException(status_code=413, detail="Asset too large (max 50 MB)")
                f.write(chunk)
        if size <= 0:
            raise HTTPException(status_code=400, detail="Empty file")

        sha256 = _sha256_file(tmp_path)
        # Store under the mounted `audio/` subtree so local-disk fallback URLs
        # resolve (`/static/audio/...`); a bare `music-studio/` prefix is not
        # mounted and would 404 in local development.
        key = f"audio/music-studio/{uid}/assets/{sha256}{ext}"
        # upload_output copies to local/R2 and returns URL
        upload_output(str(tmp_path), key)
        try:
            safe_duration = float(duration_sec or 0)
        except (TypeError, ValueError):
            safe_duration = 0.0
        if not math.isfinite(safe_duration) or safe_duration < 0:
            safe_duration = 0.0
        asset = create_asset(
            user_id=uid,
            kind=kind,
            sha256=sha256,
            r2_key=key,
            filename=filename,
            mime=content_type or "application/octet-stream",
            bytes_len=size,
            duration_sec=safe_duration,
            sample_rate=max(0, int(sample_rate or 0)),
            channels=max(0, int(channels or 0)),
        )
        add_provenance(
            user_id=uid,
            project_id=project_id,
            event_type="upload",
            asset_id=asset["id"],
            asset_sha256=sha256,
            details={"filename": filename, "kind": kind, "bytes": size},
        )
        return _asset_public(asset)
    finally:
        try:
            if tmp_path.exists():
                tmp_path.unlink()
            work_dir.rmdir()
        except Exception:
            pass


@router.delete("/assets/{asset_id}")
def api_delete_asset(asset_id: str, user: dict[str, Any] = Depends(get_current_user)):
    uid = int(user["id"])
    deleted = delete_asset(uid, asset_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Asset not found")
    # Content-addressed keys can be shared by duplicate uploads. Only remove the
    # stored object when no other asset row still references it.
    if not asset_key_in_use(uid, deleted["r2_key"]):
        try:
            delete_object(deleted["r2_key"])
        except Exception:
            pass
    return {"ok": True}


@router.get("/projects")
def api_list_projects(limit: int = 100, offset: int = 0, user: dict[str, Any] = Depends(get_current_user)):
    items = list_projects(int(user["id"]), limit=limit, offset=offset)
    # do not ship full state in list
    return {"items": [{k: v for k, v in p.items() if k != "state"} for p in items]}


@router.post("/projects")
def api_create_project(payload: dict[str, Any], user: dict[str, Any] = Depends(get_current_user)):
    title = str(payload.get("title") or "Untitled Project")
    try:
        bpm = float(payload.get("bpm") or 120)
    except Exception:
        bpm = 120.0
    if not math.isfinite(bpm):
        bpm = 120.0
    bpm = max(40.0, min(240.0, bpm))
    ts = str(payload.get("time_signature") or "4/4")
    if ts not in {"3/4", "4/4", "5/4", "6/8"}:
        ts = "4/4"
    project = create_project(int(user["id"]), title=title, bpm=bpm, time_signature=ts)
    add_provenance(user_id=int(user["id"]), project_id=project["id"], event_type="project_create", details={"title": project["title"]})
    return project


@router.get("/projects/{project_id}")
def api_get_project(project_id: str, user: dict[str, Any] = Depends(get_current_user)):
    project = get_project(int(user["id"]), project_id)
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    return project


@router.put("/projects/{project_id}")
def api_save_project(project_id: str, payload: dict[str, Any], user: dict[str, Any] = Depends(get_current_user)):
    try:
        project = save_project(
            int(user["id"]),
            project_id,
            title=payload.get("title"),
            bpm=payload.get("bpm"),
            time_signature=payload.get("time_signature"),
            state=payload.get("state") if isinstance(payload.get("state"), dict) else None,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    add_provenance(user_id=int(user["id"]), project_id=project_id, event_type="project_save", details={"title": project["title"]})
    return project


@router.delete("/projects/{project_id}")
def api_delete_project(project_id: str, user: dict[str, Any] = Depends(get_current_user)):
    ok = delete_project(int(user["id"]), project_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Project not found")
    return {"ok": True}


@router.get("/projects/{project_id}/provenance")
def api_get_provenance(project_id: str, user: dict[str, Any] = Depends(get_current_user)):
    project = get_project(int(user["id"]), project_id)
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    events = list_provenance(int(user["id"]), project_id)
    return {"project_id": project_id, "events": events}


@router.post("/projects/{project_id}/provenance")
def api_add_provenance(project_id: str, payload: dict[str, Any], user: dict[str, Any] = Depends(get_current_user)):
    uid = int(user["id"])
    project = get_project(uid, project_id)
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    event_type = str(payload.get("event_type") or "event")[:64]
    asset_id = payload.get("asset_id")
    asset_sha256 = str(payload.get("asset_sha256") or "").lower()
    if asset_id:
        asset = get_asset(uid, str(asset_id))
        if not asset:
            raise HTTPException(status_code=400, detail="Unknown asset_id")
        asset_id = asset["id"]
        # trust server-known hash for owned asset
        asset_sha256 = asset["sha256"]
    details = payload.get("details") if isinstance(payload.get("details"), dict) else {}
    # keep details small
    try:
        raw = json.dumps(details, ensure_ascii=False)
        if len(raw.encode("utf-8")) > 16_000:
            details = {"truncated": True}
    except Exception:
        details = {}
    event = add_provenance(
        user_id=uid,
        project_id=project_id,
        event_type=event_type,
        asset_id=asset_id,
        asset_sha256=asset_sha256,
        details=details,
    )
    return event


@router.get("/projects/{project_id}/certificate")
def api_certificate(project_id: str, user: dict[str, Any] = Depends(get_current_user)):
    uid = int(user["id"])
    project = get_project(uid, project_id)
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    events = list_provenance(uid, project_id)
    # collect referenced assets owned by user
    asset_ids = sorted({e["asset_id"] for e in events if e.get("asset_id")})
    assets = []
    for aid in asset_ids:
        a = get_asset(uid, aid)
        if a:
            assets.append({"id": a["id"], "sha256": a["sha256"], "filename": a["filename"], "kind": a["kind"], "bytes": a["bytes"], "created_at": a["created_at"], "r2_key": a["r2_key"]})
    certificate = {
        "version": 1,
        "type": "yakodonyo-music-studio-provenance",
        "project": {k: project[k] for k in ["id", "title", "bpm", "time_signature", "created_at", "updated_at"]},
        "owner": {"user_id": uid, "email": user.get("email")},
        "assets": assets,
        "events": events,
        "generated_at": __import__("time").time(),
    }
    cert_json = json.dumps(certificate, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    certificate["certificate_sha256"] = hashlib.sha256(cert_json).hexdigest()
    return certificate
