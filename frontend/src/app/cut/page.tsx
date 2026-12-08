"use client";

import RequireAuth from "@/components/RequireAuth";
import DropZone from "@/components/DropZone";
import InfoTip from "@/components/InfoTip";
import {
  clearTokenIfAuthError,
  cutAudio,
  cutVideo,
  type AudioCutResult,
  type VideoCutResult,
} from "@/lib/api";
import { downloadUrl } from "@/lib/download";
import { fmtSize } from "@/lib/format";
import {
  addDeliverable,
  loadDeliverables,
  loadSpeechHistory,
  loadVideoHistory,
} from "@/lib/history";
import { AUDIO_ACCEPT, fileMatchesAccept, VIDEO_ACCEPT } from "@/lib/media";
import { moveItem } from "@/lib/reorder";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";

type Tab = "video" | "audio";

interface SourceOption {
  key: string;
  label: string;
}

/** One file waiting in the cut queue; ids keep React keys stable across drags. */
interface QueueItem {
  id: string;
  file: File;
}

interface CutOutcome {
  kind: Tab;
  url: string;
  key: string;
  /** File name or saved key the result came from. */
  label: string;
  duration?: number;
  removedStart?: number;
  removedEnd?: number;
  requestedStart?: number;
  requestedEnd?: number;
  beatSnapped?: boolean;
}

interface CutFailure {
  label: string;
  message: string;
}

let queueSeq = 0;
function toQueueItem(file: File): QueueItem {
  queueSeq += 1;
  return { id: `q${queueSeq}`, file };
}

const BEAT_SNAP_EPSILON_SEC = 0.01;

const QUICK_RANGES = [
  { label: "0–5s", start: "0", end: "5" },
  { label: "5–10s", start: "5", end: "10" },
  { label: "10–15s", start: "10", end: "15" },
  { label: "30–35s", start: "30", end: "35" },
];

function messageFrom(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function parseRange(startText: string, endText: string): { start: number; end: number } {
  if (!startText.trim() || !endText.trim()) {
    throw new Error("Enter both the start and end of the part to remove.");
  }
  const start = Number(startText);
  const end = Number(endText);
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    throw new Error("Times must be valid numbers.");
  }
  if (start < 0 || end < 0) {
    throw new Error("Times cannot be negative.");
  }
  if (end <= start) {
    throw new Error("The end time must be greater than the start time.");
  }
  return { start, end };
}

function uniqueOptions(options: SourceOption[]): SourceOption[] {
  const seen = new Set<string>();
  return options.filter((option) => {
    if (seen.has(option.key)) return false;
    seen.add(option.key);
    return true;
  });
}

export default function CutPage() {
  return (
    <RequireAuth>
      <Suspense fallback={<div className="p-6 text-sm text-gray-500">Loading…</div>}>
        <CutInner />
      </Suspense>
    </RequireAuth>
  );
}

function CutInner() {
  const searchParams = useSearchParams();
  // Handoff from other pages: /cut?tab=video&key=<r2 key> prefills the saved-key input.
  const handoffApplied = useRef(false);

  const [tab, setTab] = useState<Tab>(() => (searchParams.get("tab") === "audio" ? "audio" : "video"));

  const [videoQueue, setVideoQueue] = useState<QueueItem[]>([]);
  const [videoKey, setVideoKey] = useState("");
  const [videoStart, setVideoStart] = useState("0");
  const [videoEnd, setVideoEnd] = useState("5");

  const [audioQueue, setAudioQueue] = useState<QueueItem[]>([]);
  const [audioKey, setAudioKey] = useState("");
  const [audioStart, setAudioStart] = useState("0");
  const [audioEnd, setAudioEnd] = useState("5");

  const [topic, setTopic] = useState("Cut");
  const [language, setLanguage] = useState<"en" | "sw">("en");
  const [snapToBeat, setSnapToBeat] = useState(true);

  const [savedVideos, setSavedVideos] = useState<SourceOption[]>([]);
  const [savedAudio, setSavedAudio] = useState<SourceOption[]>([]);

  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [failures, setFailures] = useState<CutFailure[]>([]);
  const [outcomes, setOutcomes] = useState<CutOutcome[]>([]);

  const fileInputRef = useRef<HTMLInputElement>(null);

  // Apply a ?key= handoff once (other pages link here with an r2 key).
  useEffect(() => {
    if (handoffApplied.current) return;
    const key = searchParams.get("key");
    if (!key) {
      handoffApplied.current = true;
      return;
    }
    handoffApplied.current = true;
    if (searchParams.get("tab") === "audio") setAudioKey(key);
    else setVideoKey(key);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  useEffect(() => {
    const deliverables = loadDeliverables();
    setSavedVideos(
      uniqueOptions([
        ...loadVideoHistory()
          .filter((item) => item.video_r2_key)
          .map((item) => ({
            key: item.video_r2_key as string,
            label: item.topic || item.video_r2_key || "Saved video",
          })),
        ...deliverables
          .filter((item) => item.r2_key && item.meta?.media_type !== "audio")
          .map((item) => ({ key: item.r2_key as string, label: item.title })),
      ])
    );
    setSavedAudio(
      uniqueOptions([
        ...loadSpeechHistory()
          .filter((item) => item.audio_r2_key)
          .map((item) => ({
            key: item.audio_r2_key,
            label: item.topic || item.audio_r2_key,
          })),
        ...deliverables
          .filter((item) => item.r2_key && item.meta?.media_type === "audio")
          .map((item) => ({ key: item.r2_key as string, label: item.title })),
      ])
    );
  }, []);

  const isVideo = tab === "video";
  const start = isVideo ? videoStart : audioStart;
  const end = isVideo ? videoEnd : audioEnd;
  const setStart = isVideo ? setVideoStart : setAudioStart;
  const setEnd = isVideo ? setVideoEnd : setAudioEnd;
  const queue = isVideo ? videoQueue : audioQueue;
  const setQueue = isVideo ? setVideoQueue : setAudioQueue;
  const sourceKey = isVideo ? videoKey : audioKey;
  const setSourceKey = isVideo ? setVideoKey : setAudioKey;
  const accept = isVideo ? VIDEO_ACCEPT : AUDIO_ACCEPT;

  const sourceConflict = queue.length > 0 && sourceKey.trim().length > 0;

  const canSubmit = useMemo(() => {
    if (busy || sourceConflict) return false;
    return queue.length > 0 || sourceKey.trim().length > 0;
  }, [busy, queue.length, sourceConflict, sourceKey]);

  const switchTab = (next: Tab) => {
    if (busy) return;
    if (next === "video") {
      setAudioQueue([]);
      setAudioKey("");
    } else {
      setVideoQueue([]);
      setVideoKey("");
    }
    setTab(next);
    setError(null);
    setFailures([]);
    setOutcomes([]);
    setProgress(null);
  };

  /** Add dropped/chose files to the active tab's queue, skipping mismatches. */
  const addFiles = (files: FileList | File[] | null | undefined) => {
    if (busy || !files) return;
    const list = Array.from(files);
    const accepted = list.filter((file) => fileMatchesAccept(file, accept));
    if (accepted.length > 0) {
      setQueue((previous) => [...previous, ...accepted.map(toQueueItem)]);
      setError(null);
    }
  };

  /**
   * Cut every queued file in order (or the single saved key), collecting
   * per-item results so one failure never hides the others.
   */
  const handleCut = async () => {
    const jobs: { file?: File; key?: string; label: string }[] =
      queue.length > 0
        ? queue.map((item) => ({ file: item.file, label: item.file.name }))
        : [{ key: sourceKey.trim(), label: sourceKey.trim() }];

    if (jobs.length === 0 || !jobs[0].file && !jobs[0].key) {
      setError(`Choose a ${isVideo ? "video" : "audio"} file or a saved ${isVideo ? "video" : "audio"} key.`);
      return;
    }
    if (queue.length > 0 && sourceKey.trim()) {
      setError("Choose files or a saved key, not both.");
      return;
    }
    let range: { start: number; end: number };
    try {
      range = parseRange(start, end);
    } catch (e) {
      setError(messageFrom(e, "Invalid time range"));
      return;
    }

    setBusy(true);
    setError(null);
    setFailures([]);
    setOutcomes([]);
    setProgress({ done: 0, total: jobs.length });

    const collected: CutOutcome[] = [];
    const failed: CutFailure[] = [];
    try {
      for (let i = 0; i < jobs.length; i++) {
        const job = jobs[i];
        setProgress({ done: i, total: jobs.length });
        try {
          const result: VideoCutResult | AudioCutResult = isVideo
            ? await cutVideo({
                file: job.file,
                video_r2_key: job.key || null,
                remove_start_sec: range.start,
                remove_end_sec: range.end,
                snap_to_beat: snapToBeat,
                topic: topic.trim() || "Cut",
                language,
              })
            : await cutAudio({
                file: job.file,
                audio_r2_key: job.key || null,
                remove_start_sec: range.start,
                remove_end_sec: range.end,
                snap_to_beat: snapToBeat,
                topic: topic.trim() || "Cut",
                language,
              });
          const url = isVideo ? (result as VideoCutResult).video_url : (result as AudioCutResult).audio_url;
          const r2Key = isVideo ? (result as VideoCutResult).video_r2_key : (result as AudioCutResult).audio_r2_key;
          const adjustedStart = result.removed_start_sec ?? range.start;
          const adjustedEnd = result.removed_end_sec ?? range.end;
          const beatSnapped =
            snapToBeat &&
            (Math.abs(adjustedStart - range.start) > BEAT_SNAP_EPSILON_SEC ||
              Math.abs(adjustedEnd - range.end) > BEAT_SNAP_EPSILON_SEC);
          addDeliverable({
            kind: "cut",
            title: `Cut ${isVideo ? "video" : "audio"} · ${topic.trim() || "Untitled"}`,
            url,
            r2_key: r2Key,
            meta: {
              media_type: isVideo ? "video" : "audio",
              duration_seconds: result.duration_seconds,
              removed_start_sec: result.removed_start_sec,
              removed_end_sec: result.removed_end_sec,
            },
          });
          collected.push({
            kind: tab,
            url,
            key: r2Key,
            label: job.label,
            duration: result.duration_seconds,
            removedStart: adjustedStart,
            removedEnd: adjustedEnd,
            requestedStart: range.start,
            requestedEnd: range.end,
            beatSnapped,
          });
          setOutcomes([...collected]);
        } catch (e) {
          clearTokenIfAuthError(e);
          failed.push({ label: job.label, message: messageFrom(e, `${isVideo ? "Video" : "Audio"} cut failed`) });
          setFailures([...failed]);
        }
      }
    } finally {
      setBusy(false);
      setProgress(null);
    }
    if (collected.length === 0 && failed.length > 0) {
      setError(failed[0].message);
    }
  };

  const resetForm = () => {
    setVideoQueue([]);
    setVideoKey("");
    setAudioQueue([]);
    setAudioKey("");
    setOutcomes([]);
    setFailures([]);
    setProgress(null);
    setError(null);
  };

  const removeQueueItem = (id: string) => {
    setQueue((previous) => previous.filter((item) => item.id !== id));
  };

  /** Drag a queue card to a new position (mirrors the Photos page pattern). */
  const dragIndexRef = useRef<number | null>(null);
  const onCardDragStart = (index: number) => (event: React.DragEvent) => {
    dragIndexRef.current = index;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", String(index));
  };
  const onCardDragOver = (event: React.DragEvent) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  };
  const moveQueue = (index: number, direction: -1 | 1) => {
    setQueue((previous) => moveItem(previous, index, index + direction));
  };

  const onCardDrop = (index: number) => (event: React.DragEvent) => {
    event.preventDefault();
    const from = dragIndexRef.current;
    dragIndexRef.current = null;
    if (from === null) return;
    const raw = event.dataTransfer.getData("text/plain");
    const source = raw === "" ? from : Number(raw);
    if (!Number.isInteger(source) || source === index) return;
    setQueue((previous) => moveItem(previous, source, index));
  };

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6 px-4 py-8">
      <div>
        <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">🪄 Cut a segment</h1>
        <p className="mt-2 text-sm text-gray-600 sm:text-base">
          Remove a piece of a video or audio file and keep the rest.{" "}
          <InfoTip
            label="How cutting works"
            text="Enter the start and end time of the part you want gone. The app keeps everything before and after it, then joins the remaining pieces into one file. Beat snapping nudges each edge to a clean beat and zero crossing so the join does not click."
          />
        </p>
      </div>

      <div className="grid grid-cols-2 gap-2 border-b border-gray-200" role="tablist" aria-label="Media type">
        <button
          type="button"
          role="tab"
          aria-selected={isVideo}
          disabled={busy}
          onClick={() => switchTab("video")}
          className={`flex items-center justify-center gap-2 border-b-2 px-4 py-2.5 text-sm font-semibold transition disabled:opacity-60 ${
            isVideo
              ? "border-blue-600 text-blue-700"
              : "border-transparent text-gray-500 hover:text-gray-700"
          }`}
        >
          🎬 Video
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={!isVideo}
          disabled={busy}
          onClick={() => switchTab("audio")}
          className={`flex items-center justify-center gap-2 border-b-2 px-4 py-2.5 text-sm font-semibold transition disabled:opacity-60 ${
            !isVideo
              ? "border-blue-600 text-blue-700"
              : "border-transparent text-gray-500 hover:text-gray-700"
          }`}
        >
          🎵 Audio
        </button>
      </div>

      <section className="space-y-4 rounded-xl border bg-white p-4 shadow-sm sm:p-5">
        <div>
          <h2 className="text-base font-semibold text-gray-900">1. Choose the {isVideo ? "video" : "audio"} files</h2>
          <p className="mt-1 text-xs text-gray-500">
            Drop one or more files here, or paste a key from My Files / your saved speech. The same settings are applied
            to every queued file, one after another.
          </p>
        </div>

        <DropZone
          accept={accept}
          disabled={busy}
          label={`Drag & drop ${isVideo ? "video" : "audio"} files here`}
          hint={`${
            isVideo ? "MP4, MOV or WebM" : "MP3, WAV, M4A, OGG, FLAC, AAC or WebM"
          } — multiple files are queued in order. Click anywhere here to browse.`}
          describeReject={(rejected) => {
            const names = rejected.map((file) => file.name).join(", ");
            const allOtherKind = rejected.every((file) =>
              fileMatchesAccept(file, isVideo ? AUDIO_ACCEPT : VIDEO_ACCEPT)
            );
            return allOtherKind
              ? `Those look like ${isVideo ? "audio" : "video"} files. Switch to the ${isVideo ? "Audio" : "Video"} tab to cut them.`
              : `Skipped ${rejected.length === 1 ? names : `${rejected.length} files`} — only ${
                  isVideo ? "video" : "audio"
                } files can be cut here.`;
          }}
          onActivate={() => fileInputRef.current?.click()}
          onFiles={(files) => {
            setQueue((previous) => [...previous, ...files.map(toQueueItem)]);
            setError(null);
          }}
          className="space-y-3"
        >
          <button
            type="button"
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
            className="mt-3 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 transition hover:bg-gray-50 disabled:opacity-60"
          >
            Browse files
          </button>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={accept}
            className="hidden"
            onChange={(e) => {
              addFiles(e.target.files);
              e.target.value = "";
            }}
          />
        </DropZone>

        {queue.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                Queue · {queue.length} {queue.length === 1 ? "file" : "files"}
              </h3>
              <button
                type="button"
                disabled={busy}
                onClick={() => setQueue([])}
                className="text-xs text-gray-500 underline-offset-2 hover:text-gray-700 hover:underline disabled:opacity-50"
              >
                Clear all
              </button>
            </div>
            <ul className="space-y-2">
              {queue.map((item, index) => (
                <li
                  key={item.id}
                  draggable={!busy}
                  onDragStart={onCardDragStart(index)}
                  onDragOver={onCardDragOver}
                  onDrop={onCardDrop(index)}
                  onDragEnd={() => {
                    dragIndexRef.current = null;
                  }}
                  className={`flex items-center gap-3 rounded-lg border bg-white px-3 py-2.5 transition ${
                    busy ? "opacity-70" : "cursor-grab hover:border-blue-300 hover:shadow-sm active:cursor-grabbing"
                  }`}
                >
                  <span aria-hidden className="shrink-0 select-none text-sm text-gray-400" title="Drag to reorder">
                    ⠿
                  </span>
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-50 text-xs font-semibold text-blue-700">
                    {index + 1}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm text-gray-800" title={item.file.name}>
                      {item.file.name}
                    </span>
                    <span className="block text-xs text-gray-500">{fmtSize(item.file.size)}</span>
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => removeQueueItem(item.id)}
                    aria-label={`Remove ${item.file.name} from queue`}
                    className="shrink-0 rounded-md px-2 py-1 text-xs text-gray-500 transition hover:bg-red-50 hover:text-red-600 disabled:opacity-50"
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
            <p className="text-xs text-gray-400">Drag a row to change the order files are processed in.</p>
          </div>
        )}

        <div>
          <label htmlFor={`cut-${tab}-key`} className="mb-1 block text-xs font-medium text-gray-600">
            Or saved {isVideo ? "video" : "audio"} key
          </label>
          <input
            id={`cut-${tab}-key`}
            list={`saved-cut-${tab}`}
            value={sourceKey}
            onChange={(e) => setSourceKey(e.target.value)}
            placeholder={isVideo ? "video/20261130/Video_ENG_Topic_....mp4" : "audio/20261130/Speech_ENG_Topic_....mp3"}
            className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
          />
          <datalist id={`saved-cut-${tab}`}>
            {(isVideo ? savedVideos : savedAudio).map((option) => (
              <option key={option.key} value={option.key} label={option.label} />
            ))}
          </datalist>
          {(isVideo ? savedVideos : savedAudio).length === 0 && (
            <p className="mt-1 text-xs text-gray-400">No saved {isVideo ? "videos" : "audio"} yet — upload a file instead.</p>
          )}
        </div>
        {sourceConflict && (
          <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-700">
            Use either queued files or a saved key, not both. Clear one to continue.
          </p>
        )}
      </section>

      <section className="space-y-4 rounded-xl border bg-white p-4 shadow-sm sm:p-5">
        <div>
          <h2 className="text-base font-semibold text-gray-900">2. Choose what to remove</h2>
          <p className="mt-1 text-xs text-gray-500">
            Times are in seconds, measured from the start of the file. With beat snapping on, each edge may move up to 0.35s to land on a beat.
          </p>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-gray-600">Remove from (sec)</span>
            <input
              type="number"
              min={0}
              step="0.1"
              value={start}
              onChange={(e) => setStart(e.target.value)}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-gray-600">Remove to (sec)</span>
            <input
              type="number"
              min={0}
              step="0.1"
              value={end}
              onChange={(e) => setEnd(e.target.value)}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
            />
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-gray-500">Quick picks:</span>
          {QUICK_RANGES.map((range) => (
            <button
              key={range.label}
              type="button"
              onClick={() => {
                setStart(range.start);
                setEnd(range.end);
              }}
              className="rounded-full border border-gray-200 px-2.5 py-1 text-xs text-gray-600 hover:bg-gray-50"
            >
              {range.label}
            </button>
          ))}
        </div>
        <div className="flex items-start gap-2 rounded-lg bg-gray-50 px-3 py-2">
          <input
            id="cut-snap-beat"
            type="checkbox"
            checked={snapToBeat}
            onChange={(e) => setSnapToBeat(e.target.checked)}
            disabled={busy}
            className="mt-0.5 h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
          />
          <label htmlFor="cut-snap-beat" className="flex-1 text-xs text-gray-600">
            <span className="font-medium text-gray-700">Snap cuts to the beat</span> — nudges each edge to the nearest beat/onset and zero crossing so the join stays clean.
          </label>
          <InfoTip
            label="Beat snapping"
            text="The app listens to the audio around each cut point and moves the edge by up to 0.35 seconds to the nearest beat. It then lands on a zero crossing so the remaining audio joins without a click. Turn this off to cut at the exact times you typed."
          />
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-gray-600">File name label</span>
            <input
              value={topic}
              maxLength={40}
              onChange={(e) => setTopic(e.target.value)}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
              placeholder="Cut"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-gray-600">Language</span>
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value as "en" | "sw")}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
            >
              <option value="en">English</option>
              <option value="sw">Swahili</option>
            </select>
          </label>
        </div>
      </section>

      <div className="flex flex-col gap-3 sm:flex-row sm:justify-between sm:items-center">
        <button
          type="button"
          disabled={!canSubmit}
          onClick={() => void handleCut()}
          className="w-full rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-gray-300 sm:w-auto"
        >
          {busy ? (
            <span className="flex items-center justify-center gap-2">
              <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
              </svg>
              {progress
                ? `Cutting ${progress.done + 1} of ${progress.total}…`
                : "Cutting…"}
            </span>
          ) : queue.length > 1 ? (
            `Cut ${queue.length} files`
          ) : (
            `Cut ${isVideo ? "video" : "audio"}`
          )}
        </button>
        {(outcomes.length > 0 || failures.length > 0) && (
          <button
            type="button"
            onClick={resetForm}
            disabled={busy}
            className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-60"
          >
            Cut another
          </button>
        )}
        <span className="text-xs text-gray-500">Longer files may take a moment.</span>
      </div>

      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700">
          <span className="shrink-0">⚠️</span>
          <span>{error}</span>
        </div>
      )}

      {(outcomes.length > 0 || failures.length > 0) && (
        <section className="space-y-3 rounded-xl border bg-white p-4 shadow-sm sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-3">
            <h2 className="text-base font-semibold text-green-700">
              Done — {outcomes.length} {outcomes.length === 1 ? "file" : "files"} cut
              {failures.length > 0 && `, ${failures.length} failed`}
            </h2>
          </div>

          {failures.length > 0 && (
            <ul className="space-y-1.5">
              {failures.map((failure) => (
                <li
                  key={failure.label}
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
                >
                  <span className="shrink-0">⚠️</span>
                  <span className="min-w-0">
                    <span className="font-medium">{failure.label}</span> — {failure.message}
                  </span>
                </li>
              ))}
            </ul>
          )}

          <ul className="space-y-4">
            {outcomes.map((item, index) => (
              <li key={`${item.key}_${index}`} className="space-y-3 border-b border-gray-100 pb-4 last:border-0 last:pb-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="truncate text-sm font-semibold text-gray-900" title={item.label}>
                    {outcomes.length > 1 && (
                      <span className="mr-2 inline-flex h-5 w-5 items-center justify-center rounded-full bg-blue-50 text-xs text-blue-700">
                        {index + 1}
                      </span>
                    )}
                    {item.label}
                  </h3>
                  <span className="truncate rounded-full bg-gray-100 px-2.5 py-0.5 text-xs font-mono text-gray-600 max-w-[200px]" title={item.key}>
                    {item.key}
                  </span>
                </div>
                <div className="flex flex-wrap gap-2 text-xs text-gray-600">
                  {typeof item.duration === "number" && (
                    <span className="rounded-full bg-blue-50 px-2.5 py-1">Length {item.duration.toFixed(1)}s</span>
                  )}
                  {typeof item.removedStart === "number" && typeof item.removedEnd === "number" && (
                    <span className="rounded-full bg-red-50 px-2.5 py-1" title="The exact range removed after snapping">
                      Removed {item.removedStart.toFixed(2)}–{item.removedEnd.toFixed(2)}s
                    </span>
                  )}
                  {item.beatSnapped &&
                    typeof item.requestedStart === "number" &&
                    typeof item.requestedEnd === "number" && (
                      <span className="rounded-full bg-amber-50 px-2.5 py-1 text-amber-700" title="Beat snapping moved the edges to the nearest beat and zero crossing">
                        Beat-snapped from {item.requestedStart.toFixed(2)}–{item.requestedEnd.toFixed(2)}s
                      </span>
                    )}
                </div>
                {item.kind === "video" ? (
                  <video src={item.url} controls playsInline preload="metadata" className="mx-auto block max-h-[70vh] max-w-full rounded-lg bg-transparent" />
                ) : (
                  <audio src={item.url} controls preload="metadata" className="h-10 w-full" />
                )}
                <div className="flex flex-wrap gap-3">
                  <button
                    type="button"
                    onClick={() => void downloadUrl(item.url, item.key.split("/").pop() || "cut.mp4")}
                    className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
                  >
                    Download
                  </button>
                  <a
                    href={item.url}
                    target="_blank"
                    rel="noreferrer"
                    className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
                  >
                    Open in new tab
                  </a>
                </div>
              </li>
            ))}
          </ul>
          <p className="text-xs text-gray-500">Saved to My Files under Cut Segments.</p>
        </section>
      )}
    </div>
  );
}
