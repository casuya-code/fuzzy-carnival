/* eslint-disable @next/next/no-img-element */
"use client";

import RequireAuth from "@/components/RequireAuth";
import DropZone from "@/components/DropZone";
import InfoTip from "@/components/InfoTip";
import Link from "next/link";
import ProgressBar from "@/components/ProgressBar";
import {
  clearTokenIfAuthError,
  isMediaQualityJob,
  processMediaQuality,
  waitForMediaQualityJob,
  type MediaQualityKind,
  type MediaQualityMode,
  type MediaQualityResult,
} from "@/lib/api";
import {
  addDeliverable,
  loadDeliverables,
  loadVideoHistory,
  type DeliverableItem,
  type VideoHistoryItem,
} from "@/lib/history";
import {
  applyImagePreset,
  applyVideoPreset,
  defaultImageSettings,
  defaultVideoSettings,
  imageQualityRequest,
  videoQualityRequest,
  IMAGE_QUALITY_PRESETS,
  VIDEO_QUALITY_PRESETS,
  type ImageQualitySettings,
  type VideoQualitySettings,
} from "@/lib/mediaQuality";
import { createObjectUrlRegistry } from "@/lib/objectUrls";
import { downloadUrl } from "@/lib/download";
import { QUALITY_MODES } from "@/lib/qualityPresets";
import {
  analyzeImage,
  analyzeVideo,
  describeIssues,
  recommendImageSettings,
  recommendVideoSettings,
} from "@/lib/mediaQualityAuto";
import { useEffect, useRef, useState } from "react";

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"];
const VIDEO_TYPES = ["video/mp4", "video/quicktime", "video/webm"];
const MAX_IMAGE_MB = 25;

const PRESET_LABEL: Record<string, string> = {
  natural: "Natural — everyday photos",
  portrait: "Portrait — faces and skin tones",
  text: "Text — screenshots and captions",
  social: "Social — balanced feed video",
  "low-light": "Low-light — reduce noise and lift detail",
  screen: "Screen — keep text crisp",
  animation: "Animation — protect flat colours",
  "old-shaky": "Old & shaky — steady and restore",
};

function Toggle({
  label,
  checked,
  onChange,
  title,
}: {
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  title?: string;
}) {
  return (
    <label className="flex items-center gap-2 text-sm text-gray-700" title={title}>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
      />
      <span>{label}</span>
    </label>
  );
}

function Slider({
  label,
  value,
  min,
  max,
  step,
  onChange,
  format,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
  format?: (value: number) => string;
}) {
  return (
    <label className="block">
      <span className="mb-1 flex items-center justify-between text-xs font-medium text-gray-600">
        <span>{label}</span>
        <span className="font-mono text-gray-500">{format ? format(value) : value}</span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-blue-600"
      />
    </label>
  );
}

function ModePicker({
  value,
  onChange,
}: {
  value: MediaQualityMode;
  onChange: (value: MediaQualityMode) => void;
}) {
  return (
    <div>
      <div className="mb-1 text-xs font-medium text-gray-600">Engine</div>
      <div className="grid grid-cols-2 gap-2 rounded-lg border bg-gray-50 p-1" role="group" aria-label="Quality engine">
        {(["fast", "pro"] as const).map((mode) => (
          <button
            key={mode}
            type="button"
            onClick={() => onChange(mode)}
            aria-pressed={value === mode}
            className={`flex items-center justify-center rounded-md px-3 py-1.5 text-sm font-medium transition ${
              value === mode ? "bg-white text-blue-700 shadow-sm" : "text-gray-500 hover:text-gray-700"
            }`}
          >
            {mode === "fast" ? "Fast" : "Pro (optional)"}
          </button>
        ))}
      </div>
      {value === "pro" && (
        <p className="mt-1 text-xs text-amber-700">
          Pro needs AI weights installed on the server. If they are missing, processing continues with the Fast engine.
        </p>
      )}
    </div>
  );
}

function ImproveQualityPageInner() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [tab, setTab] = useState<MediaQualityKind>("image");
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState("");
  const [videoHistory, setVideoHistory] = useState<VideoHistoryItem[]>([]);
  const [savedVideoUrl, setSavedVideoUrl] = useState("");
  const [topic, setTopic] = useState("Untitled");
  const [language, setLanguage] = useState("en");
  const [imageSettings, setImageSettings] = useState<ImageQualitySettings>(defaultImageSettings);
  const [videoSettings, setVideoSettings] = useState<VideoQualitySettings>(defaultVideoSettings);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState("");
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<MediaQualityResult | null>(null);
  const [autoBusy, setAutoBusy] = useState(false);
  const [autoNote, setAutoNote] = useState<string | null>(null);
  const [recent, setRecent] = useState<DeliverableItem[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const urlsRef = useRef(createObjectUrlRegistry());

  useEffect(() => {
    const urls = urlsRef.current;
    const abort = abortRef.current;
    setVideoHistory(loadVideoHistory());
    setRecent(loadDeliverables().filter((item) => item.kind === "quality"));
    return () => {
      urls.revokeAll();
      abort?.abort();
    };
  }, []);

  const currentFile = tab === "image" ? imageFile : videoFile;
  const savedKey = videoHistory.find((item) => item.video_url === savedVideoUrl)?.video_r2_key || null;
  const canProcess = tab === "image" ? Boolean(imageFile) : Boolean(videoFile || savedKey);

  const setImageValue = <K extends keyof ImageQualitySettings>(
    key: K,
    value: ImageQualitySettings[K],
  ) => setImageSettings((prev) => ({ ...prev, [key]: value }));

  const setVideoValue = <K extends keyof VideoQualitySettings>(
    key: K,
    value: VideoQualitySettings[K],
  ) => setVideoSettings((prev) => ({ ...prev, [key]: value }));

  const clearPreview = () => {
    if (previewUrl.startsWith("blob:")) urlsRef.current.revoke(previewUrl);
    setPreviewUrl("");
  };

  const switchTab = (next: MediaQualityKind) => {
    if (next === tab || busy) return;
    clearPreview();
    setError(null);
    setResult(null);
    setAutoNote(null);
    setTab(next);
  };

  const pickFile = (file: File | null) => {
    if (!file) return;
    const allowed = tab === "image" ? IMAGE_TYPES : VIDEO_TYPES;
    if (!allowed.includes(file.type)) {
      setError(
        tab === "image"
          ? "Choose a PNG, JPG or WebP image."
          : "Choose an MP4, MOV or WebM video.",
      );
      return;
    }
    if (tab === "image" && file.size > MAX_IMAGE_MB * 1024 * 1024) {
      setError(`Image must be ${MAX_IMAGE_MB} MB or smaller.`);
      return;
    }
    setError(null);
    setResult(null);
    setAutoNote(null);
    clearPreview();
    const url = urlsRef.current.create(file);
    setPreviewUrl(url);
    if (tab === "image") {
      setImageFile(file);
    } else {
      setVideoFile(file);
      setSavedVideoUrl("");
    }
  };

  const handleProcess = async () => {
    if (!canProcess) {
      setError(tab === "image" ? "Choose an image first." : "Choose a video or a saved file first.");
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setError(null);
    setResult(null);
    setStage("Starting");
    setProgress(2);
    try {
      const payload = tab === "image"
        ? imageQualityRequest(imageSettings, imageFile as File, topic, language)
        : videoQualityRequest(videoSettings, videoFile, savedKey, topic, language);
      const response = await processMediaQuality(tab, payload);
      let finalResult: MediaQualityResult;
      if (isMediaQualityJob(response)) {
        setStage("Queued");
        setProgress(5);
        const done = await waitForMediaQualityJob(response.status_url, {
          signal: controller.signal,
          onProgress: (status) => {
            setStage(status.stage || status.status);
            setProgress(Math.round(status.progress));
          },
        });
        if (!done.result) throw new Error("The job finished without a result");
        finalResult = done.result;
      } else {
        finalResult = response as MediaQualityResult;
      }
      setStage("Done");
      setProgress(100);
      setResult(finalResult);
      setRecent(
        addDeliverable({
          kind: "quality",
          title: `${tab === "image" ? "Image" : "Video"} · ${tab === "image" ? imageSettings.preset : videoSettings.preset}`,
          url: finalResult.url,
          r2_key: finalResult.r2_key,
          meta: {
            mode: finalResult.mode,
            engine_used: finalResult.engine_used,
            steps: finalResult.steps,
            effective_factor: finalResult.effective_factor,
            export_preset: finalResult.export_preset,
            output_width: finalResult.output_width,
            output_height: finalResult.output_height,
            fallback_reason: finalResult.fallback_reason,
          },
        }),
      );
    } catch (e) {
      clearTokenIfAuthError(e);
      if ((e as Error)?.name === "AbortError") {
        setStage("Cancelled");
        return;
      }
      const msg = (e as Error)?.message || "Could not improve this file.";
      const isNetwork = e instanceof TypeError && /failed to fetch|networkerror|load failed/i.test(msg);
      setError(
        isNetwork
          ? "Could not reach the backend. Check that the API is running, then retry. For large videos, enable “Run in background”."
          : msg,
      );
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  };

  const handleCancel = () => {
    abortRef.current?.abort();
    setStage("Cancelling…");
  };

  const handleAutoDetect = async () => {
    const file = tab === "image" ? imageFile : videoFile;
    if (!file) {
      setError(tab === "image" ? "Choose an image first." : "Choose a video first.");
      return;
    }
    setAutoBusy(true);
    setAutoNote(null);
    setError(null);
    try {
      const analysis = tab === "image"
        ? await analyzeImage(file)
        : await analyzeVideo(file);
      if (tab === "image") {
        const suggested = recommendImageSettings(analysis);
        setImageSettings((prev) => ({ ...prev, ...suggested }));
        const parts: string[] = [];
        if (suggested.denoise) parts.push(`Denoise ${suggested.denoise_strength}/20`);
        if (suggested.sharpen) parts.push(`Sharpen ${suggested.sharpen_amount}/3`);
        if (suggested.upscale) parts.push(`Upscale ${suggested.upscale_factor}×`);
        if (suggested.color_correct) parts.push(`Contrast ${suggested.clip_limit}/5`);
        setAutoNote(
          `${describeIssues(analysis)} Suggested ${parts.join(" · ") || "a light touch"}. Fine-tune if you like.`,
        );
      } else {
        const suggested = recommendVideoSettings(analysis);
        setVideoSettings((prev) => ({ ...prev, ...suggested }));
        const parts: string[] = [];
        if (suggested.denoise) parts.push(`Denoise ${Math.round((suggested.denoise_strength ?? 0) * 100)}%`);
        if (suggested.sharpen) parts.push(`Sharpen ${suggested.sharpen_amount}/2`);
        if (suggested.upscale) parts.push(`Upscale ${suggested.upscale_factor}×`);
        if (suggested.color_correct) parts.push(`Colour ${Math.round((suggested.color_strength ?? 0) * 100)}%`);
        setAutoNote(
          `${describeIssues(analysis)} Suggested ${parts.join(" · ") || "a light touch"}. Fine-tune if you like.`,
        );
      }
    } catch (e) {
      setError((e as Error)?.message || "Could not analyse this file.");
    } finally {
      setAutoBusy(false);
    }
  };

  const resultName = result?.r2_key?.split("/").pop() || `quality.${tab === "image" ? "png" : "mp4"}`;
  const showImage = tab === "image" && (previewUrl || (result && result.kind === "image"));
  const shownImage = result?.kind === "image" ? result.url : previewUrl;
  const shownVideo = result?.kind === "video" ? result.url : previewUrl;
  const savedVideo = videoHistory.find((item) => item.video_url === savedVideoUrl);

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 px-4 py-8">
      <div>
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">✨ Improve Quality</h1>
        <p className="mt-2 max-w-2xl text-sm sm:text-base text-gray-600">
          Clean up a photo or video in one place. Denoise, sharpen, upscale and correct colour in a predictable order.
          <InfoTip
            label="Improve Quality details"
            text="Fast mode works with the tools already installed. Pro mode uses AI upscaling when the server has been configured for it."
          />
        </p>
        <a href="/quality-guide" className="mt-2 inline-flex text-sm font-medium text-blue-600 hover:underline">
          Quality Guide →
        </a>
      </div>

      <div className="grid grid-cols-2 gap-2 border-b border-gray-200" role="tablist" aria-label="Media type">
        {(["image", "video"] as const).map((kind) => (
          <button
            key={kind}
            type="button"
            role="tab"
            aria-selected={tab === kind}
            onClick={() => switchTab(kind)}
            disabled={busy}
            className={`flex items-center justify-center gap-2 border-b-2 px-4 py-2.5 text-sm font-semibold transition ${
              tab === kind
                ? "border-blue-600 text-blue-700"
                : "border-transparent text-gray-500 hover:text-gray-700"
            } disabled:opacity-50`}
          >
            {kind === "image" ? "🖼️ Image" : "🎬 Video"}
          </button>
        ))}
      </div>

      <div className="grid gap-6 min-[1367px]:grid-cols-2" role="tabpanel" aria-label={`${tab} quality settings`}>
        <section className="space-y-4 rounded-xl border bg-white p-4 shadow-sm sm:p-5">
          <h2 className="text-lg font-semibold text-gray-900">1. Choose {tab === "image" ? "an image" : "a video"}</h2>
          <DropZone
            accept={tab === "image" ? IMAGE_TYPES.join(",") : VIDEO_TYPES.join(",")}
            label={(tab==='image'?imageFile:videoFile) ? `Selected: ${(tab==='image'?imageFile:videoFile)!.name}` : `Drop ${tab === "image" ? "an image" : "a video"} here`}
            hint={tab === "image" ? "PNG, JPG or WebP. Click to browse." : "MP4, MOV or WebM. Click to browse."}
            rejectMessage={
              tab === "image"
                ? "Choose a PNG, JPG or WebP image."
                : "Choose an MP4, MOV or WebM video."
            }
            disabled={busy}
            onActivate={() => fileInputRef.current?.click()}
            onFiles={(files) => pickFile(files[0] ?? null)}
          >
            <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
              <label className={`inline-flex cursor-pointer items-center rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 transition hover:bg-gray-50 ${busy ? "pointer-events-none opacity-60" : ""}`}>
                Browse files
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={tab === "image" ? IMAGE_TYPES.join(",") : VIDEO_TYPES.join(",")}
                  onChange={(e) => {
                    pickFile(e.target.files?.[0] || null);
                    e.target.value = "";
                  }}
                  className="hidden"
                  aria-label={tab === "image" ? "Upload image" : "Upload video"}
                  disabled={busy}
                />
              </label>
              {(tab==='image'?imageFile:videoFile) && (
                <button type="button" onClick={() => pickFile(null)} disabled={busy} className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-60">
                  Clear
                </button>
              )}
            </div>
          </DropZone>

          {tab === "video" && videoHistory.length > 0 && (
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-gray-600">Or use a saved video</span>
              <select
                value={savedVideoUrl}
                onChange={(e) => {
                  setSavedVideoUrl(e.target.value);
                  setVideoFile(null);
                  setResult(null);
                  clearPreview();
                }}
                disabled={busy}
                className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm"
              >
                <option value="">Upload a new file instead</option>
                {videoHistory.map((item, index) => (
                  <option key={`${item.video_url}_${index}`} value={item.video_url}>
                    {item.topic || `Saved video ${index + 1}`}
                  </option>
                ))}
              </select>
            </label>
          )}

          <div className="relative flex h-56 items-center justify-center overflow-hidden rounded-lg bg-gray-100">
            {showImage && shownImage ? (
              <img src={shownImage} alt="Selected or improved image" className="h-full w-full object-contain" />
            ) : tab === "video" ? (
              (result?.kind === "video" || previewUrl || savedVideo) ? (
                <video
                  src={shownVideo || savedVideo?.video_url}
                  controls
                  preload="metadata"
                  className="h-full w-full bg-transparent object-contain"
                />
              ) : (
                <span className="text-sm text-gray-400">Your video preview appears here</span>
              )
            ) : (
              <span className="text-sm text-gray-400">Your image preview appears here</span>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-gray-600">Topic (for saved files)</span>
              <input
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-gray-600">Language</span>
              <select
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
                className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm"
              >
                <option value="en">English</option>
                <option value="sw">Swahili</option>
              </select>
            </label>
          </div>
        </section>

        <section className="space-y-4 rounded-xl border bg-white p-4 shadow-sm sm:p-5">
          <h2 className="text-lg font-semibold text-gray-900">2. Tune the result</h2>

          <ModePicker
            value={tab === "image" ? imageSettings.mode : videoSettings.mode}
            onChange={(mode) => tab === "image" ? setImageValue("mode", mode) : setVideoValue("mode", mode)}
          />

          {tab === "video" && (
            <div>
              <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-gray-600">
                Export quality <InfoTip text="Higher quality makes a larger MP4 but keeps more detail after social upload." label="Export quality" />
              </div>
              <div className="grid grid-cols-2 gap-2 min-[1367px]:grid-cols-4">
                {QUALITY_MODES.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setVideoValue("export_quality", m.id)}
                    aria-pressed={videoSettings.export_quality === m.id}
                    className={`min-w-0 rounded-lg border px-2 py-2 text-xs font-medium transition ${
                      videoSettings.export_quality === m.id
                        ? "border-blue-600 bg-blue-600 text-white"
                        : "border-gray-200 bg-white text-gray-700 hover:bg-gray-50"
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="flex items-end gap-2">
            <label className="block flex-1">
              <span className="mb-1 block text-xs font-medium text-gray-600">Preset</span>
              <select
                value={tab === "image" ? imageSettings.preset : videoSettings.preset}
                onChange={(e) =>
                  tab === "image"
                    ? setImageSettings((prev) => applyImagePreset(prev, e.target.value))
                    : setVideoSettings((prev) => applyVideoPreset(prev, e.target.value))
                }
                className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm"
              >
                {Object.keys(tab === "image" ? IMAGE_QUALITY_PRESETS : VIDEO_QUALITY_PRESETS).map((name) => (
                  <option key={name} value={name}>
                    {PRESET_LABEL[name] || name}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              onClick={handleAutoDetect}
              disabled={autoBusy || !(tab === "image" ? imageFile : videoFile)}
              title="Analyse the file and set all sliders to suggested values"
              className="shrink-0 rounded-lg border border-blue-600 bg-blue-50 px-3 py-2 text-sm font-semibold text-blue-700 transition hover:bg-blue-100 disabled:cursor-not-allowed disabled:border-gray-300 disabled:bg-gray-50 disabled:text-gray-400"
            >
              {autoBusy ? "Analysing…" : "✨ Auto-detect"}
            </button>
          </div>
          {autoNote && (
            <p className="rounded-lg bg-green-50 px-3 py-2 text-xs text-green-800">{autoNote}</p>
          )}

          {tab === "image" ? (
            <div className="space-y-4">
              <Toggle label="Denoise" checked={imageSettings.denoise} onChange={(v) => setImageValue("denoise", v)} />
              {imageSettings.denoise && (
                <Slider
                  label="Denoise strength"
                  value={imageSettings.denoise_strength}
                  min={1}
                  max={20}
                  step={1}
                  onChange={(v) => setImageValue("denoise_strength", v)}
                />
              )}
              <Toggle label="Sharpen / deblur" checked={imageSettings.sharpen} onChange={(v) => setImageValue("sharpen", v)} />
              {imageSettings.sharpen && (
                <Slider
                  label="Sharpen amount"
                  value={imageSettings.sharpen_amount}
                  min={0}
                  max={3}
                  step={0.1}
                  onChange={(v) => setImageValue("sharpen_amount", v)}
                />
              )}
              <Toggle label="Upscale" checked={imageSettings.upscale} onChange={(v) => setImageValue("upscale", v)} />
              {imageSettings.upscale && (
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-gray-600">Upscale factor</span>
                  <select
                    value={imageSettings.upscale_factor}
                    onChange={(e) => setImageValue("upscale_factor", Number(e.target.value))}
                    className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm"
                  >
                    {[1, 2, 4].map((factor) => (
                      <option key={factor} value={factor}>{factor}×</option>
                    ))}
                  </select>
                </label>
              )}
              <Toggle label="Colour correct" checked={imageSettings.color_correct} onChange={(v) => setImageValue("color_correct", v)} />
              {imageSettings.color_correct && (
                <>
                  <Slider
                    label="Contrast boost"
                    value={imageSettings.clip_limit}
                    min={0}
                    max={5}
                    step={0.1}
                    onChange={(v) => setImageValue("clip_limit", v)}
                  />
                  <Toggle
                    label="Auto white balance"
                    checked={imageSettings.white_balance}
                    onChange={(v) => setImageValue("white_balance", v)}
                  />
                </>
              )}
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-gray-600">Output format</span>
                <select
                  value={imageSettings.output_format}
                  onChange={(e) => setImageValue("output_format", e.target.value)}
                  className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="source">Same as input</option>
                  <option value="jpg">JPG</option>
                  <option value="png">PNG</option>
                  <option value="webp">WebP</option>
                </select>
              </label>
            </div>
          ) : (
            <div className="space-y-4">
              <Toggle
                label="Stabilize first"
                checked={videoSettings.stabilize}
                onChange={(v) => setVideoValue("stabilize", v)}
                title="Adds a stabilisation pass before enhancement"
              />
              <Toggle label="Denoise" checked={videoSettings.denoise} onChange={(v) => setVideoValue("denoise", v)} />
              {videoSettings.denoise && (
                <Slider
                  label="Denoise strength"
                  value={videoSettings.denoise_strength}
                  min={0}
                  max={1}
                  step={0.05}
                  onChange={(v) => setVideoValue("denoise_strength", v)}
                  format={(v) => `${Math.round(v * 100)}%`}
                />
              )}
              <Toggle label="Sharpen / deblur" checked={videoSettings.sharpen} onChange={(v) => setVideoValue("sharpen", v)} />
              {videoSettings.sharpen && (
                <Slider
                  label="Sharpen amount"
                  value={videoSettings.sharpen_amount}
                  min={0}
                  max={2}
                  step={0.1}
                  onChange={(v) => setVideoValue("sharpen_amount", v)}
                />
              )}
              <Toggle label="Upscale" checked={videoSettings.upscale} onChange={(v) => setVideoValue("upscale", v)} />
              {videoSettings.upscale && (
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-gray-600">Upscale factor</span>
                  <select
                    value={videoSettings.upscale_factor}
                    onChange={(e) => setVideoValue("upscale_factor", Number(e.target.value))}
                    className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm"
                  >
                    {[1, 2, 4].map((factor) => (
                      <option key={factor} value={factor}>{factor}×</option>
                    ))}
                  </select>
                </label>
              )}
              <Toggle label="Colour correct" checked={videoSettings.color_correct} onChange={(v) => setVideoValue("color_correct", v)} />
              {videoSettings.color_correct && (
                <Slider
                  label="Colour strength"
                  value={videoSettings.color_strength}
                  min={0}
                  max={1}
                  step={0.05}
                  onChange={(v) => setVideoValue("color_strength", v)}
                  format={(v) => `${Math.round(v * 100)}%`}
                />
              )}
              <Toggle
                label="Normalise audio loudness"
                checked={videoSettings.loudnorm}
                onChange={(v) => setVideoValue("loudnorm", v)}
              />
            </div>
          )}

          <Toggle
            label="Run in background"
            checked={tab === "image" ? imageSettings.background : videoSettings.background}
            onChange={(v) => tab === "image" ? setImageValue("background", v) : setVideoValue("background", v)}
            title="Large files are queued automatically; this forces a job for any size"
          />
        </section>
      </div>

      <section className="rounded-xl border bg-white p-4 shadow-sm sm:p-5">
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={handleProcess}
            disabled={busy || !canProcess}
            className="rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-blue-700 disabled:bg-gray-300"
          >
            {busy ? "Processing…" : "Improve quality"}
          </button>
          {busy && (
            <button
              type="button"
              onClick={handleCancel}
              className="rounded-lg border border-red-200 px-3 py-2 text-sm font-medium text-red-600 hover:bg-red-50"
            >
              Cancel
            </button>
          )}
          {!canProcess && !busy && (
            <span className="text-xs text-gray-500">
              {tab === "image" ? "PNG, JPG or WebP" : "MP4, MOV or WebM, or a saved video"}
            </span>
          )}
        </div>
        <div className="mt-4 space-y-2">
          <ProgressBar active={busy} label={stage || "Working"} value={progress} />
          {error && (
            <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{error}</p>
          )}
        </div>

        {result && (
          <div className="mt-5 space-y-3 border-t border-gray-100 pt-4">
            <h2 className="text-lg font-semibold text-gray-900">3. Your improved file</h2>
            <div className="flex flex-wrap gap-2 text-xs text-gray-600">
              <span className="rounded-full bg-gray-100 px-2 py-1">Engine: {result.engine_used || "unknown"}</span>
              <span className="rounded-full bg-gray-100 px-2 py-1">Mode: {result.mode || "fast"}</span>
              {result.output_width && result.output_height && (
                <span className="rounded-full bg-gray-100 px-2 py-1">{result.output_width}×{result.output_height}</span>
              )}
              {typeof result.effective_factor === "number" && (
                <span className="rounded-full bg-gray-100 px-2 py-1">{result.effective_factor}× upscale</span>
              )}
              {result.steps && (
                <span className="rounded-full bg-gray-100 px-2 py-1">{result.steps.join(" → ")}</span>
              )}
            </div>
            {result.fallback_reason && (
              <p className="text-xs text-amber-700">Note: {result.fallback_reason}</p>
            )}
            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => void downloadUrl(result.url, resultName)}
                className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
              >
                Download
              </button>
              <a
                href={result.url}
                target="_blank"
                rel="noreferrer"
                className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
              >
                Open in new tab
              </a>
              {result.kind === "video" && result.r2_key && (
                <Link
                  href={`/cut?tab=video&key=${encodeURIComponent(result.r2_key)}`}
                  className="rounded-lg border border-blue-300 px-4 py-2 text-sm font-medium text-blue-700 hover:bg-blue-50"
                >
                  Cut segment →
                </Link>
              )}
            </div>
            <p className="text-xs text-gray-500">Saved to My Files so you can find it later.</p>
          </div>
        )}
      </section>

      {recent.length > 0 && (
        <section className="rounded-xl border bg-white p-4 shadow-sm sm:p-5">
          <h2 className="mb-3 text-lg font-semibold text-gray-900">Recent quality improvements</h2>
          <ul className="space-y-2 text-sm">
            {recent.slice(0, 5).map((item) => (
              <li key={item.id} className="flex items-center justify-between gap-3">
                <span className="truncate text-gray-700">{item.title}</span>
                <a href={item.url} target="_blank" rel="noreferrer" className="shrink-0 text-blue-600 hover:underline">
                  Open
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

export default function ImproveQualityPage() {
  return (
    <RequireAuth>
      <ImproveQualityPageInner />
    </RequireAuth>
  );
}
