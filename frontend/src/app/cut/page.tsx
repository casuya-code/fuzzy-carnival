"use client";

import RequireAuth from "@/components/RequireAuth";
import InfoTip from "@/components/InfoTip";
import {
  clearTokenIfAuthError,
  cutAudio,
  cutVideo,
  type AudioCutResult,
  type VideoCutResult,
} from "@/lib/api";
import { downloadUrl } from "@/lib/download";
import {
  addDeliverable,
  loadDeliverables,
  loadSpeechHistory,
  loadVideoHistory,
} from "@/lib/history";
import { useEffect, useMemo, useState } from "react";

type Tab = "video" | "audio";

interface SourceOption {
  key: string;
  label: string;
}

interface CutOutcome {
  kind: Tab;
  url: string;
  key: string;
  duration?: number;
  removedStart?: number;
  removedEnd?: number;
  requestedStart?: number;
  requestedEnd?: number;
  beatSnapped?: boolean;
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
      <CutInner />
    </RequireAuth>
  );
}

function CutInner() {
  const [tab, setTab] = useState<Tab>("video");

  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoKey, setVideoKey] = useState("");
  const [videoStart, setVideoStart] = useState("0");
  const [videoEnd, setVideoEnd] = useState("5");

  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [audioKey, setAudioKey] = useState("");
  const [audioStart, setAudioStart] = useState("0");
  const [audioEnd, setAudioEnd] = useState("5");

  const [topic, setTopic] = useState("Cut");
  const [language, setLanguage] = useState<"en" | "sw">("en");
  const [snapToBeat, setSnapToBeat] = useState(true);

  const [savedVideos, setSavedVideos] = useState<SourceOption[]>([]);
  const [savedAudio, setSavedAudio] = useState<SourceOption[]>([]);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<CutOutcome | null>(null);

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

  const sourceConflict = isVideo
    ? Boolean(videoFile && videoKey.trim())
    : Boolean(audioFile && audioKey.trim());

  const canSubmit = useMemo(() => {
    if (busy || sourceConflict) return false;
    return isVideo ? Boolean(videoFile || videoKey.trim()) : Boolean(audioFile || audioKey.trim());
  }, [audioFile, audioKey, busy, isVideo, sourceConflict, videoFile, videoKey]);

  const switchTab = (next: Tab) => {
    if (busy) return;
    if (next === "video") {
      setAudioFile(null);
      setAudioKey("");
    } else {
      setVideoFile(null);
      setVideoKey("");
    }
    setTab(next);
    setError(null);
    setOutcome(null);
  };

  const handleVideo = async () => {
    if (!videoFile && !videoKey.trim()) {
      setError("Choose a video file or a saved video key.");
      return;
    }
    if (videoFile && videoKey.trim()) {
      setError("Choose a file or a saved key, not both.");
      return;
    }
    let range: { start: number; end: number };
    try {
      range = parseRange(videoStart, videoEnd);
    } catch (e) {
      setError(messageFrom(e, "Invalid time range"));
      return;
    }

    setBusy(true);
    setError(null);
    setOutcome(null);
    try {
      const result: VideoCutResult = await cutVideo({
        file: videoFile,
        video_r2_key: videoKey.trim() || null,
        remove_start_sec: range.start,
        remove_end_sec: range.end,
        snap_to_beat: snapToBeat,
        topic: topic.trim() || "Cut",
        language,
      });
      const adjustedStart = result.removed_start_sec ?? range.start;
      const adjustedEnd = result.removed_end_sec ?? range.end;
      const beatSnapped =
        snapToBeat &&
        (Math.abs(adjustedStart - range.start) > BEAT_SNAP_EPSILON_SEC ||
          Math.abs(adjustedEnd - range.end) > BEAT_SNAP_EPSILON_SEC);
      addDeliverable({
        kind: "cut",
        title: `Cut video · ${topic.trim() || "Untitled"}`,
        url: result.video_url,
        r2_key: result.video_r2_key,
        meta: {
          media_type: "video",
          duration_seconds: result.duration_seconds,
          removed_start_sec: result.removed_start_sec,
          removed_end_sec: result.removed_end_sec,
        },
      });
      setOutcome({
        kind: "video",
        url: result.video_url,
        key: result.video_r2_key,
        duration: result.duration_seconds,
        removedStart: adjustedStart,
        removedEnd: adjustedEnd,
        requestedStart: range.start,
        requestedEnd: range.end,
        beatSnapped,
      });
    } catch (e) {
      clearTokenIfAuthError(e);
      setError(messageFrom(e, "Video cut failed"));
    } finally {
      setBusy(false);
    }
  };

  const handleAudio = async () => {
    if (!audioFile && !audioKey.trim()) {
      setError("Choose an audio file or a saved audio key.");
      return;
    }
    if (audioFile && audioKey.trim()) {
      setError("Choose a file or a saved key, not both.");
      return;
    }
    let range: { start: number; end: number };
    try {
      range = parseRange(audioStart, audioEnd);
    } catch (e) {
      setError(messageFrom(e, "Invalid time range"));
      return;
    }

    setBusy(true);
    setError(null);
    setOutcome(null);
    try {
      const result: AudioCutResult = await cutAudio({
        file: audioFile,
        audio_r2_key: audioKey.trim() || null,
        remove_start_sec: range.start,
        remove_end_sec: range.end,
        snap_to_beat: snapToBeat,
        topic: topic.trim() || "Cut",
        language,
      });
      const adjustedStart = result.removed_start_sec ?? range.start;
      const adjustedEnd = result.removed_end_sec ?? range.end;
      const beatSnapped =
        snapToBeat &&
        (Math.abs(adjustedStart - range.start) > BEAT_SNAP_EPSILON_SEC ||
          Math.abs(adjustedEnd - range.end) > BEAT_SNAP_EPSILON_SEC);
      addDeliverable({
        kind: "cut",
        title: `Cut audio · ${topic.trim() || "Untitled"}`,
        url: result.audio_url,
        r2_key: result.audio_r2_key,
        meta: {
          media_type: "audio",
          duration_seconds: result.duration_seconds,
          removed_start_sec: result.removed_start_sec,
          removed_end_sec: result.removed_end_sec,
        },
      });
      setOutcome({
        kind: "audio",
        url: result.audio_url,
        key: result.audio_r2_key,
        duration: result.duration_seconds,
        removedStart: adjustedStart,
        removedEnd: adjustedEnd,
        requestedStart: range.start,
        requestedEnd: range.end,
        beatSnapped,
      });
    } catch (e) {
      clearTokenIfAuthError(e);
      setError(messageFrom(e, "Audio cut failed"));
    } finally {
      setBusy(false);
    }
  };

  const resetForm = () => {
    setVideoFile(null);
    setVideoKey("");
    setAudioFile(null);
    setAudioKey("");
    setOutcome(null);
    setError(null);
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
          <h2 className="text-base font-semibold text-gray-900">1. Choose the {isVideo ? "video" : "audio"}</h2>
          <p className="mt-1 text-xs text-gray-500">
            Upload a file from this device, or paste a key from My Files / your saved speech.
          </p>
        </div>

        {isVideo ? (
          <>
            <div className="space-y-2">
              <label htmlFor="cut-video-file" className="mb-1 block text-xs font-medium text-gray-600">
                Video file
              </label>
              <div className="flex min-w-0 gap-2">
                <input
                  id="cut-video-file"
                  type="file"
                  accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm"
                  onChange={(e) => setVideoFile(e.target.files?.[0] || null)}
                  className="min-w-0 flex-1 text-sm text-gray-600 file:mr-2 file:rounded-md file:border-0 file:bg-blue-50 file:px-2 file:py-1.5 file:text-xs file:font-medium file:text-blue-700 sm:file:mr-3 sm:file:px-3 sm:file:text-sm"
                />
                {videoFile && (
                  <button
                    type="button"
                    onClick={() => setVideoFile(null)}
                    className="shrink-0 rounded-md border border-gray-300 px-3 py-1.5 text-xs text-gray-600 hover:bg-gray-50 transition"
                  >
                    Clear
                  </button>
                )}
              </div>
              {videoFile && <p className="mt-1 truncate text-xs text-gray-500">Selected: {videoFile.name} ({(videoFile.size / (1024 * 1024)).toFixed(1)} MB)</p>}
            </div>
            <div>
              <label htmlFor="cut-video-key" className="mb-1 block text-xs font-medium text-gray-600">
                Or saved video key
              </label>
              <input
                id="cut-video-key"
                list="saved-cut-videos"
                value={videoKey}
                onChange={(e) => setVideoKey(e.target.value)}
                placeholder="video/20261130/Video_ENG_Topic_....mp4"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
              />
              <datalist id="saved-cut-videos">
                {savedVideos.map((option) => (
                  <option key={option.key} value={option.key} label={option.label} />
                ))}
              </datalist>
              {savedVideos.length === 0 && (
                <p className="mt-1 text-xs text-gray-400">No saved videos yet — upload a file instead.</p>
              )}
            </div>
          </>
        ) : (
          <>
            <div className="space-y-2">
              <label htmlFor="cut-audio-file" className="mb-1 block text-xs font-medium text-gray-600">
                Audio file
              </label>
              <div className="flex min-w-0 gap-2">
                <input
                  id="cut-audio-file"
                  type="file"
                  accept="audio/*,.mp3,.wav,.m4a,.ogg,.flac,.aac,.webm"
                  onChange={(e) => setAudioFile(e.target.files?.[0] || null)}
                  className="min-w-0 flex-1 text-sm text-gray-600 file:mr-2 file:rounded-md file:border-0 file:bg-blue-50 file:px-2 file:py-1.5 file:text-xs file:font-medium file:text-blue-700 sm:file:mr-3 sm:file:px-3 sm:file:text-sm"
                />
                {audioFile && (
                  <button
                    type="button"
                    onClick={() => setAudioFile(null)}
                    className="shrink-0 rounded-md border border-gray-300 px-3 py-1.5 text-xs text-gray-600 hover:bg-gray-50"
                  >
                    Clear
                  </button>
                )}
              </div>
              {audioFile && <p className="mt-1 truncate text-xs text-gray-500">Selected: {audioFile.name} ({(audioFile.size / (1024 * 1024)).toFixed(1)} MB)</p>}
            </div>
            <div>
              <label htmlFor="cut-audio-key" className="mb-1 block text-xs font-medium text-gray-600">
                Or saved audio key
              </label>
              <input
                id="cut-audio-key"
                list="saved-cut-audio"
                value={audioKey}
                onChange={(e) => setAudioKey(e.target.value)}
                placeholder="audio/20261130/Speech_ENG_Topic_....mp3"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
              />
              <datalist id="saved-cut-audio">
                {savedAudio.map((option) => (
                  <option key={option.key} value={option.key} label={option.label} />
                ))}
              </datalist>
              {savedAudio.length === 0 && (
                <p className="mt-1 text-xs text-gray-400">No saved audio yet — upload a file instead.</p>
              )}
            </div>
          </>
        )}
        {sourceConflict && (
          <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-700">
            Use either an uploaded file or a saved key, not both. Clear one to continue.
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
          onClick={isVideo ? handleVideo : handleAudio}
          className="w-full rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-gray-300 sm:w-auto"
        >
          {busy ? (
            <span className="flex items-center justify-center gap-2">
              <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
              </svg>
              Cutting…
            </span>
          ) : (
            `Cut ${isVideo ? "video" : "audio"}`
          )}
        </button>
        {outcome && (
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

      {outcome && (
        <section className="space-y-3 rounded-xl border bg-white p-4 shadow-sm sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-3">
            <h2 className="text-base font-semibold text-green-700">Done — here is the remaining file</h2>
            <span className="truncate rounded-full bg-gray-100 px-2.5 py-0.5 text-xs font-mono text-gray-600 max-w-[200px]" title={outcome.key}>
              {outcome.key}
            </span>
          </div>
          <div className="flex flex-wrap gap-2 text-xs text-gray-600">
            {typeof outcome.duration === "number" && (
              <span className="rounded-full bg-blue-50 px-2.5 py-1">Length {outcome.duration.toFixed(1)}s</span>
            )}
            {typeof outcome.removedStart === "number" && typeof outcome.removedEnd === "number" && (
              <span className="rounded-full bg-red-50 px-2.5 py-1" title="The exact range removed after snapping">
                Removed {outcome.removedStart.toFixed(2)}–{outcome.removedEnd.toFixed(2)}s
              </span>
            )}
            {outcome.beatSnapped &&
              typeof outcome.requestedStart === "number" &&
              typeof outcome.requestedEnd === "number" && (
                <span className="rounded-full bg-amber-50 px-2.5 py-1 text-amber-700" title="Beat snapping moved the edges to the nearest beat and zero crossing">
                  Beat-snapped from {outcome.requestedStart.toFixed(2)}–{outcome.requestedEnd.toFixed(2)}s
                </span>
              )}
          </div>
          {outcome.kind === "video" ? (
            <video src={outcome.url} controls playsInline className="aspect-video w-full rounded-lg bg-black" />
          ) : (
            <audio src={outcome.url} controls className="h-10 w-full" />
          )}
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => void downloadUrl(outcome.url, outcome.key.split("/").pop() || "cut.mp4")}
              className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
            >
              Download
            </button>
            <a
              href={outcome.url}
              target="_blank"
              rel="noreferrer"
              className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
            >
              Open in new tab
            </a>
          </div>
          <p className="text-xs text-gray-500">Saved to My Files under Cut Segments.</p>
        </section>
      )}
    </div>
  );
}
