"use client";

import RequireAuth from "@/components/RequireAuth";

import dynamic from "next/dynamic";
import Link from "next/link";
import { Suspense, useEffect, useRef, useState } from "react";

import DropZone from "@/components/DropZone";
import HookTextEditor, { type HookPosition } from "@/components/HookTextEditor";
import InfoTip from "@/components/InfoTip";
import PlatformAspectPicker from "@/components/PlatformAspectPicker";
import ProgressBar from "@/components/ProgressBar";
import StockMediaPicker from "@/components/StockMediaPicker";
import TransitionPicker, {
  DEFAULT_TRANSITION,
  DEFAULT_TRANSITION_DURATION_SEC,
  transitionLabel,
} from "@/components/TransitionPicker";

import {
  API_BASE,
  type Language,
  processPhotos,
  submitVideoJob,
  waitForVideoJob,
  type PhotoProcessResult,
  type VideoJobStatus,
} from "@/lib/api";
import { fmtSize } from "@/lib/format";
import {
  addDeliverable,
  addVideoHistory,
  loadSpeechHistory,
  type SpeechHistoryItem,
} from "@/lib/history";
import { createObjectUrlRegistry } from "@/lib/objectUrls";
import type { AspectRatio } from "@/lib/platformAspects";
import {
  clampImageDuration,
  DEFAULT_IMAGE_DURATION_SEC,
  MAX_PHOTOS,
  MOTION_OPTIONS,
  moveItem,
  PHOTO_ACCEPT,
  type PhotoItem,
  totalPhotoDuration,
  type MotionMode,
} from "@/lib/photosToVideo";

import KeyframeEditor from "@/components/KeyframeEditor";
import type { MotionKeyframe } from "@/lib/keyframes";
import { evalKeyframes } from "@/lib/keyframes";
import {
  DEFAULT_TEXT_STYLE,
  loadBrandFont,
  loadTextStyle,
  resolveTextStyle,
  saveTextStyle,
  type TextStyle,
} from "@/lib/textStyles";

const TextStylePicker = dynamic(() => import("@/components/TextStylePicker"), {
  ssr: false,
  loading: () => <p className="text-xs text-gray-500">Loading text styles</p>,
});

type AudioMode = "none" | "upload" | "history";

function PhotosPageInner() {
  const [photos, setPhotos] = useState<PhotoItem[]>([]);
  const [defaultDuration, setDefaultDuration] = useState(DEFAULT_IMAGE_DURATION_SEC);
  const [motion, setMotion] = useState<MotionMode>("none");
  const [motionKeyframes, setMotionKeyframes] = useState<MotionKeyframe[]>([]);
  const [previewTimeSec, setPreviewTimeSec] = useState(0);
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>("9:16");
  const [transition, setTransition] = useState(DEFAULT_TRANSITION);
  const [transitionDuration, setTransitionDuration] = useState(DEFAULT_TRANSITION_DURATION_SEC);
  const [gapTransitions, setGapTransitions] = useState<string[]>([]);
  const [audioMode, setAudioMode] = useState<AudioMode>("none");
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [audioHistory, setAudioHistory] = useState<SpeechHistoryItem[]>([]);
  const [selectedAudioUrl, setSelectedAudioUrl] = useState("");
  const [language, setLanguage] = useState<Language>("en");
  const [quickPreview, setQuickPreview] = useState(false);
  const [backgroundRender, setBackgroundRender] = useState(true);
  const [loudnorm, setLoudnorm] = useState(true);
  const [upscale2k, setUpscale2k] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<PhotoProcessResult | null>(null);

  const [hookText, setHookText] = useState("");
  const [hookDuration, setHookDuration] = useState(3);
  const [hookPosition, setHookPosition] = useState<HookPosition>("top");
  const [textStyle, setTextStyle] = useState<TextStyle>({ ...DEFAULT_TEXT_STYLE });
  const [styleReady, setStyleReady] = useState(false);

  const urls = useRef(createObjectUrlRegistry()).current;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const audioInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setAudioHistory(loadSpeechHistory());
    const brandFontName = loadBrandFont()?.font_name;
    setTextStyle(resolveTextStyle(loadTextStyle(), brandFontName ? [brandFontName] : []));
    setStyleReady(true);
  }, []);

  useEffect(() => {
    if (!styleReady) return;
    saveTextStyle(textStyle);
  }, [textStyle, styleReady]);

  useEffect(() => () => urls.revokeAll(), [urls]);

  const addPhotos = (files: FileList | File[] | null) => {
    if (!files) return;
    const incoming = Array.from(files).filter((file) => {
      const type = (file.type || "").toLowerCase();
      const name = file.name.toLowerCase();
      return (
        type === "image/png" ||
        type === "image/jpeg" ||
        type === "image/webp" ||
        /\.(png|jpe?g|webp)$/.test(name)
      );
    });
    if (!incoming.length) {
      setError("Choose PNG, JPG or WebP pictures.");
      return;
    }
    setError(null);
    setPhotos((previous) => {
      const room = MAX_PHOTOS - previous.length;
      if (room <= 0) {
        setError(`You can add up to ${MAX_PHOTOS} pictures.`);
        return previous;
      }
      if (incoming.length > room) {
        setError(`Only the first ${room} pictures were added (limit ${MAX_PHOTOS}).`);
      }
      const added = incoming.slice(0, room).map((file) => ({
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        file,
        url: urls.create(file),
        durationSec: clampImageDuration(defaultDuration),
      }));
      return [...previous, ...added];
    });
  };

  const addStockPhoto = async (imported: { url: string; title?: string; kind: string }) => {
    if (imported.kind !== "photo") return;
    const absUrl = imported.url.startsWith("http") ? imported.url : `${API_BASE}${imported.url}`;
    const res = await fetch(absUrl);
    if (!res.ok) throw new Error(`Failed to load imported image (${res.status})`);
    const blob = await res.blob();
    const ext = (blob.type.split("/")[1] || "jpg").replace("jpeg", "jpg");
    const name = `${(imported.title || "stock-photo").replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 60)}.${ext}`;
    const file = new File([blob], name, { type: blob.type || "image/jpeg" });
    addPhotos([file]);
  };

  const removePhoto = (id: string) => {
    setPhotos((previous) => {
      const item = previous.find((photo) => photo.id === id);
      if (item) urls.revoke(item.url);
      return previous.filter((photo) => photo.id !== id);
    });
  };

  const movePhoto = (index: number, direction: -1 | 1) => {
    setPhotos((previous) => moveItem(previous, index, index + direction));
  };

  const clearPhotos = () => {
    urls.revokeAll();
    setPhotos([]);
    setGapTransitions([]);
    setResult(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const reversePhotos = () => {
    setPhotos((previous) => [...previous].reverse());
  };

  const sortPhotosByName = () => {
    setPhotos((previous) =>
      previous
        .map((photo, index) => ({ photo, index }))
        .sort((a, b) =>
          a.photo.file.name.localeCompare(b.photo.file.name, undefined, {
            numeric: true,
            sensitivity: "base",
          }) || a.index - b.index
        )
        .map(({ photo }) => photo)
    );
  };

  const applyDurationToAll = () => {
    const seconds = clampImageDuration(defaultDuration);
    setPhotos((previous) => previous.map((photo) => ({ ...photo, durationSec: seconds })));
  };

  const effectiveGaps = Array.from(
    { length: Math.max(0, photos.length - 1) },
    (_, i) => gapTransitions[i] || transition
  );

  const setGapTransition = (index: number, value: string) => {
    setGapTransitions((previous) => {
      const next = [...previous];
      while (next.length < effectiveGaps.length) next.push(transition);
      next[index] = value;
      return next;
    });
  };

  const selectedAudio = audioHistory.find((item) => item.audio_url === selectedAudioUrl);

  const process = async () => {
    setError(null);
    setResult(null);
    setProgress(null);
    if (photos.length === 0) {
      setError("Add at least one picture.");
      return;
    }
    if (audioMode === "upload" && !audioFile) {
      setError("Choose an audio file, or select Silent / History.");
      return;
    }
    if (audioMode === "history" && !selectedAudioUrl) {
      setError("Select saved audio, or select Silent / Upload.");
      return;
    }

    const topic =
      (typeof window !== "undefined" && localStorage.getItem("projectTopic")) || "Untitled";
    const payload = {
      images: photos.map((photo) => photo.file),
      durations: photos.map((photo) => photo.durationSec),
      duration_sec: defaultDuration,
      motion,
      motion_keyframes: motionKeyframes,
      aspect_ratio: aspectRatio,
      topic,
      language,
      transition,
      transition_duration_sec: transitionDuration,
      transitions: effectiveGaps,
      transition_sfx: "off",
      transition_sfx_level: 0,
      overlay: "none",
      upscale_2k: upscale2k,
      preview: quickPreview,
      loudnorm: loudnorm && audioMode !== "none",
      audio: audioMode === "upload" ? audioFile : null,
      audio_r2_key: audioMode === "history" ? selectedAudio?.audio_r2_key : null,
      hook_text: hookText.trim(),
      hook_duration_sec: hookDuration,
      hook_position: hookPosition,
      text_style: textStyle,
    };

    setProcessing(true);
    try {
      let data: PhotoProcessResult;
      // Large photo sets are always queued so slow uploads/renders can continue
      // in the background with progress and cancellation.
      if (backgroundRender || photos.length > 12) {
        setProgress("Queuing photo render");
        const accepted = await submitVideoJob("photos", payload as Record<string, unknown>);
        const done = await waitForVideoJob(accepted.job_id, {
          onProgress: (status: VideoJobStatus) =>
            setProgress(`${status.stage} ${Math.round(status.progress)}%`),
        });
        data = (done.result || {}) as PhotoProcessResult;
      } else {
        setProgress("Turning pictures into a video");
        data = await processPhotos(payload);
      }
      if (!data.video_url) throw new Error("Render did not return a video.");

      setResult(data);
      addVideoHistory({
        video_r2_key: data.video_r2_key,
        video_url: data.video_url,
        duration_seconds: data.duration_seconds,
        aspect_ratio: aspectRatio,
        language,
        topic,
        engine_used: "photo animation",
      });
      addDeliverable({
        kind: "animation",
        title: `Photo animation (${data.images_processed ?? photos.length} pictures)`,
        url: data.video_url,
        r2_key: data.video_r2_key,
        meta: {
          images_processed: data.images_processed ?? photos.length,
          duration_seconds: data.duration_seconds,
          aspect_ratio: aspectRatio,
          motion,
          transition,
          transition_duration_sec: transitionDuration,
          preview: quickPreview,
          hook_text: hookText.trim(),
          hook_duration_sec: hookDuration,
          hook_position: hookPosition,
        },
      });
    } catch (e: any) {
      setError(e?.message || "Photo render failed");
    } finally {
      setProcessing(false);
      setProgress(null);
    }
  };

  const motionLabel = MOTION_OPTIONS.find((option) => option.id === motion)?.label ?? "Zoom in";

  return (
    <div className="space-y-6 pb-10">
      <header className="rounded-xl border bg-white p-4 sm:p-5 shadow-sm">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight"> Photos  Video</h1>
            <p className="mt-2 text-sm sm:text-base text-gray-600 max-w-3xl">
              Put your pictures in any order and turn them into an animation.{" "}
              <InfoTip
                text="Add as many pictures as you like (up to 500), drag them into order, choose how long each shows, then export one MP4."
                label="Photo animation"
              />
            </p>
          </div>
          <span className="shrink-0 self-start rounded-full bg-purple-50 px-3 py-1.5 text-xs font-semibold text-purple-700">
            {photos.length}/{MAX_PHOTOS} pictures
          </span>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2 text-center sm:grid-cols-3 lg:grid-cols-5">
          {[
            { label: "Pictures", value: String(photos.length) },
            { label: "Length", value: `${totalPhotoDuration(photos).toFixed(1)}s` },
            { label: "Shape", value: aspectRatio },
            { label: "Motion", value: motionLabel },
            { label: "Transition", value: transitionLabel(transition) },
          ].map((metric) => (
            <div
              key={metric.label}
              className="rounded-lg border bg-gradient-to-b from-gray-50 to-white px-2 py-2"
            >
              <div className="text-[10px] uppercase tracking-wide text-gray-400">{metric.label}</div>
              <div className="text-sm font-semibold text-gray-800 tabular-nums">{metric.value}</div>
            </div>
          ))}
        </div>
      </header>

      <section className="rounded-xl border bg-white p-4 sm:p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2">
          <h2 className="text-base sm:text-lg font-semibold"> Your pictures (your order)</h2>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
            >
              + Add pictures
            </button>
            <button
              type="button"
              onClick={sortPhotosByName}
              disabled={photos.length < 2}
              className="rounded-md border border-gray-300 px-3 py-1.5 text-xs text-gray-700 hover:bg-gray-50 disabled:opacity-50"
            >
              Sort by name
            </button>
            <button
              type="button"
              onClick={reversePhotos}
              disabled={photos.length < 2}
              className="rounded-md border border-gray-300 px-3 py-1.5 text-xs text-gray-700 hover:bg-gray-50 disabled:opacity-50"
            >
              Reverse
            </button>
            <button
              type="button"
              onClick={clearPhotos}
              disabled={photos.length === 0}
              className="rounded-md border border-gray-300 px-3 py-1.5 text-xs text-gray-700 hover:bg-gray-50 disabled:opacity-50"
            >
              Clear
            </button>
          </div>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={PHOTO_ACCEPT}
          className="hidden"
          aria-label="Choose pictures"
          onChange={(event) => {
            addPhotos(event.target.files);
            event.target.value = "";
          }}
        />

        <DropZone
          accept={PHOTO_ACCEPT}
          label="Drop pictures here"
          hint="PNG, JPG or WebP. Click anywhere in this box to add pictures. Drag a picture card below to reorder it."
          rejectMessage="Choose PNG, JPG or WebP pictures."
          onActivate={() => fileInputRef.current?.click()}
          onFiles={(files) => addPhotos(files)}
        >
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="mt-3 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 transition hover:bg-gray-50"
          >
            Add pictures
          </button>
        </DropZone>

        <details className="rounded-xl border border-gray-200 bg-gray-50/50 p-3">
          <summary className="cursor-pointer text-sm font-medium text-gray-800">Get stock photos (free) / AI generate</summary>
          <div className="mt-3">
            <StockMediaPicker
              kind="photo"
              orientation={aspectRatio === "16:9" ? "landscape" : "portrait"}
              suggestionText={hookText}
              title="Stock photos"
              onImported={async (result) => { await addStockPhoto(result); }}
            />
          </div>
        </details>

        {photos.length === 0 ? (
          <p className="text-xs text-gray-400">No pictures yet. Add at least one to create a video.</p>
        ) : (
          <ol className="grid gap-2 md:grid-cols-2 min-[1367px]:grid-cols-3">
            {photos.map((photo, index) => (
              <li
                key={photo.id}
                draggable
                onDragStart={(event) => {
                  event.dataTransfer.setData("text/plain", String(index));
                  event.dataTransfer.effectAllowed = "move";
                }}
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => {
                  event.preventDefault();
                  const from = Number(event.dataTransfer.getData("text/plain"));
                  if (Number.isInteger(from) && from >= 0 && from < photos.length) {
                    setPhotos((previous) => moveItem(previous, from, index));
                  }
                }}
                className="flex items-center gap-2 rounded-lg border bg-white p-2 shadow-sm"
              >
                <button
                  type="button"
                  onKeyDown={(e) => {
                    if (e.key === "ArrowUp") { e.preventDefault(); movePhoto(index, -1); }
                    if (e.key === "ArrowDown") { e.preventDefault(); movePhoto(index, 1); }
                  }}
                  aria-label={`Reorder ${photo.file.name}. Use arrow keys.`}
                  title="Drag to reorder (or arrow keys)"
                  className="shrink-0 cursor-grab rounded px-1 text-gray-400 hover:bg-gray-100 hover:text-gray-700"
                >
                  ?
                </button>
                <span className="w-6 shrink-0 text-center font-mono text-xs font-bold text-gray-400">
                  {index + 1}
                </span>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={photo.url}
                  alt=""
                  loading="lazy"
                  className="h-14 w-14 shrink-0 rounded object-cover"
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-medium text-gray-800" title={photo.file.name}>
                    {photo.file.name}
                  </div>
                  <div className="text-[11px] text-gray-400">{fmtSize(photo.file.size)}</div>
                  <label className="mt-1 flex items-center gap-1 text-[11px] text-gray-500">
                    <input
                      type="number"
                      min={0.5}
                      max={20}
                      step={0.5}
                      value={photo.durationSec}
                      aria-label={`Seconds for ${photo.file.name}`}
                      onChange={(event) => {
                        const seconds = clampImageDuration(Number(event.target.value));
                        setPhotos((previous) =>
                          previous.map((item) =>
                            item.id === photo.id ? { ...item, durationSec: seconds } : item
                          )
                        );
                      }}
                      className="w-16 rounded border border-gray-300 px-1 py-0.5 text-xs"
                    />
                    sec
                  </label>
                </div>
                <div className="flex shrink-0 flex-col gap-1">
                  <button
                    type="button"
                    aria-label={`Move ${photo.file.name} earlier`}
                    disabled={index === 0}
                    onClick={() => movePhoto(index, -1)}
                    className="rounded border border-gray-200 px-1.5 text-xs hover:bg-gray-50 disabled:opacity-40"
                  >
                    
                  </button>
                  <button
                    type="button"
                    aria-label={`Move ${photo.file.name} later`}
                    disabled={index === photos.length - 1}
                    onClick={() => movePhoto(index, 1)}
                    className="rounded border border-gray-200 px-1.5 text-xs hover:bg-gray-50 disabled:opacity-40"
                  >
                    
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove ${photo.file.name}`}
                    onClick={() => removePhoto(photo.id)}
                    className="rounded border border-red-200 px-1.5 text-xs text-red-600 hover:bg-red-50"
                  >
                    
                  </button>
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section className="rounded-xl border bg-white p-4 sm:p-5 shadow-sm">
        <h2 className="mb-3 border-b pb-2 text-base sm:text-lg font-semibold"> Video settings</h2>
        <div className="grid gap-6 xl:grid-cols-2">
          <div className="space-y-4">
            <div>
              <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-gray-400">
                Output format <InfoTip text="3 options only. Feed 4:5 = 1080x1350 (Instagram/Facebook photo post). Reel/Story/Short 9:16 = 1080x1920 video (Instagram/Facebook Reels & Stories, TikTok, YouTube Shorts; image centered on blurred background). Landscape 16:9 = 1920x1080 (YouTube/Facebook). No stretch." label="Output format" />
              </div>
              <PlatformAspectPicker value={aspectRatio} onChange={setAspectRatio} />
              <p className="mt-2 text-[11px] text-gray-500">
                {aspectRatio === "4:5"
                  ? "Feed: any image -> 1080x1350 (4:5). Full image fits inside safe margins (no crop, no stretch) on a blurred background."
                  : aspectRatio === "9:16"
                  ? "Reel/Story: any image -> 1080x1920 MP4 (30fps). Full image fits centered (safe margins, no crop) on a blurred 1080x1920 background."
                  : "Landscape: any image -> 1920x1080 (16:9). Full image fits inside safe margins (no crop, no stretch) on a blurred background."}
              </p>
              <p className="mt-1 text-[11px] text-amber-700">Cover/Profile/Thumbnail are special: upload the right image (don&apos;t auto-crop a face).</p>
            </div>
            <div>
              <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-gray-400">
                Picture motion preset <InfoTip text="Preset motion for all pictures. Use Still for tutorial/text slides. Add keyframes below for custom animation (keyframes override the preset)." label="Motion" />
              </div>
              <div className="flex flex-wrap gap-2">
                {MOTION_OPTIONS.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    title={option.tip}
                    aria-pressed={motion === option.id}
                    onClick={() => setMotion(option.id)}
                    className={`rounded-md border px-2.5 py-1.5 text-xs font-medium ${
                      motion === option.id
                        ? "border-purple-500 bg-purple-600 text-white"
                        : "border-gray-200 text-gray-600 hover:bg-gray-50"
                    }`}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              <div className="mt-3">
                <KeyframeEditor value={motionKeyframes} onChange={setMotionKeyframes} durationSec={defaultDuration} playheadSec={previewTimeSec} onPlayheadChange={setPreviewTimeSec} />
                {photos[0] && (
                  <div className="mt-2 rounded-md border bg-white p-2">
                    <div className="mb-1 text-[11px] text-gray-500">Keyframe preview (approximate, uses first photo)</div>
                    <div className="relative mx-auto aspect-[9/16] max-h-56 overflow-hidden rounded bg-black/80">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={photos[0].url}
                        alt="preview"
                        className="absolute inset-0 h-full w-full object-contain"
                        style={(() => { const v = evalKeyframes(motionKeyframes, previewTimeSec); return { transform: `translate(${v.x}px, ${v.y}px) scale(${v.scale})`, opacity: v.opacity }; })()}
                      />
                    </div>
                  </div>
                )}
                <p className="mt-1 text-[11px] text-gray-500">Keyframe = value at a time (scale/position/opacity). Easing controls motion between keyframes. Click timeline to move playhead; “+ Keyframe at playhead” adds a point.</p>
              </div>
            </div>
            <div className="rounded-lg border p-3">
              <label className="flex flex-wrap items-center gap-2 text-sm text-gray-700">
                <span className="w-28 shrink-0">Seconds each</span>
                <input
                  type="number"
                  min={0.5}
                  max={55}
                  step={0.5}
                  value={defaultDuration}
                  aria-label="Default seconds per picture"
                  onChange={(event) => setDefaultDuration(clampImageDuration(Number(event.target.value)))}
                  className="w-24 rounded-md border border-gray-300 px-2 py-1 text-sm"
                />
                <button
                  type="button"
                  onClick={applyDurationToAll}
                  className="rounded-md border border-gray-300 px-2 py-1 text-xs text-gray-700 hover:bg-gray-50"
                >
                  Apply to all
                </button>
              </label>
              <p className="mt-2 text-[11px] text-gray-400">
                You can also change each picture individually in the list above.
              </p>
            </div>
            <TransitionPicker
              value={transition}
              onChange={setTransition}
              className="max-w-xl"
            />
            <label className="flex flex-wrap items-center gap-2 text-sm text-gray-700">
              <span className="w-28 shrink-0">Cut length</span>
              <input
                type="range"
                min={0.1}
                max={1.5}
                step={0.1}
                value={transitionDuration}
                onChange={(event) => setTransitionDuration(Number(event.target.value))}
                className="w-full max-w-md accent-purple-600"
              />
              <span className="font-mono text-xs tabular-nums">{transitionDuration.toFixed(1)}s</span>
            </label>
            {photos.length > 1 && (
              <div className="max-h-32 overflow-y-auto rounded-lg border p-2 text-[11px] text-gray-500">
                <div className="mb-1 font-semibold uppercase tracking-wide text-gray-400">
                  Between pictures
                </div>
                {effectiveGaps.map((gap, index) => (
                  <label key={index} className="flex items-center gap-2 py-0.5">
                    <span className="w-16 shrink-0 font-mono">
                      {index + 1}  {index + 2}
                    </span>
                    <select
                      aria-label={`Transition after picture ${index + 1}`}
                      value={gap}
                      onChange={(event) => setGapTransition(index, event.target.value)}
                      className="min-w-0 flex-1 rounded border border-gray-200 px-1 py-0.5"
                    >
                      <option value={transition}>Default ({transitionLabel(transition)})</option>
                      {Array.from(new Set([...effectiveGaps, "fade", "fadeblack", "wipeleft", "slideup", "dissolve"]))
                        .filter((id) => id !== transition)
                        .map((id) => (
                          <option key={id} value={id}>
                            {transitionLabel(id)}
                          </option>
                        ))}
                    </select>
                  </label>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-4">
            <div className="rounded-lg border p-3">
              <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-gray-400">
                Audio <InfoTip text="Optional. A silent video is created when no track is selected." label="Audio" />
              </div>
              <div className="grid grid-cols-3 gap-2">
                {([
                  { id: "none", label: " Silent" },
                  { id: "upload", label: " Upload" },
                  { id: "history", label: " History" },
                ] as const).map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => setAudioMode(option.id)}
                    className={`rounded-md border px-2 py-1.5 text-xs font-medium ${
                      audioMode === option.id
                        ? "border-gray-800 bg-gray-800 text-white"
                        : "border-gray-200 hover:bg-gray-50"
                    }`}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              {audioMode === "upload" && (
                <div className="mt-2">
                  <input
                    ref={audioInputRef}
                    type="file"
                    accept="audio/*,.mp3,.wav,.m4a,.aac"
                    className="hidden"
                    aria-label="Choose audio"
                    onChange={(event) => setAudioFile(event.target.files?.[0] || null)}
                  />
                  <DropZone
                    accept="audio/*,.mp3,.wav,.m4a,.aac"
                    label={
                      audioFile
                        ? `${audioFile.name} (${fmtSize(audioFile.size)})`
                        : "Drop an audio file here"
                    }
                    hint={
                      audioFile
                        ? "Drop another file to replace it."
                        : "MP3, WAV, M4A or AAC"
                    }
                    rejectMessage="Choose an MP3, WAV, M4A or AAC file."
                    onFiles={(files) => setAudioFile(files[0] ?? null)}
                  >
                    <button
                      type="button"
                      onClick={() => audioInputRef.current?.click()}
                      className="mt-2 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
                    >
                      {audioFile ? "Replace file" : "Browse files"}
                    </button>
                  </DropZone>
                </div>
              )}
              {audioMode === "history" && (
                <div className="mt-2 space-y-2">
                  <select
                    value={selectedAudioUrl}
                    aria-label="Saved audio"
                    onChange={(event) => {
                      setSelectedAudioUrl(event.target.value);
                      const item = audioHistory.find((audio) => audio.audio_url === event.target.value);
                      if (item?.language) setLanguage(item.language);
                    }}
                    className="w-full rounded-md border border-gray-300 px-2 py-1.5 text-xs"
                  >
                    <option value="">Select saved audio</option>
                    {audioHistory.map((audio) => (
                      <option key={audio.audio_url} value={audio.audio_url}>
                        {audio.engine_used || "audio"}  {audio.audio_r2_key?.split("/").pop()?.slice(0, 14)}
                        {audio.duration_seconds ? ` (${audio.duration_seconds.toFixed(1)}s)` : ""}
                      </option>
                    ))}
                  </select>
                  {selectedAudio && (
                    <audio controls preload="metadata" src={selectedAudio.audio_url} className="w-full h-8" />
                  )}
                </div>
              )}
              <p className="mt-2 text-[11px] text-gray-400">
                {audioMode === "none"
                  ? "Video length follows your pictures."
                  : "Video loops to match the audio length."}
              </p>
            </div>

            <div className="space-y-2">
              <HookTextEditor
                text={hookText}
                duration={hookDuration}
                position={hookPosition}
                onTextChange={setHookText}
                onDurationChange={setHookDuration}
                onPositionChange={setHookPosition}
              />
              <div className="rounded-lg border p-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-[11px] uppercase tracking-wide text-gray-400 font-semibold">
                    Hook typography
                  </span>
                  <InfoTip text="The hook uses the shared caption style. Open this to change font, colour and placement." label="Hook style" />
                </div>
                <TextStylePicker value={textStyle} onChange={setTextStyle} defaultOpen={false} />
              </div>
            </div>

            <div className="rounded-lg border p-3">
              <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-gray-400">
                Language
              </div>
              <select
                value={language}
                aria-label="Language"
                onChange={(event) => setLanguage(event.target.value as Language)}
                className="w-full max-w-sm rounded-md border border-gray-300 px-2 py-1.5 text-sm"
              >
                <option value="en">English (en)</option>
                <option value="sw">Swahili (sw)</option>
              </select>
            </div>

            <div className="space-y-2 rounded-lg border p-3">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">
                Export options
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                {([
                  { label: "Quick low-resolution preview", checked: quickPreview, set: setQuickPreview },
                  { label: "Render in background", checked: backgroundRender, set: setBackgroundRender },
                  { label: "Normalize loudness", checked: loudnorm, set: setLoudnorm },
                  { label: "2K upscale (slower)", checked: upscale2k, set: setUpscale2k },
                ] as const).map((option) => (
                  <label key={option.label} className="flex items-center gap-2 text-sm text-gray-700">
                    <input
                      type="checkbox"
                      checked={option.checked}
                      onChange={(event) => option.set(event.target.checked)}
                    />
                    {option.label}
                  </label>
                ))}
              </div>
              <p className="text-[11px] text-gray-400">
                Sets with more than 12 pictures always use the background renderer.
              </p>
            </div>
          </div>
        </div>
      </section>

      <section className="rounded-xl border bg-white p-4 sm:p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2">
          <h2 className="text-base sm:text-lg font-semibold"> Create animation</h2>
          <span className="text-[11px] font-mono text-gray-400">
            {photos.length > 0 ? "Ready" : "Not ready"}
          </span>
        </div>

        {error && (
          <p className="rounded-md border border-red-100 bg-red-50 p-2 text-sm text-red-700">
            {error}
          </p>
        )}

        <button
          type="button"
          onClick={process}
          disabled={processing || photos.length === 0}
          className="rounded-md bg-purple-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-purple-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {processing ? "Creating" : "Create video from pictures"}
        </button>

        {processing && (
          <div>
            <p className="font-mono text-xs text-amber-600">{progress || "Rendering"}</p>
            <div className="mt-2">
              <ProgressBar active label={progress || "Rendering"} height={6} />
            </div>
          </div>
        )}

        {result && (
          <div className="space-y-3 rounded-lg border border-green-200 bg-green-50 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-semibold text-green-800"> Video rendered</p>
              <span className="rounded bg-green-100 px-2 py-0.5 font-mono text-xs text-green-700">
                n={result.images_processed ?? photos.length}  T=
                {result.duration_seconds ? `${result.duration_seconds.toFixed(2)}s` : ""}
              </span>
            </div>
            <video
              controls
              preload="metadata"
              src={result.video_url}
              style={{ aspectRatio: aspectRatio.replace(":", " / ") }}
              className="mx-auto block max-h-[70vh] max-w-full rounded-lg bg-transparent"
            />
            <div className="flex flex-wrap items-center gap-3">
              <a
                href={result.video_url}
                download={`photos-${result.video_r2_key?.split("/").pop() || "output.mp4"}`}
                className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
              >
                 Download MP4
              </a>
              <Link
                href={`/animated-captions?video_url=${encodeURIComponent(result.video_url)}`}
                className="rounded-md border border-purple-300 px-3 py-1.5 text-xs font-medium text-purple-700 hover:bg-purple-50"
              >
                Add captions 
              </Link>
              {result.video_r2_key && (
                <Link
                  href={`/cut?tab=video&key=${encodeURIComponent(result.video_r2_key)}`}
                  className="rounded-md border border-blue-300 px-3 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-50"
                >
                  Cut segment 
                </Link>
              )}
              <span className="max-w-full truncate font-mono text-[11px] text-gray-500">
                {result.video_r2_key || "video output"}
              </span>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

export default function PhotosPage() {
  return (
    <RequireAuth>
      <Suspense fallback={<div className="p-6 text-sm text-gray-500">Loading</div>}>
        <PhotosPageInner />
      </Suspense>
    </RequireAuth>
  );
}
