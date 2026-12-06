# Partial implementations (non-storage)

This file lists current partial/incomplete behavior **excluding storage/media-storage behavior** (left as-is by request).

## Fixed

### Brand font persistence (fixed)
- **Was partial:** uploaded brand fonts were stored only in `TEMP_AUDIO_DIR/brand_fonts` and the browser saved that local path. On restart/redeploy the file could disappear, causing `Brand font not found`.
- **Now:** uploads are mirrored to object storage as `brand_fonts/<name>` and the API returns a stable key; missing local copies are restored before render; unresolved old fonts fall back to the default font instead of failing the export; `POST /api/v1/fonts/check` lets the UI clear stale saved fonts.
- **Files:** `backend/app/routers/storage.py`, `backend/app/services/upload_validation.py`, `frontend/src/components/TextStylePicker.tsx`, `frontend/src/lib/api.ts`, `backend/tests/test_upload_validation.py`.

## Still partial

### 1) Upload scan hook is metadata-only (hardened, not full content scanning)
- **Current behavior:** when `UPLOAD_SCAN_URL` is configured, the backend posts upload metadata (`filename`, `content_type`, `size`, `sha256`) and accepts only a 2xx response. It does **not** send file bytes/content to a scanner.
- **Hardening added:** scanner errors/timeouts fail closed by default when scanning is configured (`UPLOAD_SCAN_FAIL_CLOSED=true` default when `UPLOAD_SCAN_URL` is set). Advisory mode is available with `UPLOAD_SCAN_FAIL_CLOSED=false`.
- **Why still partial:** this is an integration hook, not malware/content scanning. Real content scanning needs a scanner that receives bytes or can fetch the stored object, plus a quarantine/decision workflow.
- **Files:** `backend/app/services/upload_validation.py`, `backend/app/routers/storage.py`, `backend/app/config.py`, `backend/.env.example`, `SECURITY.md`, `backend/tests/test_upload_validation.py`.

### 2) Auth/rate-limit/health protection is deployment-config dependent
- **Current behavior:** code supports API-key/JWT auth (`REQUIRE_AUTH`, `API_KEY`, `AUTH_SECRET`), Redis-backed rate limits (`REDIS_URL`), trusted proxy handling (`TRUST_X_FORWARDED_FOR`), and minimal health details (`EXPOSE_HEALTH_DETAILS`).
- **Why still partial:** effective protection depends on deployment configuration/secrets/proxy placement. Missing or weak production config reduces the guarantee even though the code paths exist.
- **Files:** `backend/app/config.py`, `backend/app/auth.py`, `backend/app/rate_limit.py`, `backend/app/main.py`, `SECURITY.md`, `backend/.env.example`.

### 3) Audit document is historical, not a live implementation-status ledger
- **Current behavior:** `docs/AUDIT.md` is a point-in-time audit and contains both findings and remediation notes.
- **Why still partial:** it can be misread as current status for every item. It should not be used as the source of truth for ?fixed/not fixed? without re-verification.
- **Files:** `docs/AUDIT.md`.

## Explicitly excluded
- **Storage/media-storage behavior** (R2/local fallback/object lifecycle/serving model) was intentionally not changed.
