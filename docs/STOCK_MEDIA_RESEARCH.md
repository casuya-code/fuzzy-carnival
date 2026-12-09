# Stock Images & Videos — Research and Implementation Plan

Date: 2026-03-11
Status: proposal / research (no code shipped)

## Goal

Give creators a fast way to get **high-quality, safe-to-use images and videos** inside Yakodonyo Studio (starting with Photos → Video and publish flows), without leaving the app.

This answers the creator gap: *"B-roll/stock/media library (royalty-free video/image/music/SFX) and placement suggestions"* (see `docs/CREATOR_FEATURE_GAPS.md`).

## How the giants do it (patterns to copy)

| Product | What they do well | Pattern to take |
|---|---|---|
| **Canva** | Stock photos/video/audio inside editor; search + filters (orientation, color, free/pro); drag to canvas; one-click replace; clear license badges | In-editor search panel + orientation filters + "Free to use" badge + one-click insert |
| **CapCut** | Built-in stock videos/images/music/SFX/stickers; searchable; drag to timeline; trending templates; auto-match suggestions | Unified media panel, quick preview, "Add to timeline/photos" action |
| **Adobe Express / Firefly** | Adobe Stock + generative AI; commercially safe labeling; brand kit consistency | License/safety label on every asset; optional "generate" later (phase 2) |
| **Descript** | Stock media + AI images + auto B-roll suggestions from transcript keywords | Phase 2: suggest stock clips from script/caption keywords |
| **InVideo / Pictory** | Script-to-video auto-pulls stock clips by scene keywords | Phase 2: keyword -> stock suggestions for caption/script scenes |
| **TikTok / YouTube Create** | Built-in licensed music/stock, zero-friction | Keep defaults safe/licensed; never make users guess about rights |

**Common UX pattern (worth copying exactly):** search box → type filter (Photos/Videos) → orientation filter (9:16 / 4:5 / 16:9 to match Yakodonyo outputs) → results grid with preview → "Add" button → asset lands in the current project.

## Source options (best candidates)

### Recommended primary: Pexels API
- **What:** free stock photos + videos.
- **Why it fits:** one API covers both images and videos; good quality; simple REST + API key; supports orientation/size/per-page; free tier is generous for an MVP (request higher limits as needed).
- **License:** Pexels license (free to use, no attribution required; attribution appreciated). Must not resell unmodified content or portray identifiable people badly.
- **Integration shape:** server-side proxy (keep API key off client), normalize response.
- **Best for MVP:** yes.

### Strong secondary: Pixabay API
- **What:** photos, videos, illustrations, vectors, music.
- **Why:** broad media types (includes music/SFX which matches Music Studio gap); free API key.
- **Tradeoffs:** quality curation is more mixed than Pexels/Unsplash; rate limits/quotas apply.
- **Best for:** phase 2 expansion (especially music/SFX).

### Photos-only high quality: Unsplash API
- **What:** high-quality photos.
- **Why:** excellent photo aesthetic; good search.
- **Tradeoffs:** photos only (no video); production access requires application/approval and attribution rules are stricter (must credit photographer/Unsplash).
- **Best for:** optional photo provider later, not MVP.

### Paid/licensed (later, for "best" catalog)
- **Shutterstock / Getty / Adobe Stock / Storyblocks:** premium quality, indemnification, larger catalogs. Require commercial agreements, per-asset or subscription billing, and more careful license/usage tracking.
- **Best for:** a future "Pro stock" tier; not MVP.

### AI-generated media (adjacent, phase 2)
- Image generation (e.g. OpenAI Images / Stability / Firefly-style) and video generation are useful, but different from stock sourcing: higher cost, variable quality, different rights/safety model.
- Treat as a separate "Generate" tab, not a replacement for stock search.

## Recommended implementation (fits Yakodonyo architecture)

### Principles
- **Server-side provider calls.** API keys live in backend env (`PEXELS_API_KEY`, etc.), never in frontend.
- **Provider-agnostic normalized model.** Frontend consumes one shape regardless of source.
- **License metadata preserved.** Store/show provider, provider id, author, license name, source URL.
- **No surprise storage bloat.** Import only assets the user selects; store as object keys (R2/local fallback) like existing media.
- **Match existing flows.** Imported assets become normal inputs for Photos → Video (images) and later video/audio flows.

### Phase 1 — MVP (Photos → Video, images first, then video)

**Backend**
1. Add `backend/app/services/stock_media.py`
   - Provider adapter interface (`search`, `resolve_download`).
   - `PexelsProvider` first (photos + videos).
   - Normalized result:
     ```json
     {
       "id": "pexels:photo:123",
       "provider": "pexels",
       "kind": "photo|video",
       "title": "...",
       "thumbnail_url": "...",
       "preview_url": "...",
       "download_url": "...",
       "width": 1080, "height": 1920, "duration_sec": null,
       "orientation": "portrait|landscape|square",
       "author": "Name",
       "author_url": "...",
       "source_url": "...",
       "license": "Pexels License",
       "attribution_required": false
     }
     ```
2. Add router `backend/app/routers/stock_media.py` (`/api/v1/stock`)
   - `GET /search?query=&kind=photo|video&orientation=portrait|landscape|square&page=1&per_page=20`
   - `POST /import` body `{ "provider": "pexels", "id": "...", "kind": "photo|video", "variant": "..." }`
     - backend downloads the selected file, validates it (reuse `validate_image_upload` / video checks), stores to R2/local under `stock/<provider>/<kind>/<id>-<uuid>.<ext>`, returns `{ key, url, meta }`.
   - Guardrails: require auth (same as other tools), rate limit, allowlist provider domains for download, max file size, timeout, content-type/size validation.
3. Config/env (`backend/app/config.py`, `.env.example`)
   - `PEXELS_API_KEY=` (empty = stock search disabled; endpoint returns a clear "not configured" error).
   - Optional later: `PIXABAY_API_KEY=`, `UNSPLASH_ACCESS_KEY=`.
4. Register router in `backend/app/main.py`.

**Frontend**
1. Add API client functions in `frontend/src/lib/api.ts`: `searchStockMedia(...)`, `importStockMedia(...)`.
2. Add a small `StockMediaPicker` component (`frontend/src/components/StockMediaPicker.tsx`):
   - search input + kind toggle (Photos/Videos) + orientation filter (auto-default from selected aspect: 9:16→portrait, 4:5→portrait, 16:9→landscape).
   - results grid (thumbnail, duration badge for video, provider/license badge).
   - actions: "Preview" (opens source/preview) and "Add to project".
3. Integrate into `frontend/src/app/photos/page.tsx`:
   - add a "Stock photos" tab/section next to the existing upload drop zone.
   - on import, fetch the returned URL and convert to a `File`/item in the existing `photos` state (or load by URL) so the rest of the Photos → Video pipeline is unchanged.
4. UX details copied from giants:
   - show "Free to use · Pexels" badge + author name.
   - keep search fast (debounce input, paginate / "Load more").
   - empty/loading/error states.

**Tests**
- Backend: unit tests for provider normalization, domain allowlist, import validation, "not configured" behavior.
- Frontend: component test for search/import wiring (mock API).

### Phase 2 — Make it genuinely useful
- **Orientation-aware defaults:** preselect portrait for Reels/Stories, 4:5 for Feed.
- **Videos as clips:** allow importing stock videos into Edit Video / stitch flows (not only Photos → Video).
- **Music/SFX:** add Pixabay (or a licensed audio provider) for Music Studio / mix flows.
- **Recent/imported library:** persist imported stock assets in history/deliverables metadata.
- **Attribution surface:** show source/license in deliverable details when required.

### Phase 3 — "Take from giants" smart layer
- **Auto B-roll suggestions:** extract keywords from caption script / hook text → suggest stock photos/videos.
- **One-click scene fill:** for each caption/slide segment, propose a matching clip.
- **Brand-safe filters:** exclude edgy content, prefer safe-search, optional "people/no people".
- **AI generate tab (optional):** clearly labeled, separate cost/rate limits.

## Data / safety / licensing guardrails

- Keep provider API keys server-side only.
- Allowlist download domains per provider (prevent SSRF via arbitrary download URLs).
- Validate MIME/size/dimensions after download (reuse existing upload validation).
- Record `provider`, `provider_id`, `author`, `license`, `source_url` in job/result metadata for auditability.
- Show license badge in UI; show attribution when provider requires it (Unsplash does).
- Respect provider rate limits/cache search responses briefly (in-memory or Redis) to avoid quota burn.
- Do not claim "copyright free" generically; use provider-accurate wording ("Free to use under Pexels License", etc.).

## Suggested MVP acceptance criteria

- User can search Pexels photos inside Photos → Video without leaving the app.
- User can filter by portrait/landscape/square (matching 9:16/4:5/16:9).
- User can add a stock photo to the photo list and render a video successfully.
- No provider API key is exposed to the browser.
- Imported asset metadata includes provider + source + license.
- Feature degrades cleanly when `PEXELS_API_KEY` is not configured (clear message, upload still works).

## Concrete next build slice (smallest safe start)

1. Backend: `stock_media.py` + `routers/stock_media.py` with **Pexels photo search + import** only.
2. Frontend: `StockMediaPicker` + integrate into Photos page.
3. Tests + `.env.example` + README note.
4. Then extend to Pexels videos.

This is the highest-ROI, lowest-risk path: it uses an existing user flow (Photos → Video), needs one API key, and copies the proven giant pattern (search → filter → preview → add).
