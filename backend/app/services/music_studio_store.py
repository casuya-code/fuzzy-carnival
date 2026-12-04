from __future__ import annotations

import json
import math
import sqlite3
import time
import uuid
from pathlib import Path
from typing import Any

from app.config import APP_DB_PATH

_init_done = False


def _db_path() -> Path:
    p = Path(APP_DB_PATH)
    p.parent.mkdir(parents=True, exist_ok=True)
    return p


def _connect() -> sqlite3.Connection:
    conn = sqlite3.connect(_db_path(), timeout=30)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout=30000")
    conn.execute("PRAGMA journal_mode=WAL")
    return conn


def init_music_studio_db() -> None:
    global _init_done
    with _connect() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS music_assets (
                id TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL,
                kind TEXT NOT NULL,
                sha256 TEXT NOT NULL,
                r2_key TEXT NOT NULL,
                filename TEXT NOT NULL,
                mime TEXT NOT NULL,
                bytes INTEGER NOT NULL DEFAULT 0,
                duration_sec REAL NOT NULL DEFAULT 0,
                sample_rate INTEGER NOT NULL DEFAULT 0,
                channels INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL
            )
            """
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_music_assets_user ON music_assets(user_id, created_at DESC)"
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_music_assets_hash ON music_assets(user_id, sha256)"
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS music_projects (
                id TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL,
                title TEXT NOT NULL,
                bpm REAL NOT NULL DEFAULT 120,
                time_signature TEXT NOT NULL DEFAULT '4/4',
                state_json TEXT NOT NULL DEFAULT '{}',
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            )
            """
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_music_projects_user ON music_projects(user_id, updated_at DESC)"
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS music_provenance (
                id TEXT PRIMARY KEY,
                project_id TEXT,
                user_id INTEGER NOT NULL,
                event_type TEXT NOT NULL,
                asset_id TEXT,
                asset_sha256 TEXT NOT NULL DEFAULT '',
                details_json TEXT NOT NULL DEFAULT '{}',
                created_at INTEGER NOT NULL
            )
            """
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_music_prov_project ON music_provenance(project_id, created_at DESC)"
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_music_prov_user ON music_provenance(user_id, created_at DESC)"
        )
        conn.commit()
    _init_done = True


def _ensure_db() -> None:
    if not _init_done:
        init_music_studio_db()


def _json_dumps(value: Any) -> str:
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False)


def _json_loads(value: str | None, default: Any) -> Any:
    if not value:
        return default
    try:
        return json.loads(value)
    except Exception:
        return default


def _safe_title(value: Any, fallback: str) -> str:
    text = value if isinstance(value, str) else fallback
    return (text or "").strip()[:120] or "Untitled Project"


def _safe_bpm(value: Any, fallback: float = 120.0) -> float:
    try:
        bpm = float(value)
    except (TypeError, ValueError):
        bpm = float(fallback)
    if not math.isfinite(bpm):
        bpm = 120.0
    return max(40.0, min(240.0, bpm))


def _asset_row(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "user_id": int(row["user_id"]),
        "kind": row["kind"],
        "sha256": row["sha256"],
        "r2_key": row["r2_key"],
        "filename": row["filename"],
        "mime": row["mime"],
        "bytes": int(row["bytes"] or 0),
        "duration_sec": float(row["duration_sec"] or 0),
        "sample_rate": int(row["sample_rate"] or 0),
        "channels": int(row["channels"] or 0),
        "created_at": int(row["created_at"]),
    }


def _project_row(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "user_id": int(row["user_id"]),
        "title": row["title"],
        "bpm": float(row["bpm"] or 120),
        "time_signature": row["time_signature"] or "4/4",
        "state": _json_loads(row["state_json"], {}),
        "created_at": int(row["created_at"]),
        "updated_at": int(row["updated_at"]),
    }


def _prov_row(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "project_id": row["project_id"],
        "user_id": int(row["user_id"]),
        "event_type": row["event_type"],
        "asset_id": row["asset_id"],
        "asset_sha256": row["asset_sha256"] or "",
        "details": _json_loads(row["details_json"], {}),
        "created_at": int(row["created_at"]),
    }


def create_asset(*, user_id: int, kind: str, sha256: str, r2_key: str, filename: str, mime: str, bytes_len: int, duration_sec: float = 0, sample_rate: int = 0, channels: int = 0) -> dict[str, Any]:
    _ensure_db()
    now = int(time.time())
    asset_id = uuid.uuid4().hex
    with _connect() as conn:
        conn.execute(
            """INSERT INTO music_assets (id,user_id,kind,sha256,r2_key,filename,mime,bytes,duration_sec,sample_rate,channels,created_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
            (asset_id, int(user_id), kind, sha256.lower(), r2_key, filename, mime, int(bytes_len), float(duration_sec), int(sample_rate), int(channels), now),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM music_assets WHERE id=?", (asset_id,)).fetchone()
    return _asset_row(row)


def list_assets(user_id: int, limit: int = 100, offset: int = 0) -> list[dict[str, Any]]:
    _ensure_db()
    with _connect() as conn:
        rows = conn.execute(
            "SELECT * FROM music_assets WHERE user_id=? ORDER BY created_at DESC LIMIT ? OFFSET ?",
            (int(user_id), max(1, min(500, int(limit))), max(0, int(offset))),
        ).fetchall()
    return [_asset_row(r) for r in rows]


def get_asset(user_id: int, asset_id: str) -> dict[str, Any] | None:
    _ensure_db()
    with _connect() as conn:
        row = conn.execute(
            "SELECT * FROM music_assets WHERE id=? AND user_id=?",
            (asset_id, int(user_id)),
        ).fetchone()
    return _asset_row(row) if row else None


def delete_asset(user_id: int, asset_id: str) -> dict[str, Any] | None:
    _ensure_db()
    existing = get_asset(user_id, asset_id)
    if not existing:
        return None
    with _connect() as conn:
        conn.execute(
            "DELETE FROM music_assets WHERE id=? AND user_id=?",
            (asset_id, int(user_id)),
        )
        conn.commit()
    return existing


def asset_key_in_use(user_id: int, r2_key: str) -> bool:
    """True when another asset row for this user still points at ``r2_key``.

    Uploads are content-addressed, so re-uploading identical bytes creates a
    second row sharing one stored object. Deleting one row must not remove the
    file still needed by the other.
    """
    _ensure_db()
    with _connect() as conn:
        row = conn.execute(
            "SELECT 1 FROM music_assets WHERE user_id=? AND r2_key=? LIMIT 1",
            (int(user_id), r2_key),
        ).fetchone()
    return row is not None


def create_project(user_id: int, title: str, bpm: float = 120, time_signature: str = "4/4") -> dict[str, Any]:
    _ensure_db()
    now = int(time.time())
    pid = uuid.uuid4().hex
    state = {"version": 1, "tracks": [], "clips": [], "notes": [], "assets": []}
    safe_title = _safe_title(title, "Untitled Project")
    safe_bpm = _safe_bpm(bpm)
    with _connect() as conn:
        conn.execute(
            """INSERT INTO music_projects (id,user_id,title,bpm,time_signature,state_json,created_at,updated_at)
               VALUES (?,?,?,?,?,?,?,?)""",
            (pid, int(user_id), safe_title, safe_bpm, time_signature, _json_dumps(state), now, now),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM music_projects WHERE id=?", (pid,)).fetchone()
    return _project_row(row)


def list_projects(user_id: int, limit: int = 100, offset: int = 0) -> list[dict[str, Any]]:
    _ensure_db()
    with _connect() as conn:
        rows = conn.execute(
            "SELECT * FROM music_projects WHERE user_id=? ORDER BY updated_at DESC LIMIT ? OFFSET ?",
            (int(user_id), max(1, min(500, int(limit))), max(0, int(offset))),
        ).fetchall()
    return [_project_row(r) for r in rows]


def get_project(user_id: int, project_id: str) -> dict[str, Any] | None:
    _ensure_db()
    with _connect() as conn:
        row = conn.execute(
            "SELECT * FROM music_projects WHERE id=? AND user_id=?",
            (project_id, int(user_id)),
        ).fetchone()
    return _project_row(row) if row else None


MAX_PROJECT_STATE_BYTES = 2 * 1024 * 1024


def save_project(user_id: int, project_id: str, *, title: str | None = None, bpm: float | None = None, time_signature: str | None = None, state: dict[str, Any] | None = None) -> dict[str, Any] | None:
    _ensure_db()
    existing = get_project(user_id, project_id)
    if not existing:
        return None
    now = int(time.time())
    next_title = _safe_title(title if title is not None else existing["title"], existing["title"])
    next_bpm = _safe_bpm(bpm if bpm is not None else existing["bpm"], existing["bpm"])
    raw_ts = time_signature if time_signature is not None else existing["time_signature"]
    # JSON payloads can send numbers/arrays here; coerce before the set check so
    # an unhashable value cannot raise a 500.
    next_ts = raw_ts if isinstance(raw_ts, str) else "4/4"
    next_ts = next_ts or "4/4"
    if next_ts not in {"3/4", "4/4", "5/4", "6/8"}:
        next_ts = "4/4"
    next_state = state if state is not None else existing["state"]
    state_json = _json_dumps(next_state)
    if len(state_json.encode("utf-8")) > MAX_PROJECT_STATE_BYTES:
        raise ValueError("Project state is too large")
    with _connect() as conn:
        conn.execute(
            """UPDATE music_projects SET title=?, bpm=?, time_signature=?, state_json=?, updated_at=? WHERE id=? AND user_id=?""",
            (next_title, next_bpm, next_ts, state_json, now, project_id, int(user_id)),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM music_projects WHERE id=? AND user_id=?", (project_id, int(user_id))).fetchone()
    return _project_row(row) if row else None


def delete_project(user_id: int, project_id: str) -> bool:
    _ensure_db()
    with _connect() as conn:
        cur = conn.execute(
            "DELETE FROM music_projects WHERE id=? AND user_id=?",
            (project_id, int(user_id)),
        )
        conn.execute(
            "DELETE FROM music_provenance WHERE project_id=? AND user_id=?",
            (project_id, int(user_id)),
        )
        conn.commit()
    return cur.rowcount > 0


def add_provenance(*, user_id: int, event_type: str, project_id: str | None = None, asset_id: str | None = None, asset_sha256: str = "", details: dict[str, Any] | None = None) -> dict[str, Any]:
    _ensure_db()
    now = int(time.time())
    pid = uuid.uuid4().hex
    with _connect() as conn:
        conn.execute(
            """INSERT INTO music_provenance (id,project_id,user_id,event_type,asset_id,asset_sha256,details_json,created_at)
               VALUES (?,?,?,?,?,?,?,?)""",
            (pid, project_id, int(user_id), event_type, asset_id, (asset_sha256 or "").lower(), _json_dumps(details or {}), now),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM music_provenance WHERE id=?", (pid,)).fetchone()
    return _prov_row(row)


def list_provenance(user_id: int, project_id: str, limit: int = 500) -> list[dict[str, Any]]:
    _ensure_db()
    with _connect() as conn:
        rows = conn.execute(
            "SELECT * FROM music_provenance WHERE user_id=? AND project_id=? ORDER BY created_at ASC LIMIT ?",
            (int(user_id), project_id, max(1, min(2000, int(limit)))),
        ).fetchall()
    return [_prov_row(r) for r in rows]
