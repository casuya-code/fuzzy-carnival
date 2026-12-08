# Creator Feature Gaps / Ideas To Adopt

Date: 2026-12-08 (local workspace audit)

This document compares what Yakodonyo Studio already has with common capabilities used by top creators/tools, and lists practical gaps to adopt next. It is grounded in the current codebase (not a generic wishlist).

## Current strengths (already in place)

### Photo / video aspect handling
- Photo-to-video supports 3 clean outputs:
  - Feed: `4:5` (`1080x1350`)
  - Reel/Story: `9:16` (`1080x1920`, 30fps MP4/H.264)
  - Landscape: `16:9` (`1920x1080`)
- Mixed input photo aspects are handled cleanly: full image is fit (contain, no crop, no stretch) inside safe margins on a blurred cover background.
- Reel/Story uses a 1080x1920 canvas with centered safe image placement and blurred background.
- Video export uses social-friendly encoding settings (H.264, yuv420p, BT.709 tags, faststart, AAC, loudness normalization option).

### Readability / creator-safe defaults
- Default photo motion is **Still** (gentle zoom/pan optional).
- **Hard cut (no fade)** transition option exists to avoid overlap/double-text glitches.
- Hook text support for video/photos packaging flows.
- Safe-zone concept exists for captions/text layouts.

### Captions
- Word-by-word/karaoke-style ASS caption burn (FFmpeg/libass).
- Timed opening hook text.
- Lower-third support (`speaker/location/topic`).
- Caption/text style controls + brand font path support.
- Aspect-safe caption layouts for `4:5`, `9:16`, `16:9`.
- ASS sidecar download.
- Timeline estimation/alignment helper endpoint exists (`/api/v1/timeline`), but captions UX is still mostly script-driven.

### Publish / packaging
- Thumbnail generation with styling options (accent/frame/shape/gradient/text style/font/crop position/manual frame time).
- Vertical Shorts/Reels exports + master re-export.
- Export quality presets (fast/social/high/max) and quality guide.
- Feed/short outputs and packaging flow exist.

### Editing / media utilities
- Trim/zoom/stitch video flow.
- Cut segment for video/audio (with beat-snap option in cut flow).
- Audio mix/transform/SFX/BPM tools.
- Image/video quality improvement (Fast + optional Pro AI mode).
- Music Studio, deliverables/history, drag-and-drop queues.

## Gaps vs what top creators/tools commonly use

### 1) Captions/subtitles (highest gap)
**Missing / not fully productized:**
- Auto transcription from audio/video (speech-to-text) as primary caption source.
- Transcript editor (edit words/text and timestamps before burn).
- SRT/VTT import and export (ASS exists; SRT/VTT workflow is missing).
- Auto-translation / bilingual captions (EN <-> SW especially valuable).
- Speaker diarization / multi-speaker labeling.
- Filler-word and silence cleanup from transcript ("um/uh", dead air).
- Trend-style caption presets: keyword emphasis, emoji insertion, animated templates, karaoke color packs, progress-bar caption styles.

**Why this matters:** top creator tools minimize manual script/timing work and make caption styling fast + editable.

### 2) Smart reframing and post-ready packaging
**Missing / partial:**
- Auto-reframe / subject/face-aware crop for 16:9 -> 9:16/4:5/1:1 (current crop controls are mostly manual/center-based).
- One-click repurpose pack: one master -> Feed + Reel/Story + Landscape + Thumbnail + captioned + clean variants.
- Platform-specific safe-overlay preview (TikTok/Reels/Shorts UI chrome, usernames/buttons) inside editor/preview.
- Thumbnail editor layers (draggable text/logo/cutout/stickers), background removal, A/B variants, template presets.
- Brand kit/templates (saved logo/colors/fonts/hook/lower-third/CTA/intro/outro/export defaults per brand).

**Why this matters:** creators optimize for speed and platform-native safe layouts.

### 3) Video editing workflow (creator speed)
**Missing / partial:**
- Auto highlights / long video -> shorts.
- Silence/jump-cut auto editor for talking-head content.
- Text-based video editing (delete transcript text -> delete segment).
- B-roll/stock/media library (royalty-free video/image/music/SFX) and placement suggestions.
- Background removal / blur / replacement for video subjects (no-green-screen workflow).
- Multi-track timeline UI with keyframes (video/audio/captions/overlays).
- Full beat-sync editing workflow (beat tools exist, but not an end-to-end sync editor).

### 4) Audio polish (one-click creator expectations)
**Missing / partial:**
- One-click "studio voice" chain (denoise, de-reverb, EQ/compress, de-click, loudness target per platform).
- Simpler creator presets for auto-ducking/mix (capability exists, UX can be more preset-driven).
- Dedicated AI voice cleanup/enhance tool.

### 5) Publishing and growth workflow
**Missing:**
- Direct publish/schedule integrations (YouTube/Shorts, TikTok, Instagram, Facebook) via OAuth.
- Metadata assistants (title/description/hashtags/chapters/keywords, EN/SW), manual-first.
- A/B packaging variants (multiple hooks/thumbnails/caption variants) and bundle export naming.
- Collaboration/review links (comment/approve/versioning).

### 6) Photo-to-video product gaps
**Missing / partial:**
- Template story packs (promo/tutorial/testimonial) with timed text blocks, CTA end card, logo, music.
- Per-slide text/CTA overlays (currently hook is the main text overlay path).
- Auto-sync slide timing to voiceover/TTS/audio duration/segments.
- More creator motion presets while preserving readability-safe defaults.

## Recommended implementation order (ROI)

1. **Auto-transcribe + editable captions + SRT/VTT import/export**  
   Biggest creator workflow win; builds on existing captions/timeline pipeline.
2. **Smart auto-reframe + platform safe-overlay previews**  
   Makes every aspect export more reliably post-ready.
3. **Brand kit + reusable templates**  
   Saves time across captions, packaging, and photo-video.
4. **One-click repurpose bundle**  
   One master -> all platform-ready assets.
5. **Studio voice cleanup / silence removal**  
   High perceived quality improvement with simple UX.

## Suggested "start now" slice (small, safe)
- Add **SRT/VTT export** alongside ASS for captions burn results.
- Add **SRT/VTT import/parse** endpoint for caption timing reuse/editing.
- Add UI download/import affordances on Captions page (no model dependency).
- Then add transcript editing (text + timing rows) on top of imported/generated timings.

## Notes
- This is an idea/backlog document; no external market stats are embedded.
- Prioritize features that improve creator speed and post-ready output quality without making the UI complex.
