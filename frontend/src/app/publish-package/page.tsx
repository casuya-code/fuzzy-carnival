"use client";

import RequireAuth from "@/components/RequireAuth";



import dynamic from "next/dynamic";

import Image from "next/image";

import Link from "next/link";

import { Suspense, useEffect, useRef, useState } from "react";

import { useSearchParams } from "next/navigation";

const TextStylePicker = dynamic(() => import("@/components/TextStylePicker"), {
  ssr: false,

  loading: () => <p className="text-sm text-gray-500">Loading text styles...</p>,

});

import { type Language, PackageResult, previewThumbnail, publishPackage, detectBpm } from "@/lib/api";

import { addDeliverable, addVideoHistory, getDeliverableById, loadSpeechHistory, loadVideoHistory, VideoHistoryItem } from "@/lib/history";
import { PartProgress } from "@/components/ProgressBar";

import { getVideoMeta } from "@/lib/media";

import DropZone from "@/components/DropZone";
import InfoTip from "@/components/InfoTip";

import { QUALITY_MODES, type QualityModeId } from "@/lib/qualityPresets";

import {

  type LowerThird,

  type TextStyle,

  DEFAULT_TEXT_STYLE,

  EMPTY_LOWER_THIRD,

  loadLowerThird,

  loadTextStyle,

  loadBrandFont,

  resolveLowerThird,

  resolveTextStyle,

  saveLowerThird,

  saveTextStyle,

} from "@/lib/textStyles";



type SourceMode = "history" | "device";

type Accent = "yellow" | "red" | "white";

type Gradient = "left" | "bottom";



function PublishPackagePageInner() {

  const searchParams = useSearchParams();

  const presetId = searchParams.get("preset");

  const [sourceMode, setSourceMode] = useState<SourceMode>("history");

  const [topic, setTopic] = useState("Untitled");

  const [language, setLanguage] = useState<Language>("en");

  const [videoHistory, setVideoHistory] = useState<VideoHistoryItem[]>([]);

  const [selectedVideoUrl, setSelectedVideoUrl] = useState("");

  const masterFileInputRef = useRef<HTMLInputElement | null>(null);
  const [masterFile, setMasterFile] = useState<File | null>(null);

  const [deviceDuration, setDeviceDuration] = useState(0);

  const [devicePreviewUrl, setDevicePreviewUrl] = useState("");



  const [hookWords, setHookWords] = useState("AFRICA'S HIGHEST PEAK");

  const [accent, setAccent] = useState<Accent>("yellow");

  const [gradient, setGradient] = useState<Gradient>("left");

  const [border, setBorder] = useState(true);

  const [frame, setFrame] = useState<"none" | "solid" | "double" | "film">("solid");

  const [shape, setShape] = useState<"none" | "circle" | "rect">("none");

  // Start from server-safe defaults; stored styling is restored after mount.

  const [textStyle, setTextStyle] = useState<TextStyle>({ ...DEFAULT_TEXT_STYLE });

  const [styleReady, setStyleReady] = useState(false);



  const [shortsTitle, setShortsTitle] = useState("MOUNT KILIMANJARO");

  const [lowerThird, setLowerThird] = useState<LowerThird>({ ...EMPTY_LOWER_THIRD });

  const [lowerReady, setLowerReady] = useState(false);

  const [cropPosition, setCropPosition] = useState<"center"|"left"|"right"|"top"|"bottom">("center");
  const [hookPosition, setHookPosition] = useState<"top"|"middle"|"bottom">("top");
  const [thumbnailFrameSec, setThumbnailFrameSec] = useState<number>(0);
  const [feedSquare, setFeedSquare] = useState(true);
  const [feedPortrait, setFeedPortrait] = useState(true);
  const [feedLandscape, setFeedLandscape] = useState(false);
  const [burnShortCaptions, setBurnShortCaptions] = useState(false);
  const [captionScript, setCaptionScript] = useState("");

  const [clipLength, setClipLength] = useState(40);

  const [starts, setStarts] = useState<number[]>([0, 45, 90]);

  const [phases, setPhases] = useState<string[]>(["THE HOOK", "THE CLIMAX", "THE REVEAL"]);



  const [thumb, setThumb] = useState<{ url: string; key: string } | null>(null);

  const [thumbLoading, setThumbLoading] = useState(false);

  const [thumbError, setThumbError] = useState<string | null>(null);

  const [upscale2k, setUpscale2k] = useState(false);

  const [loudnorm, setLoudnorm] = useState(true);

  const [exportQuality, setExportQuality] = useState<QualityModeId>("high");

  const [exportResolution, setExportResolution] = useState("source");

  const [exportFps, setExportFps] = useState("source");

  const [sourceMeta, setSourceMeta] = useState<{ width: number; height: number } | null>(null);

  const [processing, setProcessing] = useState(false);
  const [activePart, setActivePart] = useState(-1);

  // Animate per-part progress while publishing (indeterminate; backend is a single request).
  useEffect(() => {
    if (!processing) { setActivePart(-1); return; }
    setActivePart(0);
    const parts = 5;
    const interval = setInterval(() => {
      setActivePart((i) => (i < parts - 1 ? i + 1 : i));
    }, 6000);
    return () => clearInterval(interval);
  }, [processing]);

  const [error, setError] = useState<string | null>(null);

  const [result, setResult] = useState<PackageResult | null>(null);

  const appliedPresetId = useRef<string | null>(null);

  const resolveStoredStyle = (value: unknown) => {
    const name = loadBrandFont()?.font_name;
    return resolveTextStyle(value, name ? [name] : []);
  };



  useEffect(() => {

    const list = loadVideoHistory();

    setVideoHistory(list);

    if (list.length) {

      setSelectedVideoUrl(list[0].video_url);

      if (list[0].language) setLanguage(list[0].language);

      if (list[0].topic) setTopic(list[0].topic);

      // Keep the initial auto-selection consistent with an explicit click.

      // Inlined so this mount-only effect has no callback dependency.

      const d = list[0].duration_seconds;

      if (d) {

        setClipLength(Math.max(5, Math.min(180, Math.floor(d / 3))));

        setStarts([0, Math.round(d / 3), Math.round(2 * d / 3)]);

      }

    }

    const speech = loadSpeechHistory().find((s) => s.language);

    if (speech?.language) setLanguage(speech.language);

    try {

      const t = localStorage.getItem("projectTopic");

      if (t) setTopic(t);

    } catch {}

  }, []);



  useEffect(() => {

    if (!masterFile) { setDevicePreviewUrl(""); return; }

    const u = URL.createObjectURL(masterFile);

    setDevicePreviewUrl(u);

    return () => URL.revokeObjectURL(u);

  }, [masterFile]);



  // Reuse the typography chosen on the captions page.

  useEffect(() => {

    setTextStyle(loadTextStyle());

    setStyleReady(true);

  }, []);



  useEffect(() => {

    setLowerThird(loadLowerThird());

    setLowerReady(true);

  }, []);



  // Apply presets only after the mount/restore effects above have run.
  useEffect(() => {
    if (!presetId || appliedPresetId.current === presetId) return;
    if (!styleReady || !lowerReady) return;

    const item = getDeliverableById(presetId);
    const s = item?.meta?.settings as Record<string, any> | undefined;
    if (!s) return;
    appliedPresetId.current = presetId;

    if (typeof s.hook_words === "string") setHookWords(s.hook_words);

    if (s.accent === "yellow" || s.accent === "red" || s.accent === "white") setAccent(s.accent);

    if (s.gradient === "left" || s.gradient === "bottom") setGradient(s.gradient);

    if (typeof s.border === "boolean") setBorder(s.border);

    if (s.frame === "none" || s.frame === "solid" || s.frame === "double" || s.frame === "film") {
      setFrame(s.frame);
      setBorder(s.frame !== "none");
    }

    if (s.shape === "none" || s.shape === "circle" || s.shape === "rect") setShape(s.shape);

    if (typeof s.shorts_title === "string") setShortsTitle(s.shorts_title);

    if (typeof s.clip_length_sec === "number") setClipLength(Math.max(5, Math.min(180, Math.round(s.clip_length_sec))));

    if (Array.isArray(s.starts)) setStarts(s.starts.filter((n: any) => typeof n === "number").slice(0, 3));

    if (Array.isArray(s.phases)) setPhases(s.phases.filter((p: any) => typeof p === "string").slice(0, 3));

    if (s.text_style) setTextStyle(resolveStoredStyle(s.text_style));

    if (s.lower_third) setLowerThird(resolveLowerThird(s.lower_third));

    if (typeof s.topic === "string") setTopic(s.topic);

    if (s.language === "en" || s.language === "sw") setLanguage(s.language);

    if (QUALITY_MODES.some((m) => m.id === s.export_quality)) setExportQuality(s.export_quality);

    if (["source", "1080p", "2k", "4k"].includes(s.export_resolution)) setExportResolution(s.export_resolution);

    if (["source", "30", "60"].includes(String(s.export_fps))) setExportFps(String(s.export_fps));

    if (typeof s.upscale_2k === "boolean") setUpscale2k(s.upscale_2k);

    if (typeof s.loudnorm === "boolean") setLoudnorm(s.loudnorm);

  }, [presetId, styleReady, lowerReady]);



  useEffect(() => {

    if (!styleReady) return;

    saveTextStyle(textStyle);

    setThumb(null);

    setResult(null);

  }, [textStyle, styleReady]);



  useEffect(() => {

    if (!lowerReady) return;

    saveLowerThird(lowerThird);

    setResult(null);

  }, [lowerThird, lowerReady]);



  const selectedVideo = videoHistory.find((v) => v.video_url === selectedVideoUrl);

  const knownDuration = sourceMode === "history" ? (selectedVideo?.duration_seconds || 0) : deviceDuration;

  const sourceReady = sourceMode === "history" ? !!selectedVideo?.video_r2_key : !!masterFile;



  const fitShorts = (duration: number) => {

    if (!duration || duration < 15) return;

    // YouTube Shorts max 60s; keep clips short-form friendly by default.

    const len = Math.max(5, Math.min(60, Math.floor(duration / 3), Math.floor(duration)));

    const maxStart = Math.max(0, Math.floor(duration - len));

    setClipLength(len);

    setStarts([0, Math.min(maxStart, Math.round(duration / 3)), Math.min(maxStart, Math.round((2 * duration) / 3))]);

  };



  const handleMasterFile = async (f: File | null) => {

    setMasterFile(f); setThumb(null); setResult(null);

    if (f) {
      const meta = await getVideoMeta(f);
      setDeviceDuration(meta.duration);
      setSourceMeta(meta.width > 0 && meta.height > 0 ? { width: meta.width, height: meta.height } : null);
      fitShorts(meta.duration);
    } else {
      setDeviceDuration(0);
      setSourceMeta(null);
    }

  };



  const fitToBeats = async () => {

    if (sourceMode !== "history" || !selectedVideo?.video_r2_key || !selectedVideo.duration_seconds) return;

    try {

      const r = await detectBpm(selectedVideo.video_r2_key);

      const cycle = r.cycle_sec || 2;

      const dur = selectedVideo.duration_seconds;

      const snap = (x: number) => Math.max(0, Math.min(Math.max(0, dur - 1), Math.round(x / cycle) * cycle));

      const len = Math.max(5, Math.min(180, snap(Math.floor(dur / 3)), Math.floor(dur)));

      const maxStart = Math.max(0, Math.floor(dur - len));

      setClipLength(len);

      setStarts([0, Math.min(maxStart, snap(Math.round(dur / 3))), Math.min(maxStart, snap(Math.round((2 * dur) / 3)))]);

    } catch (e: any) {

      setError(e?.message || "Beat detection failed");

    }

  };



  const chooseHistory = (url: string) => {

    setSelectedVideoUrl(url);

    setSourceMeta(null);

    const v = videoHistory.find((x) => x.video_url === url);

    if (v?.language) setLanguage(v.language);

    if (v?.topic) setTopic(v.topic);

    if (v?.duration_seconds) fitShorts(v.duration_seconds);

    setThumb(null); setResult(null);

  };



  const masterPayload = () =>

    sourceMode === "history"

      ? { master_r2_key: selectedVideo?.video_r2_key }

      : { master_video: masterFile };



  const doThumbPreview = async () => {

    setThumbError(null); setThumb(null);

    if (!sourceReady) { setThumbError("Select a master video first."); return; }

    setThumbLoading(true);

    try {

      const r = await previewThumbnail({ ...masterPayload(), hook_words: hookWords, accent, gradient, border: frame !== "none", frame, shape, topic, language, text_style: textStyle, font_path: loadBrandFont()?.font_path, frame_time_sec: thumbnailFrameSec > 0 ? thumbnailFrameSec : null });

      setThumb({ url: r.thumbnail_url, key: r.thumbnail_r2_key });

      addDeliverable({ kind: "thumbnail", title: `Thumbnail: ${hookWords}`, url: r.thumbnail_url, r2_key: r.thumbnail_r2_key, meta: { width: r.width, height: r.height, hook_words: r.hook_words } });

    } catch (e: any) {

      setThumbError(e?.message || "Thumbnail preview failed");

    } finally {

      setThumbLoading(false);

    }

  };



  const publish = async () => {

    setError(null); setResult(null);

    if (!sourceReady) { setError("Select a master video (from history or device)."); return; }

    if (!hookWords.trim()) { setError("Enter a 3-word viral hook."); return; }

    if (hookWords.trim().split(/\s+/).length > 3) { setError("Use at most 3 words for the hook (only the first 3 are drawn)."); return; }

    setProcessing(true);

    try {

      const r = await publishPackage({

        ...masterPayload(),

        hook_words: hookWords.trim(),

        // Match the thumbnail preview exactly: frame/shape imply the border.
        accent, gradient, frame, shape, border: frame !== "none",

        shorts_title: shortsTitle,

        clip_length_sec: clipLength,

        start_times: starts,

        phases,

        topic, language,

        upscale_2k: upscale2k,

        export_quality: exportQuality,

        export_resolution: exportResolution,

        export_fps: exportFps,

        loudnorm,

        text_style: textStyle,

        lower_third: lowerThird,

        font_path: loadBrandFont()?.font_path,
        crop_position: cropPosition,
        hook_position: hookPosition,
        thumbnail_frame_sec: thumbnailFrameSec > 0 ? thumbnailFrameSec : null,
        feed_square: feedSquare,
        feed_portrait: feedPortrait,
        feed_landscape: feedLandscape,
        burn_short_captions: burnShortCaptions,
        caption_script: burnShortCaptions ? (captionScript.trim() || undefined) : undefined,

      });

      setResult(r);

      addVideoHistory({
        video_r2_key: r.master.r2_key,
        video_url: r.master_url,
        duration_seconds: r.duration_seconds,
        aspect_ratio: selectedVideo?.aspect_ratio || "16:9",
        language,
        topic,
        engine_used: "publish package",
      });

      addDeliverable({ kind: "package", title: `Published package (${r.shorts.length} shorts)`, url: r.master_url, r2_key: r.master.r2_key, meta: { thumbnail_url: r.thumbnail_url, short_urls: r.short_urls, feed_urls: r.feed_urls, duration_seconds: r.duration_seconds, export_quality: exportQuality, export_resolution: exportResolution, export_fps: exportFps, crop_position: cropPosition, hook_position: hookPosition } });

      r.shorts.forEach((s) => addDeliverable({ kind: "package", title: `Reel / Short part ${s.part}`, url: s.url, r2_key: s.r2_key, meta: { start_sec: s.start_sec, length_sec: s.length_sec } }));
      (r.feed_variants || []).forEach((f) => addDeliverable({ kind: "package", title: `Feed ${f.aspect_ratio}`, url: f.url, r2_key: f.r2_key, meta: { aspect_ratio: f.aspect_ratio } }));

    } catch (e: any) {

      setError(e?.message || "Publish failed");

    } finally {

      setProcessing(false);

    }

  };



  const hookArray = hookWords.trim().split(/\s+/).filter(Boolean).slice(0, 3);

  const plannedFeedCount = (feedPortrait ? 1 : 0) + (feedSquare ? 1 : 0) + (feedLandscape ? 1 : 0);
  const fileCount = (result ? (2 + result.shorts.length + (result.feed_variants?.length || 0)) : (2 + 3 + plannedFeedCount));

  const segColor = ["bg-blue-200", "bg-purple-200", "bg-amber-200"];



  const RECIPES = [

    { name: "Bold", hook: "YOU WON'T BELIEVE", accent: "yellow" as Accent, gradient: "left" as Gradient, frame: "solid" as const, shape: "rect" as const },

    { name: "Clean", hook: "AFRICA'S HIGHEST PEAK", accent: "white" as Accent, gradient: "bottom" as Gradient, frame: "double" as const, shape: "none" as const },

    { name: "Cinematic", hook: "THE UNTOLD STORY", accent: "red" as Accent, gradient: "left" as Gradient, frame: "film" as const, shape: "none" as const },

  ];

  const applyRecipe = (r: typeof RECIPES[number]) => {

    setHookWords(r.hook); setAccent(r.accent); setGradient(r.gradient);

    setFrame(r.frame); setBorder((r.frame as string) !== "none"); setShape(r.shape); setThumb(null);

  };



  const savePreset = () => {

    const name = window.prompt("Preset name", "My publish preset")?.trim().slice(0, 40);

    if (!name) return;

    addDeliverable({

      kind: "preset",

      title: name,

      url: `preset://${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,

      meta: {

        route: "/publish-package",

        settings: {

          hook_words: hookWords,

          accent, gradient, border: frame !== "none", frame, shape,

          shorts_title: shortsTitle,

          clip_length_sec: clipLength,

          starts, phases,

          text_style: textStyle,

          lower_third: lowerThird,

          topic, language,

          export_quality: exportQuality,

          export_resolution: exportResolution,

          export_fps: exportFps,

          upscale_2k: upscale2k,

          loudnorm,
          feed_square: feedSquare,
          feed_portrait: feedPortrait,
          feed_landscape: feedLandscape,

        },

      },

    });

    window.alert("Preset saved");

  };



  return (

    <div className="space-y-6 pb-10">

      <header className="rounded-xl border bg-white p-4 sm:p-5 shadow-sm">

        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">

          <div>

            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">Ready to Post</h1>

            <p className="mt-2 flex items-center gap-1.5 text-sm sm:text-base text-gray-600 max-w-3xl">

              Platform-ready exports for Instagram, Facebook, YouTube, and TikTok (thumbnail, 9:16 Reels/Shorts/Stories, feed posts).

              <InfoTip text="Prepare share-ready files from the finished video." label="About this package" />

            </p>

            <a href="/quality-guide" className="mt-2 inline-flex text-sm font-medium text-blue-600 hover:underline">

              Quality Guide &rarr;

            </a>

          </div>

          <button

            type="button"

            onClick={savePreset}

            className="shrink-0 rounded-md border border-gray-300 px-3 py-2 text-sm text-gray-700 hover:bg-gray-50"

          >

            Save preset <InfoTip text="Save these publish settings to My Files for reuse." label="Save preset" focusable={false} />

          </button>

        </div>

        <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">

          {[

            { label: "Files out", value: fileCount },

            { label: "Thumbnail", value: "1280720" },

            { label: "Vertical (9:16)", value: "3 clips" },

            { label: "Master", value: knownDuration ? `${knownDuration.toFixed(0)}s` : "--" },

          ].map((m) => (

            <div key={m.label} className="rounded-lg border bg-gradient-to-b from-gray-50 to-white px-2 py-2">

              <div className="text-[10px] uppercase tracking-wide text-gray-400">{m.label}</div>

              <div className="text-sm sm:text-base font-semibold font-mono text-gray-800 tabular-nums">{m.value}</div>

            </div>

          ))}

        </div>

      </header>



      <div className="grid gap-6 min-[1367px]:grid-cols-2">

        {/* Left: master + thumbnail design */}

        <div className="space-y-6 min-w-0">

          <section className="rounded-xl border bg-white p-4 sm:p-5 shadow-sm space-y-4">

            <div className="flex items-center justify-between gap-2 border-b pb-2">

              <h2 className="text-base sm:text-lg font-semibold">Master video <InfoTip text="Pick a finished video or upload one." label="Master video" /></h2>

            </div>

            <div className="grid grid-cols-2 gap-2">

              <button type="button" onClick={() => { setSourceMode("history"); setThumb(null); setResult(null); }} className={`inline-flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-medium ${sourceMode === "history" ? "border-blue-500 bg-blue-600 text-white" : "border-gray-200 hover:bg-gray-50"}`}>Saved <InfoTip text="Use a video from an earlier step." label="Saved video" focusable={false} /></button>

              <button type="button" onClick={() => { setSourceMode("device"); setThumb(null); setResult(null); }} className={`inline-flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-medium ${sourceMode === "device" ? "border-blue-500 bg-blue-600 text-white" : "border-gray-200 hover:bg-gray-50"}`}>Upload <InfoTip text="Upload a video from this device." label="Upload video" focusable={false} /></button>

            </div>

            {sourceMode === "history" ? (

              <div className="space-y-2">

                <select value={selectedVideoUrl} onChange={(e) => chooseHistory(e.target.value)} className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm">

                  <option value="">Select a master video...</option>

                  {videoHistory.map((v) => (

                    <option key={v.video_url} value={v.video_url}>

                      {(v.engine_used || "video")}  {v.video_r2_key?.split("/").pop()?.slice(0, 14)}{v.duration_seconds ? ` (${v.duration_seconds.toFixed(0)}s)` : ""}

                    </option>

                  ))}

                </select>

                {videoHistory.length === 0 && <p className="flex items-center gap-1.5 text-[11px] text-gray-400">No videos yet. <InfoTip text="Create one in Edit Video or Add Captions, or upload." label="No videos" /></p>}

                {selectedVideo && <video controls preload="metadata" src={selectedVideo.video_url} className="mx-auto block max-h-[70vh] max-w-full rounded-lg bg-transparent" />}

              </div>

            ) : (

              <div className="space-y-2">

                <DropZone
                  accept="video/*,.mp4,.mov,.webm,.mkv"
                  label={masterFile ? `Selected: ${masterFile.name}` : "Drop a video here"}
                  hint={masterFile ? `${deviceDuration.toFixed(1)}s${sourceMeta ? ` ? ${sourceMeta.width}?${sourceMeta.height}` : ""} ? drop another file to replace. Click to browse.` : "MP4, MOV, WebM or MKV. Click to browse."}
                  rejectMessage="Choose an MP4, MOV, WebM or MKV file."
                  onFiles={(files) => void handleMasterFile(files[0] ?? null)}
                >
                  <label className="mt-3 inline-flex cursor-pointer items-center rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 transition hover:bg-gray-50">
                    Browse files
                    <input ref={masterFileInputRef} type="file" accept="video/*,.mp4,.mov,.webm,.mkv" className="hidden" onChange={(e) => { void handleMasterFile(e.target.files?.[0] || null); e.target.value = ""; }} />
                  </label>
                </DropZone>

                {devicePreviewUrl && <video controls preload="metadata" src={devicePreviewUrl} className="mx-auto block max-h-[70vh] max-w-full rounded-lg bg-transparent" />}

              </div>

            )}

          </section>



          <section className="rounded-xl border bg-white p-4 sm:p-5 shadow-sm space-y-4">

            <div className="flex items-center justify-between gap-2 border-b pb-2">

              <h2 className="text-base sm:text-lg font-semibold">Thumbnail <InfoTip text="Sharpest frame + readability gradient + 3-word hook." label="Thumbnail" /></h2>

            </div>

            <div className="grid gap-2 sm:grid-cols-2">

              <div className="space-y-2">

                <label className="text-[11px] uppercase tracking-wide text-gray-400 font-semibold">Project name <InfoTip text="Used when naming saved files." label="Project name" /></label>

                <input value={topic} onChange={(e) => { setTopic(e.target.value); try { localStorage.setItem("projectTopic", e.target.value); } catch {} }} className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm" placeholder="Kilimanjaro story" />

              </div>

              <div className="space-y-2">

                <label className="text-[11px] uppercase tracking-wide text-gray-400 font-semibold">Language</label>

                <select value={language} onChange={(e) => setLanguage(e.target.value as Language)} className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm">

                  <option value="en">English (en)</option>

                  <option value="sw">Swahili (sw)</option>

                </select>

              </div>

            </div>

            <div className="space-y-2">

              <label className="text-[11px] uppercase tracking-wide text-gray-400 font-semibold">Recipes <InfoTip text="Quick starting looks for the thumbnail." label="Recipes" /></label>

              <div className="flex flex-wrap gap-1.5">

                {RECIPES.map((r) => (

                  <button key={r.name} type="button" onClick={() => applyRecipe(r)} className="rounded-md border border-gray-200 px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50">{r.name}</button>

                ))}

              </div>

            </div>

            <div className="grid gap-2 sm:grid-cols-2">
              <label className="space-y-1">
                <span className="text-[11px] uppercase tracking-wide text-gray-400 font-semibold">Thumbnail frame (sec) <InfoTip text="0 = auto-pick sharpest frame. Set a time to choose the exact cover frame." label="Thumbnail frame" /></span>
                <input type="number" min={0} step={0.5} value={thumbnailFrameSec} onChange={(e)=>{ setThumbnailFrameSec(Math.max(0, Number(e.target.value)||0)); setThumb(null); }} className="w-full rounded-md border border-gray-300 px-2 py-2 text-sm" />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] uppercase tracking-wide text-gray-400 font-semibold">Crop focal point <InfoTip text="Used for 9:16 Reels/Shorts and 1:1/4:5 feed crops. Pick where the subject is." label="Crop focal point" /></span>
                <select value={cropPosition} onChange={(e)=>setCropPosition(e.target.value as any)} className="w-full rounded-md border border-gray-300 px-2 py-2 text-sm">
                  <option value="center">Center</option>
                  <option value="top">Top</option>
                  <option value="bottom">Bottom</option>
                  <option value="left">Left</option>
                  <option value="right">Right</option>
                </select>
              </label>
            </div>

            <div className="space-y-2">

              <label className="text-[11px] uppercase tracking-wide text-gray-400 font-semibold">Hook (3 words) <InfoTip text="The main text drawn on the thumbnail." label="Hook" /></label>

              <input
                value={hookWords}
                onChange={(e) => { setHookWords(e.target.value); setThumb(null); }}
                onBlur={() => setHookWords((v) => v.trim().split(/\s+/).slice(0, 3).join(" "))}
                className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm font-semibold uppercase"
                placeholder="AFRICA'S HIGHEST PEAK"
              />

              <div className="flex flex-wrap gap-1.5">

                <button type="button" onClick={() => setHookWords("AFRICA'S HIGHEST PEAK")} className="rounded border px-2 py-1 text-[11px] hover:bg-gray-50">Highest peak</button>

                <button type="button" onClick={() => setHookWords("SIRI YA KILIMANJARO")} className="rounded border px-2 py-1 text-[11px] hover:bg-gray-50">Siri ya Kilimanjaro</button>

                <button type="button" onClick={() => setHookWords("YOU WON'T BELIEVE")} className="rounded border px-2 py-1 text-[11px] hover:bg-gray-50">Viral hook</button>

              </div>

              <p className="flex items-center gap-1.5 text-[11px] text-gray-400 font-mono">[{hookArray.map((w) => w.toUpperCase()).join(", ")}] <InfoTip text="Only the first 3 words are drawn; the last one is highlighted." label="Hook words" /></p>

            </div>

            <TextStylePicker value={textStyle} onChange={setTextStyle} defaultOpen={false} />

            <p className="flex items-center gap-1.5 text-[10px] text-gray-400">

              Same style as captions. <InfoTip text="The selected preset and colours also style the Reels / Shorts banner." label="Shared text style" />

            </p>

            <div className="grid gap-3 sm:grid-cols-2">

              <div className="space-y-1.5">

                <div className="text-[11px] uppercase tracking-wide text-gray-400 font-semibold">Accent colour</div>

                <div className="grid grid-cols-3 gap-1.5">

                  {(["yellow", "red", "white"] as Accent[]).map((a) => (

                    <button key={a} type="button" onClick={() => { setAccent(a); setThumb(null); }} className={`rounded-md border px-2 py-1.5 text-xs font-medium ${accent === a ? "border-gray-800 bg-gray-800 text-white" : "border-gray-200"}`}>{a}</button>

                  ))}

                </div>

              </div>

              <div className="space-y-1.5">

                <div className="text-[11px] uppercase tracking-wide text-gray-400 font-semibold">Gradient <InfoTip text="Dark overlay so hook text stays readable." label="Gradient" /></div>

                <div className="grid grid-cols-2 gap-1.5">

                  {(["left", "bottom"] as Gradient[]).map((g) => (

                    <button key={g} type="button" onClick={() => { setGradient(g); setThumb(null); }} className={`rounded-md border px-2 py-1.5 text-xs font-medium ${gradient === g ? "border-gray-800 bg-gray-800 text-white" : "border-gray-200"}`}>{g}</button>

                  ))}

                </div>

              </div>

            </div>

            <div className="rounded-lg border p-3 space-y-2">
              <div className="text-[11px] uppercase tracking-wide text-gray-400 font-semibold">Shorts / feed options</div>
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="space-y-1">
                  <span className="block text-[10px] uppercase tracking-wide text-gray-400">Hook banner position</span>
                  <select value={hookPosition} onChange={(e)=>setHookPosition(e.target.value as any)} className="w-full rounded-md border border-gray-300 px-2 py-1.5 text-xs">
                    <option value="top">Top (safe)</option>
                    <option value="middle">Middle</option>
                    <option value="bottom">Bottom (avoid captions)</option>
                  </select>
                </label>
                <div className="space-y-1">
                  <span className="block text-[10px] uppercase tracking-wide text-gray-400">Feed exports (post)</span>
                  <div className="flex flex-wrap gap-3 text-xs text-gray-700">
                    <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={feedPortrait} onChange={(e)=>setFeedPortrait(e.target.checked)} />4:5 portrait (IG/FB)</label>
                    <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={feedSquare} onChange={(e)=>setFeedSquare(e.target.checked)} />1:1 square (IG/FB)</label>
                    <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={feedLandscape} onChange={(e)=>setFeedLandscape(e.target.checked)} />16:9 landscape (FB/YouTube)</label>
                  </div>
                </div>
              </div>
              <label className="flex items-start gap-2 text-xs text-gray-700">
                <input type="checkbox" checked={burnShortCaptions} onChange={(e)=>setBurnShortCaptions(e.target.checked)} className="mt-0.5" />
                <span><span className="font-medium">Burn captions into Reels/Shorts</span> (uses script below; recommended for Reels/Shorts/TikTok).</span>
              </label>
              {burnShortCaptions && (
                <textarea value={captionScript} onChange={(e)=>setCaptionScript(e.target.value)} rows={3} className="w-full rounded-md border border-gray-300 px-2 py-1.5 text-xs" placeholder="Paste the spoken script for these clips (captions will be timed across each clip)..." />
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">

              <div className="space-y-1.5">

                <div className="text-[11px] uppercase tracking-wide text-gray-400 font-semibold">Frame <InfoTip text="Border style around the thumbnail." label="Frame" /></div>

                <div className="grid grid-cols-2 gap-1.5">

                  {(["none","solid","double","film"] as const).map((f) => (

                    <button key={f} type="button" onClick={() => { setFrame(f); setBorder(f !== "none"); setThumb(null); }} className={`rounded-md border px-2 py-1.5 text-xs font-medium capitalize ${frame === f ? "border-gray-800 bg-gray-800 text-white" : "border-gray-200"}`}>{f}</button>

                  ))}

                </div>

              </div>

              <div className="space-y-1.5">

                <div className="text-[11px] uppercase tracking-wide text-gray-400 font-semibold">Shape <InfoTip text="Simple accent shape on the thumbnail." label="Shape" /></div>

                <div className="grid grid-cols-3 gap-1.5">

                  {(["none","circle","rect"] as const).map((s) => (

                    <button key={s} type="button" onClick={() => { setShape(s); setThumb(null); }} className={`rounded-md border px-2 py-1.5 text-xs font-medium capitalize ${shape === s ? "border-gray-800 bg-gray-800 text-white" : "border-gray-200"}`}>{s}</button>

                  ))}

                </div>

              </div>

            </div>

            <div className="flex flex-wrap items-center gap-2">

              <button type="button" onClick={doThumbPreview} disabled={thumbLoading || !sourceReady} className="rounded-md border border-gray-300 px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50">

                {thumbLoading ? "Designing..." : "Preview thumbnail"}

              </button>

              <span className="flex items-center gap-1.5 text-[11px] text-gray-400 font-mono">1280x720 <InfoTip text="Contrast +25%; picks sharpest frame (or use frame time below)." label="Thumbnail specs" /></span>

            </div>

            {thumbError && <p className="rounded-md bg-red-50 border border-red-100 p-2 text-xs text-red-700">{thumbError}</p>}

            {thumb && (

              <div className="rounded-lg border bg-gray-50 p-3 space-y-2">

                <div className="relative aspect-video w-full rounded-lg border shadow-sm bg-gray-100 overflow-hidden">

                  <Image
                    src={thumb.url}
                    alt="Generated thumbnail preview"
                    fill
                    loading="lazy"
                    decoding="async"
                    sizes="(max-width: 768px) 100vw, 50vw"
                    style={{ objectFit: "contain" }}
                  />

                </div>

                <p className="text-[11px] font-mono text-gray-500 truncate">{thumb.key}</p>

              </div>

            )}

          </section>

        </div>



        {/* Right: shorts config + manifest */}

        <div className="space-y-6 min-w-0">

          <section className="rounded-xl border bg-white p-4 sm:p-5 shadow-sm space-y-4">

            <div className="flex items-center justify-between gap-2 border-b pb-2">

              <h2 className="text-base sm:text-lg font-semibold">Reels / Shorts <InfoTip text="Cuts 9:16 vertical clips at 10801920 for Facebook Reels, Instagram Reels, TikTok and YouTube Shorts." label="Reels / Shorts" /></h2>

            </div>

            <div className="rounded-lg border border-purple-100 bg-purple-50/40 p-3 space-y-1.5">
              <div className="text-[11px] uppercase tracking-wide text-purple-700 font-semibold">Platform targets (best results)</div>
              <ul className="text-[11px] text-gray-700 space-y-0.5">
                <li><span className="font-medium">Instagram/Facebook Reels, TikTok, YouTube Shorts:</span> 9:16 (1080x1920), hook in first 1-2s, 15-45s recommended. <span className="font-medium">YouTube Shorts max 60s.</span></li>
                <li><span className="font-medium">Instagram/Facebook feed:</span> 4:5 portrait (1080x1350) or 1:1 square (1080x1080). Facebook also supports 16:9 landscape (1920x1080).</li>
                <li><span className="font-medium">YouTube video:</span> 16:9 master + 1280x720 thumbnail, strong 3-word hook, readable at small size.</li>
              </ul>
            </div>

            <div className="space-y-2">

              <label className="text-[11px] uppercase tracking-wide text-gray-400 font-semibold">Series title <InfoTip text="Banner shown on each Reel / Short (first 5 seconds)." label="Series title" /></label>

              <input value={shortsTitle} onChange={(e) => setShortsTitle(e.target.value)} className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm" placeholder="MOUNT KILIMANJARO" />

            </div>

            <div className="rounded-lg border p-3 space-y-2">

              <div className="flex items-center justify-between gap-2">

                <span className="text-[11px] uppercase tracking-wide text-gray-400 font-semibold">Intro labels</span>

                <InfoTip text="Speaker, location and topic shown in the first 5 seconds of each Reel / Short." label="Shorts intro labels" />

              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">

                {(["speaker", "location", "topic"] as const).map((key) => (

                  <label key={key} className="space-y-1">

                    <span className="block text-[10px] uppercase tracking-wide text-gray-400 capitalize">{key}</span>

                    <input

                      value={lowerThird[key]}

                      onChange={(e) => setLowerThird((v) => resolveLowerThird({ ...v, [key]: e.target.value }))}

                      className="w-full rounded-md border border-gray-300 px-2 py-1.5 text-xs"

                      placeholder={key === "speaker" ? "Amina Mwangi" : key === "location" ? "Kilimanjaro" : "Summit story"}

                    />

                  </label>

                ))}

              </div>

            </div>

            <div className="rounded-lg border p-3 space-y-2">

              <div className="flex items-center justify-between">

                <span className="text-[11px] uppercase tracking-wide text-gray-400 font-semibold">Clip length</span>

                <span className="text-xs font-mono text-gray-600">{clipLength}s</span>

              </div>

              <input type="range" min={5} max={180} step={1} value={clipLength} onChange={(e) => setClipLength(parseInt(e.target.value))} className="w-full accent-purple-600" />
              <div className="flex flex-wrap gap-1.5">
                {[15, 30, 45, 60].map((n) => (
                  <button key={n} type="button" onClick={() => setClipLength(n)} className={`rounded border px-2 py-1 text-[11px] ${clipLength===n?"border-purple-400 bg-purple-50 text-purple-700":"text-gray-600 hover:bg-gray-50"}`}>{n}s</button>
                ))}
                <span className="self-center text-[11px] text-gray-400">Recommended: 15-30s Reels/TikTok. YouTube Shorts must be 60s or less.</span>
              </div>

              <button type="button" onClick={() => fitShorts(knownDuration)} className="rounded border px-2 py-1 text-[11px] text-gray-600 hover:bg-gray-50">Auto-fit to master ({knownDuration.toFixed(0)}s)</button>
              {clipLength > 60 && <p className="text-[11px] text-amber-700">Clip length is over 60s: not eligible for YouTube Shorts (Instagram/Facebook Reels and TikTok may allow longer, but shorter performs better).</p>}

              {sourceMode === "history" && selectedVideo?.video_r2_key && (

                <button type="button" onClick={fitToBeats} className="rounded border px-2 py-1 text-[11px] text-gray-600 hover:bg-gray-50"> Beat-sync starts</button>

              )}

              {sourceMode === "device" && (

                <p className="flex items-center gap-1.5 text-[11px] text-gray-400">Beat-sync unavailable <InfoTip text="Uploaded device files cannot be beat-synced." label="Beat-sync" /></p>

              )}

            </div>

            <div className="overflow-x-auto rounded-lg border">

              <table className="min-w-full text-xs sm:text-sm">

                <thead className="bg-gray-50 text-[10px] uppercase tracking-wide text-gray-500">

                  <tr><th className="px-2 py-2 text-left">Part</th><th className="px-2 py-2 text-left">Phase</th><th className="px-2 py-2 text-right">Start t (s)</th></tr>

                </thead>

                <tbody className="divide-y">

                  {[0, 1, 2].map((i) => (

                    <tr key={i} className={i % 2 ? "bg-gray-50/40" : "bg-white"}>

                      <td className="px-2 py-2 font-mono font-semibold text-purple-600">S{i + 1}</td>

                      <td className="px-2 py-2"><input value={phases[i]} onChange={(e) => setPhases((p) => p.map((x, j) => j === i ? e.target.value : x))} className="w-full rounded border border-gray-200 px-2 py-1" /></td>

                      <td className="px-2 py-2 text-right">
                        <input
                          type="number"
                          min={0}
                          max={knownDuration > 0 ? Math.max(0, knownDuration - clipLength) : undefined}
                          value={starts[i]}
                          onChange={(e) => {
                            const raw = parseFloat(e.target.value);
                            const maxStart = knownDuration > 0
                              ? Math.max(0, knownDuration - clipLength)
                              : Number.MAX_SAFE_INTEGER;
                            const value = Number.isFinite(raw)
                              ? Math.min(Math.max(raw, 0), maxStart)
                              : 0;
                            setStarts((s) => s.map((x, j) => (j === i ? value : x)));
                          }}
                          className="w-20 rounded border border-gray-200 px-2 py-1 text-right font-mono"
                        />
                      </td>

                    </tr>

                  ))}

                </tbody>

              </table>

            </div>

            <div className="space-y-1.5">

              <div className="text-[11px] uppercase tracking-wide text-gray-400 font-semibold">Timeline <InfoTip text="Start and length of each Reel / Short." label="Timeline" /></div>

              <div className="relative h-14 overflow-hidden rounded-lg border bg-gray-50">

                {starts.map((s, i) => (

                  <div key={i} className={`absolute inset-y-1 rounded ${segColor[i]}`} style={{ left: knownDuration ? `${Math.min(95, (s / knownDuration) * 100)}%` : `${i * 33}%`, width: knownDuration ? `${Math.max(6, (clipLength / knownDuration) * 100)}%` : "30%" }}>

                    <span className="absolute inset-0 flex items-center justify-center text-[10px] font-mono font-semibold text-gray-700">S{i + 1}</span>

                  </div>

                ))}

              </div>

              <p className="flex items-center gap-1.5 text-[11px] text-gray-400 font-mono">Hook in first 5s <InfoTip text={<>A vertical hook runs up the right edge of each 9:16 Reel/Short for the first 5s (sized to fit). Master: 0s - {knownDuration.toFixed(0)}s.</>} label="Hook banner" /></p>
              <p className="text-[11px] text-amber-700">Note: vertical/feed crops use the selected focal point. Keep faces/subject near that area and leave safe room for platform UI (bottom captions/buttons, right-side icons).</p>

            </div>

          </section>



          <section className="rounded-xl border bg-white p-4 sm:p-5 shadow-sm space-y-3">

            <div className="flex items-center justify-between gap-2 border-b pb-2">

              <h2 className="text-base sm:text-lg font-semibold">Files <InfoTip text={`${fileCount}+ files uploaded to storage (master, thumbnail, 3 vertical shorts, selected feed exports).`} label="Package files" /></h2>

            </div>



            <div className="rounded-lg border p-3 space-y-2">

              <div className="text-[11px] uppercase tracking-wide text-gray-400 font-semibold">Master export options</div>

              <div>
                <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-gray-600">
                  Export quality <InfoTip text="Higher quality means a larger file and slower render, but sharper uploads." label="Export quality" focusable={false} />
                </div>
                <div className="grid grid-cols-2 gap-2 min-[1367px]:grid-cols-4">
                  {QUALITY_MODES.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setExportQuality(m.id)}
                      aria-pressed={exportQuality === m.id}
                      className={`min-w-0 rounded-md border px-2 py-2 text-xs font-medium transition ${
                        exportQuality === m.id
                          ? "border-blue-600 bg-blue-600 text-white"
                          : "border-gray-200 bg-white text-gray-700 hover:bg-gray-50"
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-gray-600">Export resolution <InfoTip text="Source keeps the master size. 4K upscales but cannot add real detail." label="Export resolution" focusable={false} /></span>
                  <select value={exportResolution} onChange={(e) => setExportResolution(e.target.value)} className="w-full rounded-md border border-gray-300 px-2 py-2 text-sm">
                    <option value="source">Source</option>
                    <option value="1080p">1080p</option>
                    <option value="2k">2K</option>
                    <option value="4k">4K</option>
                  </select>
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-gray-600">Frame rate <InfoTip text="60fps duplicates frames when the source is lower; it cannot add real motion detail." label="Frame rate" focusable={false} /></span>
                  <select value={exportFps} onChange={(e) => setExportFps(e.target.value)} className="w-full rounded-md border border-gray-300 px-2 py-2 text-sm">
                    <option value="source">Source</option>
                    <option value="30">30fps</option>
                    <option value="60">60fps</option>
                  </select>
                </label>
              </div>

              {sourceMeta && Math.min(sourceMeta.width, sourceMeta.height) < 1080 && (
                <p className="rounded-md bg-amber-50 border border-amber-200 p-2 text-xs text-amber-800">
                  Source is {sourceMeta.width}{sourceMeta.height}. Upscaling will not create real detail  start with 1080p or better footage for sharp uploads.
                </p>
              )}
              {sourceMeta && exportResolution === "4k" && Math.max(sourceMeta.width, sourceMeta.height) < 3840 && (
                <p className="rounded-md bg-red-50 border border-red-200 p-2 text-xs text-red-800">
                  This source is below 4K. Choosing 4K only enlarges the image and increases file size.
                </p>
              )}

              <label className="flex items-start gap-2 text-sm text-gray-700 cursor-pointer select-none">

                <input type="checkbox" checked={loudnorm} onChange={(e) => setLoudnorm(e.target.checked)} className="mt-0.5" />

                <span className="font-medium">Normalize loudness <InfoTip text="Balances audio for social playback (-16 LUFS). Recommended for Reels/Shorts/TikTok/feed." label="Normalize loudness" focusable={false} /></span>

              </label>
              <p className="text-[11px] text-gray-500">For Reels/Shorts/TikTok: 1080x1920 (9:16), 30fps, High/Social quality, loudness on, 15-45s (60s max for YouTube Shorts). For IG/FB feed: 4:5 or 1:1. For Facebook/YouTube landscape: 16:9 + 1280x720 thumbnail.</p>

              <label className="flex items-start gap-2 text-sm text-gray-700 cursor-pointer select-none">

                <input type="checkbox" checked={upscale2k} onChange={(e) => setUpscale2k(e.target.checked)} className="mt-0.5" />

                <span className="font-medium">Master 2K upscale <InfoTip text="Exports the master at a 2K resolution matched to its aspect ratio (e.g. 25601440 for 16:9). Slower to process." label="2K upscale" focusable={false} /></span>

              </label>

            </div>

            <div className="overflow-x-auto rounded-lg border">

              <table className="min-w-full text-xs sm:text-sm">

                <thead className="bg-gray-50 text-[10px] uppercase tracking-wide text-gray-500">

                  <tr><th className="px-2 py-2 text-left">#</th><th className="px-2 py-2 text-left">File</th><th className="px-2 py-2 text-left hidden sm:table-cell">Formula</th><th className="px-2 py-2 text-right">Spec</th></tr>

                </thead>

                <tbody className="divide-y">

                  <tr className="bg-white"><td className="px-2 py-2 font-mono text-gray-400">1</td><td className="px-2 py-2 font-medium">master_video.mp4</td><td className="px-2 py-2 font-mono text-gray-500 hidden sm:table-cell">Master export <InfoTip text="Optional 2K upscale and loudness normalization." label="Master export" /></td><td className="px-2 py-2 text-right font-mono">{upscale2k ? "2K (aspect-matched)" : "Source resolution"}</td></tr>

                  <tr className="bg-gray-50/40"><td className="px-2 py-2 font-mono text-gray-400">2</td><td className="px-2 py-2 font-medium">youtube_thumbnail.jpg</td><td className="px-2 py-2 font-mono text-gray-500 hidden sm:table-cell">Sharpest frame + hook <InfoTip text="Sharpest frame + readability gradient + hook." label="Thumbnail formula" /></td><td className="px-2 py-2 text-right font-mono">1280720</td></tr>

                  {[0, 1, 2].map((i) => (

                    <tr key={i} className={i % 2 ? "bg-gray-50/40" : "bg-white"}>

                      <td className="px-2 py-2 font-mono text-gray-400">{i + 3}</td>

                      <td className="px-2 py-2 font-medium">short_part_{i + 1}_9x16.mp4</td>

                      <td className="px-2 py-2 font-mono text-gray-500 hidden sm:table-cell">Crop at start <InfoTip text={`From ${starts[i]}s for ${clipLength}s.`} label="Crop" /></td>

                      <td className="px-2 py-2 text-right font-mono">10801920</td>

                    </tr>

                  ))}

                </tbody>

              </table>

            </div>

          </section>

        </div>

      </div>



      {/* Publish */}

      <section className="rounded-xl border bg-white p-4 sm:p-5 shadow-sm space-y-4">

        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 border-b pb-2">

          <h2 className="text-base sm:text-lg font-semibold">Ready <InfoTip text={`Master, hook and Reels / Shorts are set. Master: ${sourceReady ? "set" : "missing"}  Hook: ${hookWords.trim() ? "set" : "missing"}  Vertical clips: 3.`} label="Package readiness" /></h2>

        </div>

        {error && <p className="rounded-md bg-red-50 border border-red-100 p-2 text-sm text-red-700">{error}</p>}

        <div className="flex flex-wrap items-center gap-3">

          <button onClick={publish} disabled={processing || !sourceReady || !hookWords.trim()} className="inline-flex items-center gap-1.5 rounded-md bg-purple-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-purple-700 disabled:opacity-50 disabled:cursor-not-allowed">

            {processing ? <>Packaging... <InfoTip text={`Rendering ${fileCount} files with FFmpeg + Pillow.`} label="Packaging" focusable={false} /></> : " Publish Package"}

          </button>

          <InfoTip text="Thumbnail + 3 vertical 9:16 clips (Reels/Shorts/Stories/TikTok) + selected feed exports, uploaded to R2." label="Packaging steps" />

        </div>

        {processing && <p className="flex items-center gap-1.5 text-xs text-amber-600 font-mono">Rendering... <InfoTip text="Long masters take proportionally longer." label="Rendering" /></p>}
        {processing && (
          <div className="mt-3 rounded-lg border bg-white p-3">
            <PartProgress
              active={processing}
              activeIndex={activePart}
              parts={["Thumbnail", "Reel 1", "Reel 2", "Reel 3", "Master upload"]}
            />
          </div>
        )}



        {result && (

          <div className="rounded-lg bg-green-50 border border-green-200 p-4 space-y-4">

            <div className="flex items-center justify-between gap-2 flex-wrap">

              <p className="text-sm font-semibold text-green-800">Package ready to post (IG / Facebook / YouTube / TikTok)</p>

              <span className="text-xs font-mono text-green-700 bg-green-100 px-2 py-0.5 rounded">pkg={result.package_id.slice(0, 8)}  T={result.duration_seconds ? `${result.duration_seconds.toFixed(0)}s` : ""}</span>

            </div>



            <div className="grid gap-4 min-[1367px]:grid-cols-3">

              <div className="space-y-2">

                <div className="text-[11px] uppercase tracking-wide text-gray-500 font-semibold">YouTube thumbnail</div>

                <Image
                  src={result.thumbnail_url}
                  alt="Final YouTube thumbnail"
                  width={result.thumbnail.width}
                  height={result.thumbnail.height}
                  loading="lazy"
                  decoding="async"
                  className="aspect-video w-full rounded-lg border shadow-sm object-contain bg-gray-100"
                  sizes="(max-width: 768px) 100vw, 50vw"
                />

                <p className="text-[11px] font-mono text-gray-500">

                  {result.thumbnail.width}{result.thumbnail.height}  hook: {result.thumbnail.hook_words.join(" / ")}

                </p>

                <a href={result.thumbnail_url} download="youtube_thumbnail.jpg" className="inline-block rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700">Download thumbnail JPG</a>

              </div>

              <div className="space-y-2 min-[1367px]:col-span-2">

                <div className="text-[11px] uppercase tracking-wide text-gray-500 font-semibold">Master film</div>

                <video controls preload="metadata" src={result.master_url} className="mx-auto block max-h-[70vh] max-w-full rounded-lg bg-transparent" />

                <p className="text-[11px] font-mono text-gray-500">

                  {result.master?.width && result.master?.height

                    ? `${result.master.width}${result.master.height}`

                    : upscale2k ? "2K (aspect-matched)" : "Source resolution"}

                </p>

                <div className="flex flex-wrap items-center gap-2">
                  <a href={result.master_url} download={result.master?.r2_key?.split("/").pop() || "master_video.mp4"} className="inline-block rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700">Download master MP4</a>
                  <Link href={`/animated-captions?video_url=${encodeURIComponent(result.master_url)}`} className="inline-block rounded-md border border-purple-300 px-3 py-1.5 text-xs font-medium text-purple-700 hover:bg-purple-50">Add captions / subtitles</Link>
                  {result.master?.r2_key && (
                    <Link href={`/cut?tab=video&key=${encodeURIComponent(result.master.r2_key)}`} className="inline-block rounded-md border border-blue-300 px-3 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-50">Cut segment</Link>
                  )}
                </div>

              </div>

            </div>



            <div className="space-y-2">

              <div className="text-[11px] uppercase tracking-wide text-gray-500 font-semibold">Vertical 9:16 (Reels / Stories / Shorts / TikTok)</div>

              <div className="grid gap-4 sm:grid-cols-3">

                {result.shorts.map((s) => (

                  <div key={s.part} className="rounded-lg border bg-white p-2 space-y-2">

                    <div className="flex items-center justify-between text-[11px] font-mono text-gray-500">

                      <span>PART {s.part}  {phases[s.part - 1]}</span>

                      <span>t={s.start_sec}s +{s.length_sec}s  {s.aspect_ratio}</span>

                    </div>

                    <video controls preload="metadata" src={s.url} style={{ aspectRatio: "9 / 16" }} className="mx-auto block max-h-[70vh] max-w-full rounded-lg bg-transparent" />

                    <div className="flex flex-wrap gap-2">
                      <a href={s.url} download={`short_part_${s.part}_9x16.mp4`} className="inline-block rounded-md border border-gray-300 px-2.5 py-1 text-[11px] text-gray-700 hover:bg-gray-100">Download Reel {s.part}</a>
                      <Link href={`/animated-captions?video_url=${encodeURIComponent(s.url)}`} className="inline-block rounded-md border border-purple-300 px-2.5 py-1 text-[11px] text-purple-700 hover:bg-purple-50">Add captions</Link>
                    </div>

                  </div>

                ))}

              </div>

            </div>

            {result.feed_variants && result.feed_variants.length > 0 && (
              <div className="space-y-2">
                <div className="text-[11px] uppercase tracking-wide text-gray-500 font-semibold">Feed / landscape posts (cropped)</div>
                <div className="grid gap-4 sm:grid-cols-2">
                  {result.feed_variants.map((f) => (
                    <div key={f.kind} className="rounded-lg border bg-white p-2 space-y-2">
                      <div className="flex items-center justify-between text-[11px] font-mono text-gray-500">
                        <span>{f.kind === "feed_4x5" ? "Feed 4:5 portrait (IG/FB)" : f.kind === "feed_1x1" ? "Feed 1:1 square (IG/FB)" : "Feed 16:9 landscape (FB/YouTube)"}</span>
                        <span>{f.width}x{f.height} | {f.aspect_ratio}</span>
                      </div>
                      <video controls preload="metadata" src={f.url} style={{ aspectRatio: f.aspect_ratio === "4:5" ? "4 / 5" : "1 / 1" }} className="mx-auto block max-h-[60vh] max-w-full rounded-lg bg-transparent" />
                      <div className="flex flex-wrap gap-2">
                        <a href={f.url} download={`feed_${f.kind}.mp4`} className="inline-block rounded-md border border-gray-300 px-2.5 py-1 text-[11px] text-gray-700 hover:bg-gray-100">Download</a>
                        <Link href={`/animated-captions?video_url=${encodeURIComponent(f.url)}`} className="inline-block rounded-md border border-purple-300 px-2.5 py-1 text-[11px] text-purple-700 hover:bg-purple-50">Add captions</Link>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

          </div>

        )}

      </section>

    </div>

  );

}

export default function PublishPackagePage() {
  return <RequireAuth><Suspense fallback={<div className="p-6 text-sm text-gray-500">Loading</div>}><PublishPackagePageInner /></Suspense></RequireAuth>;
}
