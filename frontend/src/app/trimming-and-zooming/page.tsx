"use client";

import RequireAuth from "@/components/RequireAuth";



import Link from "next/link";

import dynamic from "next/dynamic";

import { Suspense, useEffect, useRef, useState } from "react";

import { useSearchParams } from "next/navigation";

import InfoTip from "@/components/InfoTip";

import DropZone from "@/components/DropZone";
import StockMediaPicker from "@/components/StockMediaPicker";

import {
  DEFAULT_TRANSITION,
  DEFAULT_TRANSITION_DURATION_SEC,
  TRANSITION_OPTIONS,
  transitionLabel,
} from "@/components/TransitionPicker";

const OverlayPicker = dynamic(() => import("@/components/OverlayPicker"), { ssr: false });
const PlatformAspectPicker = dynamic(() => import("@/components/PlatformAspectPicker"), { ssr: false });
const SfxPicker = dynamic(() => import("@/components/SfxPicker"), { ssr: false });
const TransitionPicker = dynamic(() => import("@/components/TransitionPicker"), { ssr: false });

import {

  API_BASE,

  type Language,

  extractVideoFrame,

  finalizeVideo,

  processVideo,

  processVideoBatch,

  submitVideoJob,

  VideoProcessResult,

  waitForVideoJob,

} from "@/lib/api";

import { mapWithConcurrency } from "@/lib/asyncPool";

import { fmtSize } from "@/lib/format";

import { moveItem } from "@/lib/reorder";

import { addDeliverable, addVideoHistory, getDeliverableById, loadSpeechHistory, SpeechHistoryItem } from "@/lib/history";
import ProgressBar from "@/components/ProgressBar";

import {

  DEFAULT_OVERLAY_OPACITY,

  DEFAULT_OVERLAY_POSITION,

  DEFAULT_OVERLAY_SIZE,

  type OverlayPosition,

} from "@/lib/localOverlay";

import { createObjectUrlRegistry } from "@/lib/objectUrls";
import HookTextEditor, { type HookPosition } from "@/components/HookTextEditor";

import type { AspectRatio } from "@/lib/platformAspects";

import {
  DEFAULT_SFX,
  DEFAULT_SFX_LEVEL,
  SFX_OPTIONS,
  type SfxId,
} from "@/lib/transitionSfx";

import KeyframeEditor from "@/components/KeyframeEditor";
import type { MotionKeyframe } from "@/lib/keyframes";
import { evalKeyframes } from "@/lib/keyframes";

import { loadBrandFont } from "@/lib/textStyles";



interface ClipItem {

  id: string;

  file: File;

  url: string;

}



const OVERLAY_EFFECTS = [

  { id: "none", label: "None", tip: "No visual effect overlay." },

  { id: "grain", label: "Grain", tip: "Film grain texture. Subtle, a bit slower." },

  { id: "vignette", label: "Vignette", tip: "Darkened edges. Fast." },

  { id: "lightleak", label: "Light leak", tip: "Soft warm wash. Slower." },

  { id: "snow", label: "Snow", tip: "Falling noise specks. Slower." },

] as const;



function TrimmingAndZoomingPageInner() {

  const [clips, setClips] = useState<ClipItem[]>([]);

  const [aspectRatio, setAspectRatio] = useState<AspectRatio>("9:16");
  const [hookText, setHookText] = useState("");
  const [hookDuration, setHookDuration] = useState(3);
  const [hookPosition, setHookPosition] = useState<HookPosition>("top");

  const [trimEndSec, setTrimEndSec] = useState(0.5);
  const [trimStartSec, setTrimStartSec] = useState(0);
  const [motionKeyframes, setMotionKeyframes] = useState<MotionKeyframe[]>([]);
  const [perClipKeyframes, setPerClipKeyframes] = useState<Record<string, MotionKeyframe[]>>({});
  const [keyframeClipId, setKeyframeClipId] = useState<string>("");
  const [motionPlayheadSec, setMotionPlayheadSec] = useState(0);

  const [defaultTransition, setDefaultTransition] = useState(DEFAULT_TRANSITION);

  const [transitionDuration, setTransitionDuration] = useState(DEFAULT_TRANSITION_DURATION_SEC);

  const [gapTransitions, setGapTransitions] = useState<string[]>([]);

  const [transitionSfx, setTransitionSfx] = useState<SfxId>(DEFAULT_SFX);

  const [sfxLevel, setSfxLevel] = useState(DEFAULT_SFX_LEVEL);

  const [overlayFile, setOverlayFile] = useState<File | null>(null);

  const [overlayPosition, setOverlayPosition] = useState<OverlayPosition>(DEFAULT_OVERLAY_POSITION);

  const [overlaySize, setOverlaySize] = useState(DEFAULT_OVERLAY_SIZE);

  const [overlayOpacity, setOverlayOpacity] = useState(DEFAULT_OVERLAY_OPACITY);

  const [overlayEffect, setOverlayEffect] = useState("none");

  const [audioMode, setAudioMode] = useState<"upload" | "history" | "none">("none");

  const [audioFile, setAudioFile] = useState<File | null>(null);

  const [audioHistory, setAudioHistory] = useState<SpeechHistoryItem[]>([]);

  const [selectedAudioUrl, setSelectedAudioUrl] = useState<string>("");

  const [language, setLanguage] = useState<Language>("en");

  const [upscale2k, setUpscale2k] = useState(false);

  const [quickPreview, setQuickPreview] = useState(false);

  const [coverTimeSec, setCoverTimeSec] = useState(0);
  const [coverUrl, setCoverUrl] = useState<string | null>(null);
  const [coverBusy, setCoverBusy] = useState(false);
  const [fadeInSec, setFadeInSec] = useState(0);
  const [fadeOutSec, setFadeOutSec] = useState(0);
  const [brightness, setBrightness] = useState(0);
  const [contrast, setContrast] = useState(1);
  const [saturation, setSaturation] = useState(1);
  const [vignette, setVignette] = useState(false);
  const [textOverlay, setTextOverlay] = useState("");
  const [textOverlayStart, setTextOverlayStart] = useState(0);
  const [textOverlayDuration, setTextOverlayDuration] = useState(0);
  const [textOverlayPosition, setTextOverlayPosition] = useState<'top'|'center'|'bottom'>('bottom');
  const [textOverlayFontSize, setTextOverlayFontSize] = useState(42);
  const [textOverlayColor, setTextOverlayColor] = useState('#FFFFFF');
  const [chromaKey, setChromaKey] = useState(false);
  const [showSafeZones, setShowSafeZones] = useState(true);
  const [beatMarkers, setBeatMarkers] = useState<number[]>([]);
  const [recording, setRecording] = useState(false);
  const mediaRecorderRef = useState<any>(null)[0];


  const [backgroundRender, setBackgroundRender] = useState(false);

  const [loudnorm, setLoudnorm] = useState(true);

  const [processing, setProcessing] = useState(false);

  const [progress, setProgress] = useState<string | null>(null);

  const [error, setError] = useState<string | null>(null);

  const [result, setResult] = useState<VideoProcessResult | null>(null);

  const [clipUrls] = useState(createObjectUrlRegistry);

  const clipInputRef = useRef<HTMLInputElement | null>(null);

  const audioInputRef = useRef<HTMLInputElement | null>(null);

  // Reuse unchanged batch intermediates when re-running the same export.

  const batchKeyCache = useRef<Map<string, string>>(new Map());

  const searchParams = useSearchParams();

  const presetId = searchParams.get("preset");

  const appliedPresetId = useRef<string | null>(null);



  useEffect(() => {

    const history = loadSpeechHistory();

    setAudioHistory(history);

    // Inherit the language of the most recent speech take when available.

    const firstWithLanguage = history.find((s) => s.language);

    if (firstWithLanguage?.language) setLanguage(firstWithLanguage.language);

  }, []);



  // Apply a preset after the history restore effect above, so its values win.
  useEffect(() => {
    if (!presetId || appliedPresetId.current === presetId) return;

    const item = getDeliverableById(presetId);
    const s = item?.meta?.settings as Record<string, any> | undefined;
    if (!s) return;
    appliedPresetId.current = presetId;

    const ar = s.aspect_ratio === "1:1" ? "4:5" : s.aspect_ratio;
    if (ar === "9:16" || ar === "4:5" || ar === "16:9") setAspectRatio(ar);

    if (typeof s.trim_end_sec === "number") setTrimEndSec(s.trim_end_sec);
    if (Array.isArray(s.motion_keyframes)) setMotionKeyframes(s.motion_keyframes);
    if (s.per_clip_keyframes && typeof s.per_clip_keyframes === "object") setPerClipKeyframes(s.per_clip_keyframes as Record<string, MotionKeyframe[]>);

    if (typeof s.transition === "string") setDefaultTransition(s.transition);

    if (typeof s.transition_duration_sec === "number") setTransitionDuration(s.transition_duration_sec);

    if (
      typeof s.transition_sfx === "string" &&
      SFX_OPTIONS.some((o) => o.id === s.transition_sfx)
    ) {
      setTransitionSfx(s.transition_sfx as SfxId);
    }

    if (typeof s.transition_sfx_level === "number") setSfxLevel(s.transition_sfx_level);

    if (typeof s.overlay_effect === "string") setOverlayEffect(s.overlay_effect);

    if (
      s.overlay_position === "top-left" ||
      s.overlay_position === "top-right" ||
      s.overlay_position === "bottom-left" ||
      s.overlay_position === "bottom-right" ||
      s.overlay_position === "center"
    ) {
      setOverlayPosition(s.overlay_position);
    }

    if (typeof s.overlay_size === "number") setOverlaySize(s.overlay_size);

    if (typeof s.overlay_opacity === "number") setOverlayOpacity(s.overlay_opacity);

    if (typeof s.upscale_2k === "boolean") setUpscale2k(s.upscale_2k);

    if (typeof s.loudnorm === "boolean") setLoudnorm(s.loudnorm);

    if (s.language === "en" || s.language === "sw") setLanguage(s.language);

  }, [presetId]);



  useEffect(() => {

    return () => clipUrls.revokeAll();

  }, [clipUrls]);



  const addClips = (files: FileList | File[] | null) => {

    if (!files) return;

    const next: ClipItem[] = Array.from(files).map((f) => ({

      id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,

      file: f,

      url: clipUrls.create(f),

    }));

    setClips((prev) => [...prev, ...next]);

  };

  const addStockVideo = async (imported: { url: string; title?: string; kind: string }) => {
    if (imported.kind !== "video") return;
    const absUrl = imported.url.startsWith("http") ? imported.url : `${API_BASE}${imported.url}`;
    const res = await fetch(absUrl);
    if (!res.ok) throw new Error(`Failed to load imported video (${res.status})`);
    const blob = await res.blob();
    const ext = (blob.type.split("/")[1] || "mp4").replace("quicktime", "mov");
    const name = `${(imported.title || "stock-video").replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 60)}.${ext}`;
    const file = new File([blob], name, { type: blob.type || "video/mp4" });
    addClips([file]);
  };



  const moveClip = (index: number, direction: -1 | 1) => {
    setClips((prev) => moveItem(prev, index, index + direction));
  };

  const removeClip = (id: string) => {

    setClips((prev) => {

      const item = prev.find((c) => c.id === id);

      if (item) clipUrls.revoke(item.url);

      return prev.filter((c) => c.id !== id);

    });

  };



  const clearClips = () => {

    clipUrls.revokeAll();

    setClips([]);

    setGapTransitions([]);

    if (clipInputRef.current) clipInputRef.current.value = "";

  };



  const effectiveGaps = Array.from(

    { length: Math.max(0, clips.length - 1) },

    (_, i) => gapTransitions[i] || defaultTransition,

  );

  const setGapTransition = (index: number, value: string) => {

    setGapTransitions((prev) => {

      const next = [...prev];

      while (next.length < effectiveGaps.length) next.push(defaultTransition);

      next[index] = value;

      return next;

    });

  };



  const savePreset = () => {

    const name = window.prompt("Preset name", "My edit preset")?.trim().slice(0, 40);

    if (!name) return;

    addDeliverable({

      kind: "preset",

      title: name,

      url: `preset://${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,

      meta: {

        route: "/trimming-and-zooming",

        settings: {

          aspect_ratio: aspectRatio,

          trim_end_sec: trimEndSec,
          trim_start_sec: trimStartSec,
          fade_in_sec: fadeInSec,
          fade_out_sec: fadeOutSec,
          brightness,
          contrast,
          saturation,
          vignette,
          text_overlay: textOverlay,
          text_overlay_start: textOverlayStart,
          text_overlay_duration: textOverlayDuration,
          text_overlay_position: textOverlayPosition,
          text_overlay_font_size: textOverlayFontSize,
          text_overlay_color: textOverlayColor,
          chroma_key: chromaKey,

          motion_keyframes: motionKeyframes,
          per_clip_keyframes: perClipKeyframes,

          transition: defaultTransition,

          transition_duration_sec: transitionDuration,

          transition_sfx: transitionSfx,

          transition_sfx_level: sfxLevel,

          overlay_effect: overlayEffect,

          overlay_position: overlayPosition,

          overlay_size: overlaySize,

          overlay_opacity: overlayOpacity,

          upscale_2k: upscale2k,

          loudnorm,

          language,

        },

      },

    });

    window.alert("Preset saved");

  };



  const runRender = async <T,>(
    kind: "process" | "batch" | "finalize",
    payload: Record<string, unknown>,
    sync: (p: any) => Promise<T>,
  ): Promise<T> => {

    if (!backgroundRender) return sync(payload as any);

    const accepted = await submitVideoJob(kind, payload);

    const done = await waitForVideoJob(accepted.job_id, {

      onProgress: (s) => setProgress(`${s.stage} ${Math.round(s.progress)}%…`),

    });

    return done.result as T;

  };



  const process = async () => {

    setError(null);

    setResult(null);

    setProgress(null);

    if (clips.length === 0) { setError("Add at least one video clip."); return; }

    if (overlayFile && overlayFile.size > 10 * 1024 * 1024) {

      setError("Overlay image must be 10 MB or smaller.");

      return;

    }



    let audioPayload: { file?: File; key?: string } = {};

    if (audioMode === "upload") {

      if (!audioFile) { setError("Upload or select an audio track, or choose \"Clip audio\" to keep clip audio."); return; }

      audioPayload.file = audioFile;

    } else if (audioMode === "history") {

      const sel = audioHistory.find((a) => a.audio_url === selectedAudioUrl);

      if (!sel) { setError("Select an audio track from history, or choose \"Clip audio\" to keep clip audio."); return; }

      audioPayload.key = sel.audio_r2_key;

    }



    const topic = (typeof window !== "undefined" && localStorage.getItem("projectTopic")) || "Untitled";

    const files = clips.map((c) => c.file);



    setProcessing(true);

    try {

      let data: VideoProcessResult;



      // For larger jobs, split into smaller batch requests to avoid upload/timeouts.

      // SFX and overlays stay on the direct path so every cut and frame is covered.

      const BATCH_SIZE = 5;

      if (files.length > BATCH_SIZE && transitionSfx === "off" && !overlayFile) {

        const totalBatches = Math.ceil(files.length / BATCH_SIZE);

        const batchPayloads = Array.from({ length: totalBatches }, (_, b) => {

          const start = b * BATCH_SIZE;

          return {

            start,

            batchFiles: files.slice(start, start + BATCH_SIZE),

            payload: {

              clips: files.slice(start, start + BATCH_SIZE),

              aspect_ratio: aspectRatio,

              trim_end_sec: trimEndSec,
          trim_start_sec: trimStartSec,

              topic,

              language,

              // Forward the selected audio so batch jobs get beat-synced zoom too.

              // No bpm is computed on this page — the backend derives it from the audio.

              audio: audioPayload.file,

              audio_r2_key: audioPayload.key,

              keep_audio: audioMode === "none",

              transition: defaultTransition,

              transition_duration_sec: transitionDuration,

              transitions: effectiveGaps.slice(start, start + Math.min(BATCH_SIZE, files.length - start) - 1),

              overlay: overlayEffect,

              preview: quickPreview,

            },

          };

        });

        // Two independent batch requests at a time; results are written back by index.

        const batchKeys = await mapWithConcurrency(batchPayloads, 2, async ({ start, batchFiles, payload }, b) => {

          const audioIdentity = audioPayload.file

            ? `${audioPayload.file.name}:${audioPayload.file.size}:${audioPayload.file.lastModified}`

            : audioPayload.key;

          const signature = JSON.stringify({

            clips: batchFiles.map((f) => [f.name, f.size, f.lastModified]),

            start,

            aspectRatio,

            trimEndSec,

            transition: defaultTransition,

            transitionDuration,

            overlayEffect,

            language,

            topic,

            audioIdentity,

            gaps: payload.transitions,

            upscale2k,

            loudnorm,

            quickPreview,

          });

          const cached = batchKeyCache.current.get(signature);

          if (cached) {

            setProgress(`Reusing exported batch ${b + 1}/${totalBatches}…`);

            return cached;

          }

          setProgress(`Processing clips ${start + 1}-${Math.min(start + batchFiles.length, files.length)} of ${files.length} (batch ${b + 1}/${totalBatches})…`);

          const batch = await runRender("batch", payload, processVideoBatch);

          if (!batch.video_r2_key) throw new Error("Batch processing did not return a video key.");

          batchKeyCache.current.set(signature, batch.video_r2_key);

          return batch.video_r2_key;

        });

        const boundaryGaps = Array.from({ length: Math.max(0, batchKeys.length - 1) }, (_, i) =>

          effectiveGaps[(i + 1) * BATCH_SIZE - 1] || defaultTransition,

        );

        setProgress(`Finalizing video (${batchKeys.length} batches)${audioMode === "none" ? "" : " with audio"}…`);

        data = await runRender("finalize", {

          video_r2_keys: batchKeys,

          audio: audioPayload.file,

          audio_r2_key: audioPayload.key,

          aspect_ratio: aspectRatio,

          topic,

          language,

          upscale_2k: upscale2k,

          loudnorm,

          transition: defaultTransition,

          transition_duration_sec: transitionDuration,

          transitions: boundaryGaps,

          transition_sfx: transitionSfx,

          transition_sfx_level: sfxLevel,

          overlay_image: overlayFile,

          overlay_position: overlayPosition,

          overlay_size: overlaySize,

          overlay_opacity: overlayOpacity,

          overlay: overlayEffect,

          font_path: loadBrandFont()?.font_path,

          preview: quickPreview,

          hook_text: hookText.trim() || undefined,

          hook_duration_sec: hookText.trim() ? hookDuration : undefined,

          hook_position: hookText.trim() ? hookPosition : undefined,
          motion_keyframes: motionKeyframes,

        }, finalizeVideo);

      } else {

        setProgress(audioMode === "none" ? "Processing and joining clips…" : "Processing clips and attaching audio…");

        data = await runRender("process", {

          clips: files,

          audio: audioPayload.file,

          audio_r2_key: audioPayload.key,

          aspect_ratio: aspectRatio,

          trim_end_sec: trimEndSec,
          trim_start_sec: trimStartSec,

          topic,

          language,

          upscale_2k: upscale2k,

          loudnorm,

          transition: defaultTransition,

          transition_duration_sec: transitionDuration,

          transitions: effectiveGaps,

          transition_sfx: transitionSfx,

          transition_sfx_level: sfxLevel,

          overlay_image: overlayFile,

          overlay_position: overlayPosition,

          overlay_size: overlaySize,

          overlay_opacity: overlayOpacity,

          overlay: overlayEffect,

          font_path: loadBrandFont()?.font_path,

          preview: quickPreview,

          hook_text: hookText.trim() || undefined,

          hook_duration_sec: hookText.trim() ? hookDuration : undefined,

          hook_position: hookText.trim() ? hookPosition : undefined,
          motion_keyframes: motionKeyframes,

        }, processVideo);

      }



      setResult(data);

      // Keep a reusable history entry; the handoff link below opens Add Captions

      // with this video URL selected.

      addVideoHistory({

        video_r2_key: data.video_r2_key,

        video_url: data.video_url,

        duration_seconds: data.duration_seconds,

        clips_processed: data.clips_processed ?? clips.length,

        aspect_ratio: aspectRatio,

        language,

        topic,

        engine_used: "trimmed & zoomed",

      });

      addDeliverable({

        kind: "trimmed",

        title: `Trimmed & zoomed (${data.clips_processed ?? clips.length} clips)`,

        url: data.video_url,

        r2_key: data.video_r2_key,

        meta: {

          duration_seconds: data.duration_seconds,

          aspect_ratio: aspectRatio,

          clips_processed: data.clips_processed ?? clips.length,

          transition: defaultTransition,

          transition_duration_sec: transitionDuration,

          transition_sfx: transitionSfx,

          transition_sfx_level: sfxLevel,

          overlay: overlayEffect,

          overlay_image: overlayFile?.name || null,

          overlay_position: overlayPosition,

          overlay_size: overlaySize,

          overlay_opacity: overlayOpacity,

        },

      });

    } catch (e: any) {

      setError(e?.message || "Processing failed");

    } finally {

      setProcessing(false);

      setProgress(null);

    }

  };



  const selectedAudio = audioHistory.find((a) => a.audio_url === selectedAudioUrl);

  const selectHistoryAudio = (url: string) => {

    setSelectedAudioUrl(url);

    const s = audioHistory.find((a) => a.audio_url === url);

    if (s?.language) setLanguage(s.language);

  };



  return (

    <div className="space-y-6 pb-10">

      <header className="rounded-xl border bg-white p-4 sm:p-5 shadow-sm">

        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">

          <div>

            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">✂️ Edit Video</h1>

            <p className="mt-2 text-sm sm:text-base text-gray-600 max-w-3xl">

              Assemble clips and add audio.{" "}

              <InfoTip text="Trim ends, pick a shape, then attach your audio." label="Editing steps" />

            </p>

          </div>

          <button

            type="button"

            onClick={savePreset}

            className="shrink-0 rounded-md border border-gray-300 px-3 py-2 text-sm text-gray-700 hover:bg-gray-50"

          >

            Save preset <InfoTip text="Save these edit settings to My Files for reuse." label="Save preset" focusable={false} />

          </button>

        </div>

        <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 min-[1367px]:grid-cols-7 gap-2 text-center">

          {[

            { label: "Clips", value: clips.length },

            { label: "Trim", value: `${trimEndSec.toFixed(1)}s` },

            { label: "Shape", value: aspectRatio },

            { label: "Zoom", value: "Auto" },

            { label: "Transition", value: transitionLabel(defaultTransition) },

            { label: "SFX", value: transitionSfx === "off" ? "Off" : `${transitionSfx} ${sfxLevel}%` },

            { label: "Overlay", value: overlayEffect !== "none" ? overlayEffect : (overlayFile ? `${overlaySize}%` : "Off") },

          ].map((m) => (

            <div key={m.label} className="rounded-lg border bg-gradient-to-b from-gray-50 to-white px-2 py-2">

              <div className="text-[10px] uppercase tracking-wide text-gray-400">

                {m.label}{" "}

                {m.label === "Zoom" && <InfoTip text="Zoom follows the audio beat when available." label="Zoom mode" />}

                {m.label === "Transition" && <InfoTip text="Applied between adjacent clips. Per-gap choices override this default." label="Transition mode" />}

              </div>

              <div className="text-sm sm:text-base font-semibold font-mono text-gray-800 tabular-nums">{m.value}</div>

            </div>

          ))}

        </div>

      </header>



      <div className="grid gap-6 min-[1367px]:grid-cols-2">

        {/* Clips */}

        <section className="rounded-xl border bg-white p-4 sm:p-5 shadow-sm space-y-4 min-w-0">

          <div className="flex items-center justify-between gap-2 border-b pb-2">

            <h2 className="text-base sm:text-lg font-semibold">① Video Clips (ordered)</h2>

            <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-mono text-blue-700">n = {clips.length}</span>

          </div>



          <DropZone

            accept="video/*,.mp4,.mov,.webm,.mkv"

            label="Drop video clips here"

            hint="MP4, MOV, WEBM or MKV ? multiple files are queued in order. Click to browse."

            rejectMessage="Only video clips (MP4, MOV, WEBM, MKV) can be added."

            disabled={processing}

            onActivate={() => clipInputRef.current?.click()}

            onFiles={(files) => addClips(files)}

          >
            <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
              <label className={`inline-flex cursor-pointer items-center rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 ${processing ? "pointer-events-none opacity-60" : ""}`}>
                + Add clips
                <input
                  ref={clipInputRef}
                  type="file"
                  accept="video/*,.mp4,.mov,.webm,.mkv"
                  multiple
                  className="hidden"
                  onChange={(e) => { addClips(e.target.files); e.target.value = ""; }}
                />
              </label>
              {clips.length > 0 && (
                <button type="button" onClick={clearClips} className="rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-600 hover:bg-gray-50">
                  Clear all
                </button>
              )}
            </div>
          </DropZone>

          <details className="rounded-xl border border-gray-200 bg-gray-50/50 p-3">
            <summary className="cursor-pointer text-sm font-medium text-gray-800">Get stock videos (free)</summary>
            <div className="mt-3">
              <StockMediaPicker
                kind="video"
                title="Stock videos"
                onImported={async (result) => { await addStockVideo(result); }}
              />
            </div>
          </details>

          {clips.length === 0 ? (

            <div className="rounded-lg border border-dashed p-6 text-center text-sm text-gray-400">

              ∅ &nbsp; No clips yet. <InfoTip text="Add one or more videos from your device." label="Adding clips" placement="bottom" />

            </div>

          ) : (

            <div className="overflow-x-auto rounded-lg border">

              <table className="min-w-full text-sm">

                <thead className="bg-gray-50 text-[11px] uppercase tracking-wide text-gray-500">

                  <tr>

                    <th className="px-3 py-2 text-left font-semibold w-10">#</th>

                    <th className="px-3 py-2 text-left font-semibold">Clip</th>

                    <th className="px-3 py-2 text-left font-semibold hidden sm:table-cell">Meta</th>

                    <th className="px-3 py-2 text-right font-semibold">Order / Actions</th>

                  </tr>

                </thead>

                <tbody className="divide-y">

                  {clips.map((c, i) => (

                    <tr

                      key={c.id}

                      draggable={!processing}

                      onDragStart={(event) => {

                        event.dataTransfer.effectAllowed = "move";

                        event.dataTransfer.setData("text/plain", String(i));

                      }}

                      onDragOver={(event) => {

                        event.preventDefault();

                        event.dataTransfer.dropEffect = "move";

                      }}

                      onDrop={(event) => {

                        event.preventDefault();

                        const from = Number(event.dataTransfer.getData("text/plain"));

                        if (Number.isInteger(from) && from >= 0 && from < clips.length && from !== i) {

                          setClips((prev) => moveItem(prev, from, i));

                        }

                      }}

                      className={`${i % 2 === 0 ? "bg-white" : "bg-gray-50/40"} cursor-grab transition hover:bg-blue-50/60 active:cursor-grabbing`}

                    >

                      <td className="px-3 py-2 font-mono text-gray-400 tabular-nums"><button type="button" onKeyDown={(e) => { if (e.key === "ArrowUp") { e.preventDefault(); moveClip(i, -1); } if (e.key === "ArrowDown") { e.preventDefault(); moveClip(i, 1); } }} aria-label={`Reorder clip ${i + 1}. Use arrow keys.`} title="Drag to reorder (or arrow keys)" className="mr-1 cursor-grab rounded px-1 text-gray-300 hover:bg-gray-100 hover:text-gray-600">?</button>{i + 1}</td>

                      <td className="px-3 py-2 max-w-[12rem]">

                        <div className="truncate font-medium text-gray-800" title={c.file.name}>{c.file.name}</div>

                        <div className="text-[11px] text-gray-400 sm:hidden font-mono">{fmtSize(c.file.size)}</div>

                      </td>

                      <td className="px-3 py-2 hidden sm:table-cell text-[11px] text-gray-500 font-mono whitespace-nowrap">

                        {c.file.type || "video"} · {fmtSize(c.file.size)}

                      </td>

                      <td className="px-3 py-2">

                        <div className="flex justify-end gap-1.5 flex-wrap items-center">
                          <label className="flex items-center gap-1 text-[11px] text-gray-600"><span>Speed</span>
                            <select value={(c as any).speed ?? 1} onChange={(e)=>setClips(prev=>prev.map(x=>x.id===c.id?({...x, speed:Number(e.target.value)} as any):x))} className="rounded border px-1 py-1 text-[11px]">
                              {[0.5,0.75,1,1.25,1.5,2].map(v=><option key={v} value={v}>{v}x</option>)}
                            </select>
                          </label>
                          <label className="flex items-center gap-1 text-[11px] text-gray-600"><span>Vol</span>
                            <input type="number" min={0} max={3} step={0.1} value={(c as any).volume ?? 1} onChange={(e)=>setClips(prev=>prev.map(x=>x.id===c.id?({...x, volume:Math.max(0,Math.min(3,Number(e.target.value)||0))} as any):x))} className="w-14 rounded border px-1 py-1 text-[11px]" />
                          </label>
                          <label className="flex items-center gap-1 text-[11px] text-gray-600"><input type="checkbox" checked={!!(c as any).reverse} onChange={(e)=>setClips(prev=>prev.map(x=>x.id===c.id?({...x, reverse:e.target.checked} as any):x))} /><span>Reverse</span></label>
                          <button onClick={() => setClips(prev=>{ const idx=prev.findIndex(x=>x.id===c.id); if(idx<0) return prev; const copy=[...prev]; copy.splice(idx+1,0,{...c, id: `${Date.now()}-${Math.random().toString(36).slice(2,8)}`}); return copy; })} className="rounded-md border px-2 py-1 text-xs text-gray-700 hover:bg-gray-50">Duplicate</button>
                          <button onClick={() => {
                            const t = Math.max(0, Math.min((c as any).durationSec || 0, motionPlayheadSec));
                            const firstEnd = t;
                            const secondStart = t;
                            setClips(prev => {
                              const idx = prev.findIndex(x=>x.id===c.id); if (idx < 0) return prev;
                              const a = { ...c, trimEndSec: Math.max(0, ((c as any).durationSec || 0) - firstEnd) };
                              const b = { ...c, id: `${Date.now()}-${Math.random().toString(36).slice(2,8)}`, trimStartSec: secondStart };
                              const copy=[...prev]; copy.splice(idx,1,a,b); return copy;
                            });
                          }} className="rounded-md border px-2 py-1 text-xs text-gray-700 hover:bg-gray-50" title="Split at current playhead (uses clip duration when available)">Split@playhead</button>

                          <button onClick={() => removeClip(c.id)} aria-label={`Remove ${c.file.name}`} className="rounded-md border border-red-200 px-2 py-1 text-xs text-red-600 hover:bg-red-50">Remove</button>

                        </div>

                      </td>

                    </tr>

                  ))}

                </tbody>

              </table>

            </div>

          )}

          <p className="text-[11px] text-gray-400">Clips are trimmed, zoomed, and stitched in order.{" "}

            <InfoTip text={`Zoom follows the audio beat; otherwise a fixed 2.5s cycle. Each clip trims ${trimEndSec}s from its tail.`} label="Clip processing" placement="bottom" />

          </p>

        </section>



        {/* Transitions */}

        <section className="rounded-xl border bg-white p-4 sm:p-5 shadow-sm space-y-4 min-w-0">

          <div className="flex items-center justify-between gap-2 border-b pb-2">

            <h2 className="text-base sm:text-lg font-semibold">② Transitions</h2>

            <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-mono text-blue-700">

              {Math.max(0, clips.length - 1)} gaps

            </span>

          </div>



          <div className="grid gap-4 sm:grid-cols-2">

            <div className="rounded-lg border p-3 space-y-3">

              <TransitionPicker value={defaultTransition} onChange={setDefaultTransition} />

              <label className="block space-y-1">

                <span className="flex items-center gap-1.5 text-[11px] uppercase tracking-wide text-gray-400 font-semibold">

                  Time

                  <InfoTip

                    text="0.1–1.5s. Longer overlaps look smoother but shorten the finished video."

                    label="Transition duration"

                  />

                </span>

                <span className="flex items-center gap-2">

                  <input

                    type="range"

                    min={0.1}

                    max={1.5}

                    step={0.1}

                    value={transitionDuration}

                    onChange={(e) => setTransitionDuration(parseFloat(e.target.value))}

                    className="w-full accent-blue-600"

                  />

                  <span className="w-10 text-right font-mono text-xs tabular-nums">{transitionDuration.toFixed(1)}s</span>

                </span>

              </label>

              <SfxPicker

                value={transitionSfx}

                level={sfxLevel}

                onValueChange={setTransitionSfx}

                onLevelChange={setSfxLevel}

              />

            </div>



            <div className="rounded-lg border p-3 space-y-2">

              <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-wide text-gray-400 font-semibold">

                Per gap

                <InfoTip

                  text="Overrides the default for that boundary. Large jobs also apply these at batch boundaries."

                  label="Per-gap transitions"

                />

              </div>

              {effectiveGaps.length === 0 ? (

                <p className="text-xs text-gray-400">Add two or more clips to set a transition.</p>

              ) : (

                <div className="max-h-56 space-y-1.5 overflow-y-auto scrollbar-autohide pr-1">

                  {effectiveGaps.map((gap, i) => (

                    <div key={i} className="flex items-center gap-2">

                      <span className="w-12 shrink-0 font-mono text-[11px] text-gray-400">{i + 1}→{i + 2}</span>

                      <select

                        value={gap}

                        onChange={(e) => setGapTransition(i, e.target.value)}

                        className="min-w-0 flex-1 rounded-md border border-gray-300 px-2 py-1 text-xs"

                        aria-label={`Transition before clip ${i + 2}`}

                      >

                        {TRANSITION_OPTIONS.map((option) => (

                          <option key={option.id} value={option.id}>{option.label}</option>

                        ))}

                      </select>

                    </div>

                  ))}

                </div>

              )}

            </div>

          </div>

        </section>



        {/* Local overlay */}

        <section className="rounded-xl border bg-white p-4 sm:p-5 shadow-sm min-w-0">

          <div className="flex items-center justify-between gap-2 border-b pb-2">

            <h2 className="text-base sm:text-lg font-semibold">③ Overlays</h2>

            <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-mono text-blue-700">

              {overlayEffect !== "none" || overlayFile ? "On" : "Off"}

            </span>

          </div>

          <div className="pt-3 space-y-4">

            <div className="space-y-2">

              <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-wide text-gray-400 font-semibold">

                Effect <InfoTip text="Visual overlay applied to the video. 'None' keeps the current look." label="Effect overlay" />

              </div>

              <div className="flex flex-wrap gap-2">

                {OVERLAY_EFFECTS.map((opt) => (

                  <button

                    key={opt.id}

                    type="button"

                    onClick={() => setOverlayEffect(opt.id)}

                    className={`rounded-full border px-3 py-1.5 text-xs font-medium transition ${

                      overlayEffect === opt.id ? "border-blue-500 bg-blue-600 text-white" : "border-gray-200 bg-white text-gray-700 hover:bg-gray-50"

                    }`}

                  >

                    {opt.label}

                    <InfoTip text={opt.tip} label={opt.label} focusable={false} />

                  </button>

                ))}

              </div>

            </div>

            <div className="border-t pt-3">

              <OverlayPicker

                file={overlayFile}

                position={overlayPosition}

                size={overlaySize}

                opacity={overlayOpacity}

                onFileChange={setOverlayFile}

                onPositionChange={setOverlayPosition}

                onSizeChange={setOverlaySize}

                onOpacityChange={setOverlayOpacity}

              />

            </div>

          </div>

        </section>



        {/* Reels hook */}
        <section className="rounded-xl border bg-white p-4 sm:p-5 shadow-sm space-y-4 min-w-0">
          <div className="flex items-center justify-between gap-2 border-b pb-2">
            <h2 className="text-base sm:text-lg font-semibold">④ Reels hook</h2>
            <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-mono text-blue-700">
              {hookText.trim() ? "On" : "Off"}
            </span>
          </div>
          <HookTextEditor
            text={hookText}
            duration={hookDuration}
            position={hookPosition}
            onTextChange={setHookText}
            onDurationChange={setHookDuration}
            onPositionChange={setHookPosition}
          />
        </section>



        {/* Audio + settings */}

        <section className="rounded-xl border bg-white p-4 sm:p-5 shadow-sm space-y-4 min-w-0">

          <div className="flex items-center justify-between gap-2 border-b pb-2">

            <h2 className="text-base sm:text-lg font-semibold">⑤ Audio &amp; Parameters</h2>

          </div>



          <div className="overflow-x-auto rounded-lg border">

            <table className="min-w-full text-sm">

              <thead className="bg-gray-50 text-[11px] uppercase tracking-wide text-gray-500">

                <tr>

                  <th className="px-3 py-2 text-left font-semibold">Parameter</th>

                  <th className="px-3 py-2 text-left font-semibold">Symbol</th>

                  <th className="px-3 py-2 text-left font-semibold min-w-[160px]">Control</th>

                  <th className="px-3 py-2 text-right font-semibold">Value</th>

                </tr>

              </thead>

              <tbody className="divide-y">

                <tr className="bg-white">

                  <td className="px-3 py-3 font-medium text-gray-800">Aspect ratio</td>

                  <td className="px-3 py-3 font-mono text-gray-500">r</td>

                  <td className="px-3 py-3">

                    <PlatformAspectPicker value={aspectRatio} onChange={setAspectRatio} className="max-w-sm" />

                  </td>

                  <td className="px-3 py-3 text-right font-mono tabular-nums">{aspectRatio}</td>

                </tr>

                <tr className="bg-gray-50/40">

                  <td className="px-3 py-3 font-medium text-gray-800">Trim tail</td>

                  <td className="px-3 py-3 font-mono text-gray-500">t</td>

                  <td className="px-3 py-3">

                    <input type="range" min={0} max={5} step={0.1} value={trimEndSec} onChange={(e) => setTrimEndSec(parseFloat(e.target.value))} className="w-full accent-purple-600" />

                  </td>

                  <td className="px-3 py-3 text-right font-mono tabular-nums">{trimEndSec.toFixed(1)} s</td>

                </tr>

                <tr className="bg-white">

                  <td className="px-3 py-3 font-medium text-gray-800 align-top">Motion keyframes</td>

                  <td className="px-3 py-3 font-mono text-gray-500 align-top">k</td>

                  <td className="px-3 py-3" colSpan={2}>

                    <div className="mb-2 flex flex-wrap items-center gap-2">
                      <label className="text-[11px] text-gray-600">Apply to:</label>
                      <select
                        value={keyframeClipId}
                        onChange={(e) => setKeyframeClipId(e.target.value)}
                        className="rounded border border-gray-300 px-2 py-1 text-xs"
                      >
                        <option value="">All clips (default)</option>
                        {clips.map((c, i) => (
                          <option key={c.id} value={c.id}>Clip {i + 1}: {c.file.name.slice(0, 28)}</option>
                        ))}
                      </select>
                      {keyframeClipId && perClipKeyframes[keyframeClipId]?.length ? (
                        <button type="button" onClick={() => setPerClipKeyframes((p) => { const n = { ...p }; delete n[keyframeClipId]; return n; })} className="rounded border px-2 py-1 text-[11px]">Clear this clip</button>
                      ) : null}
                    </div>
                    <KeyframeEditor
                      value={keyframeClipId ? (perClipKeyframes[keyframeClipId] || []) : motionKeyframes}
                      onChange={(next) => {
                        if (keyframeClipId) setPerClipKeyframes((p) => ({ ...p, [keyframeClipId]: next }));
                        else setMotionKeyframes(next);
                      }}
                      durationSec={Math.max(1, 12 - trimEndSec)}
                      playheadSec={motionPlayheadSec}
                      onPlayheadChange={setMotionPlayheadSec}
                    />
                    <div className="mt-2 rounded-md border bg-white p-2">
                      <div className="text-[11px] text-gray-500 mb-1">Preview values @ {motionPlayheadSec.toFixed(2)}s (render uses same keyframe/easing logic): scale/pos/opacity applied at export.</div>
                      <div className="text-[11px] text-gray-700 font-mono">
                        {(() => { const k = keyframeClipId ? (perClipKeyframes[keyframeClipId] || []) : motionKeyframes; const v = evalKeyframes(k, motionPlayheadSec); return `scale=${v.scale.toFixed(3)} x=${v.x.toFixed(1)} y=${v.y.toFixed(1)} opacity=${v.opacity.toFixed(2)}`; })()}
                      </div>
                    </div>
                    <p className="mt-1 text-[11px] text-gray-500">Set scale/position/opacity at times (easing between points). Choose “All clips” for one animation, or pick a clip for per-clip keyframes. When set, keyframes override default/beat zoom.</p>

                  </td>

                </tr>

                <tr className="bg-white">

                  <td className="px-3 py-3 font-medium text-gray-800">Language</td>

                  <td className="px-3 py-3 font-mono text-gray-500">ℓ</td>

                  <td className="px-3 py-3">

                    <select value={language} onChange={(e) => setLanguage(e.target.value as Language)} className="w-full max-w-[12rem] rounded-md border border-gray-300 px-2 py-1.5 text-sm">

                      <option value="en">English (en)</option>

                      <option value="sw">Swahili (sw)</option>

                    </select>

                  </td>

                  <td className="px-3 py-3 text-right font-mono tabular-nums">{language}</td>

                </tr>

                <tr className="bg-gray-50/40">

                  <td className="px-3 py-3 font-medium text-gray-800">Zoom cycle</td>

                  <td className="px-3 py-3 font-mono text-gray-500">z</td>

                  <td className="px-3 py-3 text-xs text-gray-500">Auto (beat-synced){" "}

                    <InfoTip text="Beat-synced to attached audio when available (1.0→1.14×), otherwise a fixed 2.5s cycle (1.0→1.12×). Not adjustable here." label="Zoom cycle" placement="bottom" />

                  </td>

                  <td className="px-3 py-3 text-right font-mono tabular-nums">Auto</td>

                </tr>

              </tbody>

            </table>

          </div>



          <div className="rounded-lg border p-3 space-y-3">

            <div className="text-[11px] uppercase tracking-wide text-gray-400 font-semibold">Export quality options</div>

            <label className="flex items-start gap-2 text-sm text-gray-700 cursor-pointer select-none">

              <input type="checkbox" checked={loudnorm} onChange={(e) => setLoudnorm(e.target.checked)} className="mt-0.5" />

              <span>

                <span className="font-medium">Normalize loudness <InfoTip text="Balance voice/music level for social playback (recommended)." label="Loudness" focusable={false} /></span>

              </span>

            </label>

            <label className="flex items-start gap-2 text-sm text-gray-700 cursor-pointer select-none">

              <input type="checkbox" checked={upscale2k} onChange={(e) => setUpscale2k(e.target.checked)} className="mt-0.5" />

              <span>

                <span className="font-medium">YouTube 2K upscale <InfoTip text="Export at higher resolution (e.g. 2560×1440 for 16:9) for sharper YouTube delivery. Slower to render." label="Upscaling" focusable={false} /></span>

              </span>

            </label>

            <label className="flex items-start gap-2 text-sm text-gray-700 cursor-pointer select-none">

              <input type="checkbox" checked={quickPreview} onChange={(e) => setQuickPreview(e.target.checked)} className="mt-0.5" />

              <span>

                <span className="font-medium">Quick low-resolution preview <InfoTip text="Renders a fast 480px-wide draft with every effect still applied. Turn it off for the full-quality final export." label="Quick preview" focusable={false} /></span>

              </span>

            </label>

            <label className="flex items-start gap-2 text-sm text-gray-700 cursor-pointer select-none">

              <input type="checkbox" checked={backgroundRender} onChange={(e) => setBackgroundRender(e.target.checked)} className="mt-0.5" />

              <span>

                <span className="font-medium">Render in background <InfoTip text="Queue the render as a job with live progress and cancellation instead of blocking this page." label="Background render" focusable={false} /></span>

              </span>

            </label>

          </div>



          <div className="rounded-lg border p-3 space-y-3">

            <div className="text-[11px] uppercase tracking-wide text-gray-400 font-semibold">Audio <InfoTip text="Optional. Add a unified audio track, or keep the original audio already in your clips." label="Audio source" /></div>

            <div className="grid grid-cols-3 gap-2">

              <button type="button" onClick={() => setAudioMode("none")} className={`rounded-md border px-3 py-2 text-xs sm:text-sm font-medium ${audioMode === "none" ? "border-gray-800 bg-gray-800 text-white" : "border-gray-200 hover:bg-gray-50"}`}>🎬 Clip audio</button>

              <button type="button" onClick={() => setAudioMode("upload")} className={`rounded-md border px-3 py-2 text-xs sm:text-sm font-medium ${audioMode === "upload" ? "border-gray-800 bg-gray-800 text-white" : "border-gray-200 hover:bg-gray-50"}`}>📁 Upload</button>

              <button type="button" onClick={() => setAudioMode("history")} className={`rounded-md border px-3 py-2 text-xs sm:text-sm font-medium ${audioMode === "history" ? "border-gray-800 bg-gray-800 text-white" : "border-gray-200 hover:bg-gray-50"}`}>🕒 History</button>

            </div>



            {audioMode === "none" ? (

              <p className="text-xs text-gray-500 rounded-md bg-gray-50 border border-gray-100 p-3">
                No extra audio will be added. The clips&apos; original audio will be joined with the video. <InfoTip text="Use this when your clips already have the audio you want. Add an audio track only if you want to replace or overlay it with one unified track." label="Clip audio" placement="bottom" />
              </p>

            ) : audioMode === "upload" ? (

              <div className="space-y-2">

                <DropZone

                  accept="audio/*,.mp3,.wav,.m4a,.aac"

                  label={audioFile ? `Selected: ${audioFile.name} (${fmtSize(audioFile.size)})` : "Drop an audio file here"}

                  hint="MP3, WAV or AAC. Click to browse."

                  rejectMessage="Choose an MP3, WAV or AAC file."

                  disabled={processing}

                  onFiles={(files) => setAudioFile(files[0] ?? null)}

                >
                  <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                    <label className={`inline-flex cursor-pointer items-center rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 transition hover:bg-gray-50 ${processing ? "pointer-events-none opacity-60" : ""}`}>
                      Browse files
                      <input ref={audioInputRef} type="file" accept="audio/*,.mp3,.wav,.m4a,.aac" className="hidden" onChange={(e) => { setAudioFile(e.target.files?.[0] || null); e.target.value = ""; }} />
                    </label>
                    {audioFile && (
                      <button type="button" onClick={() => setAudioFile(null)} disabled={processing} className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-60">
                        Clear
                      </button>
                    )}
                  </div>
                </DropZone>

              </div>

            ) : (

              <div className="space-y-2">

                <select value={selectedAudioUrl} onChange={(e) => selectHistoryAudio(e.target.value)} className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm">

                  <option value="">Select saved audio…</option>

                  {audioHistory.map((a) => (

                    <option key={a.audio_url} value={a.audio_url}>

                      {(a.engine_used || "audio")} — {a.audio_r2_key?.split("/").pop()?.slice(0, 14)}{a.duration_seconds ? ` (${a.duration_seconds.toFixed(1)}s)` : ""}

                    </option>

                  ))}

                </select>

                {selectedAudio && <audio controls preload="metadata" src={selectedAudio.audio_url} className="w-full h-8" />}

                {audioHistory.length === 0 && <p className="text-[11px] text-gray-400">No saved audio. <InfoTip text="Create audio in Speech or Mix Audio, or upload a file." label="Saved audio" placement="bottom" /></p>}

              </div>

            )}

            <p className="text-[11px] text-gray-400">
              {audioMode === "none"
                ? <>Output length follows the joined clips. <InfoTip text="Because no unified audio track is attached, the final video keeps the clips&apos; joined length and audio." label="Video length" placement="bottom" /></>
                : <>Video loops to match audio. <InfoTip text="Output ends with the audio track (-shortest)." label="Video length" placement="bottom" /></>}
            </p>

          </div>

        </section>

      </div>




      <section className="rounded-xl border bg-white p-4 sm:p-5 shadow-sm space-y-4">
        <h2 className="text-base sm:text-lg font-semibold">Text layer / Color / Safe zones / Beats (quick)</h2>
        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-2">
            <div className="text-[11px] uppercase tracking-wide text-gray-400 font-semibold">Text overlay layer (MVP)</div>
            <input value={textOverlay} onChange={(e)=>setTextOverlay(e.target.value)} placeholder="Text overlay (optional)" className="w-full rounded border px-2 py-2 text-sm" />
            <div className="grid grid-cols-3 gap-2">
              <label className="text-xs text-gray-600">Start (s)<input type="number" min={0} step={0.1} value={textOverlayStart} onChange={e=>setTextOverlayStart(Number(e.target.value)||0)} className="mt-1 w-full rounded border px-2 py-1 text-xs" /></label>
              <label className="text-xs text-gray-600">Duration (s)<input type="number" min={0} step={0.1} value={textOverlayDuration} onChange={e=>setTextOverlayDuration(Number(e.target.value)||0)} className="mt-1 w-full rounded border px-2 py-1 text-xs" /></label>
              <label className="text-xs text-gray-600">Size<input type="number" min={16} max={120} step={1} value={textOverlayFontSize} onChange={e=>setTextOverlayFontSize(Number(e.target.value)||42)} className="mt-1 w-full rounded border px-2 py-1 text-xs" /></label>
            </div>
            <div className="flex flex-wrap gap-2 items-end">
              <label className="text-xs text-gray-600">Position
                <select value={textOverlayPosition} onChange={e=>setTextOverlayPosition(e.target.value as any)} className="mt-1 rounded border px-2 py-1 text-xs">
                  <option value="top">Top</option><option value="center">Center</option><option value="bottom">Bottom</option>
                </select>
              </label>
              <label className="text-xs text-gray-600">Color<input type="color" value={textOverlayColor} onChange={e=>setTextOverlayColor(e.target.value)} className="mt-1 block h-8 w-12 rounded border" /></label>
              <label className="flex items-center gap-2 text-xs text-gray-700"><input type="checkbox" checked={chromaKey} onChange={e=>setChromaKey(e.target.checked)} />Green-screen key (basic)</label>
            </div>
          </div>
          <div className="space-y-2">
            <div className="text-[11px] uppercase tracking-wide text-gray-400 font-semibold">Color / fades</div>
            <div className="grid grid-cols-2 gap-2">
              <label className="text-xs text-gray-600">Fade in (s)<input type="number" min={0} max={5} step={0.1} value={fadeInSec} onChange={e=>setFadeInSec(Number(e.target.value)||0)} className="mt-1 w-full rounded border px-2 py-1 text-xs" /></label>
              <label className="text-xs text-gray-600">Fade out (s)<input type="number" min={0} max={5} step={0.1} value={fadeOutSec} onChange={e=>setFadeOutSec(Number(e.target.value)||0)} className="mt-1 w-full rounded border px-2 py-1 text-xs" /></label>
              <label className="text-xs text-gray-600">Brightness<input type="range" min={-0.5} max={0.5} step={0.01} value={brightness} onChange={e=>setBrightness(Number(e.target.value))} className="w-full" /></label>
              <label className="text-xs text-gray-600">Contrast<input type="range" min={0.5} max={2} step={0.01} value={contrast} onChange={e=>setContrast(Number(e.target.value))} className="w-full" /></label>
              <label className="text-xs text-gray-600">Saturation<input type="range" min={0} max={2} step={0.01} value={saturation} onChange={e=>setSaturation(Number(e.target.value))} className="w-full" /></label>
              <label className="flex items-center gap-2 text-xs text-gray-700 mt-5"><input type="checkbox" checked={vignette} onChange={e=>setVignette(e.target.checked)} />Vignette</label>
            </div>
            <div className="flex flex-wrap gap-2 items-center">
              <label className="flex items-center gap-2 text-xs text-gray-700"><input type="checkbox" checked={showSafeZones} onChange={e=>setShowSafeZones(e.target.checked)} />Show safe-zone guide</label>
              <button type="button" className="rounded border px-2 py-1 text-xs hover:bg-gray-50" onClick={()=>{
                const bpm=120; const dur=Math.max(8, clips.reduce((a,c)=>a+Math.max(1,(c as any).durationSec||6),0)); const step=60/bpm; const m:number[]=[]; for(let t=0;t<=dur;t+=step){m.push(Number(t.toFixed(2))); if(m.length>64) break;} setBeatMarkers(m);
              }}>Beat markers (120 BPM)</button>
              <button type="button" className="rounded border px-2 py-1 text-xs hover:bg-gray-50" onClick={async()=>{
                try {
                  const key = audioMode === 'history' ? audioHistory.find(a=>a.audio_url===selectedAudioUrl)?.audio_r2_key : undefined;
                  if (!key) { setError('Select a saved/history audio track to detect BPM (upload-only files need to be saved first).'); return; }
                  setProgress('Detecting BPM...');
                  const { detectBpm } = await import('@/lib/api');
                  const r = await detectBpm(key);
                  const bpm = r.bpm || 120;
                  const step = 60 / Math.max(1, bpm);
                  const m:number[]=[]; for(let t=0;t<=120;t+=step){ m.push(Number(t.toFixed(2))); if(m.length>256) break; }
                  setBeatMarkers(m);
                  setProgress(`Detected ${Math.round(bpm)} BPM`);
                } catch(e:any) { setError(e?.message || 'BPM detect failed'); setProgress(null); }
              }}>Detect BPM (history audio)</button>
              {beatMarkers.length>0 && <span className="text-[11px] text-gray-500">{beatMarkers.length} markers</span>}
            </div>
            {showSafeZones && (
              <div className="relative mt-2 h-28 w-20 rounded border bg-gray-100 overflow-hidden">
                <div className="absolute inset-[8%] border border-dashed border-blue-500/70 pointer-events-none" title="Safe text area"></div>
                <div className="absolute inset-x-[10%] top-[10%] h-[12%] border border-dashed border-emerald-500/70 pointer-events-none" title="Top safe area"></div>
                <div className="absolute inset-x-[10%] bottom-[12%] h-[14%] border border-dashed border-amber-500/70 pointer-events-none" title="Bottom/caption safe area"></div>
                <div className="absolute inset-0 flex items-center justify-center text-[10px] text-gray-500">Safe zones</div>
              </div>
            )}
          </div>
        </div>
      </section>

      <section className="rounded-xl border bg-white p-4 sm:p-5 shadow-sm space-y-3">
        <h2 className="text-base sm:text-lg font-semibold">Cover / Thumbnail (quick)</h2>
        <p className="text-xs text-gray-500">Pick a frame from the first clip to download as a cover image.</p>
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-xs text-gray-600">Time (sec)
            <input type="number" min={0} step={0.1} value={coverTimeSec} onChange={(e)=>setCoverTimeSec(Number(e.target.value)||0)} className="mt-1 w-28 rounded border px-2 py-1 text-xs" />
          </label>
          <button type="button" disabled={coverBusy || clips.length===0} onClick={async()=>{
            if(!clips[0]) return;
            setCoverBusy(true); setError(null);
            try {
              const blob = await extractVideoFrame({ clip: clips[0].file, timestamp_sec: coverTimeSec });
              const url = URL.createObjectURL(blob);
              if (coverUrl) URL.revokeObjectURL(coverUrl);
              setCoverUrl(url);
            } catch(e:any) { setError(e?.message || "Failed to extract cover frame"); }
            finally { setCoverBusy(false); }
          }} className="rounded-md border px-3 py-2 text-xs font-medium hover:bg-gray-50 disabled:opacity-40">{coverBusy ? "Extracting..." : "Extract frame"}</button>
          {coverUrl && <a href={coverUrl} download={`cover_${coverTimeSec.toFixed(2)}s.jpg`} className="rounded-md border border-blue-300 px-3 py-2 text-xs font-medium text-blue-700 hover:bg-blue-50">Download cover JPG</a>}
        </div>
        {coverUrl && (
          // eslint-disable-next-line @next/next/no-img-element -- blob URL preview; next/image optimization not applicable
          <img src={coverUrl} alt="Cover preview" className="max-h-48 rounded border object-contain bg-black/5" />
        )}
      </section>
      {/* Process & output */}

      <section className="rounded-xl border bg-white p-4 sm:p-5 shadow-sm space-y-4">

        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 border-b pb-2">

          <h2 className="text-base sm:text-lg font-semibold">⑤ Process &amp; Export</h2>

          <span className="text-[11px] font-mono text-gray-400">

            {clips.length > 0 && (audioMode === "none" || (audioMode === "upload" && audioFile) || (audioMode === "history" && selectedAudioUrl)) ? "Ready" : "Not ready"} <InfoTip text="Clips are selected. Audio is optional - add a track or keep the clips&apos; original audio." label="Readiness" placement="bottom" />

          </span>

        </div>



        {error && <p className="rounded-md bg-red-50 border border-red-100 p-2 text-sm text-red-700">{error}</p>}



        <button

          onClick={process}

          disabled={processing || clips.length === 0 || (audioMode === "upload" ? !audioFile : audioMode === "history" ? !selectedAudioUrl : false)}

          className="rounded-md bg-purple-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-purple-700 disabled:opacity-50 disabled:cursor-not-allowed"

        >

          {processing ? <>Processing… <InfoTip text="Trim → zoom → transition → overlay → mux." label="Processing steps" placement="bottom" focusable={false} /></> : "Process video"}

        </button>



        {processing && (

          <>
            <p className="text-xs text-amber-600 font-mono">

              {progress || "Rendering…"} <InfoTip text="Running FFmpeg on CPU. Large jobs run in smaller batches to avoid failures." label="Rendering" placement="bottom" />

            </p>
            <div className="mt-2">
              <ProgressBar active={processing} label={progress || "Processing…"} height={6} />
            </div>
          </>

        )}



        {result && (

          <div className="rounded-lg bg-green-50 border border-green-200 p-4 space-y-3">

            <div className="flex items-center justify-between gap-2 flex-wrap">

              <p className="text-sm font-semibold text-green-800">âœ… Video rendered</p>

              <span className="text-xs font-mono text-green-700 bg-green-100 px-2 py-0.5 rounded">

                n={result.clips_processed ?? clips.length} · T={result.duration_seconds ? result.duration_seconds.toFixed(2) + "s" : "—"}

              </span>

            </div>

            <video controls preload="metadata" src={result.video_url} style={{ aspectRatio: aspectRatio.replace(":", " / ") }} className="mx-auto block max-h-[70vh] max-w-full rounded-lg bg-transparent" />

            <div className="flex items-center gap-3 flex-wrap">

              <a href={result.video_url} download={`stitched-${result.video_r2_key?.split("/").pop() || "output.mp4"}`} className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-blue-700">â¬‡ Download MP4</a>

              <Link

                href={`/animated-captions?video_url=${encodeURIComponent(result.video_url)}`}

                className="rounded-md border border-purple-300 px-3 py-1.5 text-xs font-medium text-purple-700 transition hover:bg-purple-50"

              >

                Add captions →

              </Link>

              {result.video_r2_key && (

                <Link

                  href={`/cut?tab=video&key=${encodeURIComponent(result.video_r2_key)}`}

                  className="rounded-md border border-blue-300 px-3 py-1.5 text-xs font-medium text-blue-700 transition hover:bg-blue-50"

                >

                  Cut segment →

                </Link>

              )}

              <span className="text-[11px] text-gray-500 font-mono truncate max-w-full">{result.video_r2_key || "video output"}</span>

            </div>

          </div>
        )}

      </section>

    </div>

  );

}


export default function TrimmingAndZoomingPage() {
  return <RequireAuth><Suspense fallback={<div className="p-6 text-sm text-gray-500">Loading…</div>}><TrimmingAndZoomingPageInner /></Suspense></RequireAuth>;
}
