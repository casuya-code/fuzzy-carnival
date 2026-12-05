"use client";

import RequireAuth from "@/components/RequireAuth";
import DropZone from "@/components/DropZone";
import InfoTip from "@/components/InfoTip";
import Link from "next/link";
import { clearTokenIfAuthError, transformAudio } from "@/lib/api";
import { downloadUrl } from "@/lib/download";
import { addDeliverable, loadDeliverables, loadSpeechHistory } from "@/lib/history";
import { AUDIO_ACCEPT } from "@/lib/media";
import { useEffect, useState } from "react";

interface SourceOption { key: string; label: string; }
interface TransformOutcome {
  url: string; key: string; duration?: number;
  speed: number; pitch: number; volume: number;
}

function messageFrom(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}
function uniqueOptions(options: SourceOption[]): SourceOption[] {
  const seen = new Set<string>();
  return options.filter((o) => { if (seen.has(o.key)) return false; seen.add(o.key); return true; });
}
function fmtSemitones(v: number): string {
  const n = Math.round(v * 10) / 10;
  return `${n > 0 ? "+" : ""}${n} st`;
}

export default function AudioTransformPage() {
  return <RequireAuth><AudioTransformInner /></RequireAuth>;
}

function AudioTransformInner() {
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [audioKey, setAudioKey] = useState("");
  const [speed, setSpeed] = useState(1);
  const [pitch, setPitch] = useState(0);
  const [volume, setVolume] = useState(1);
  const [format, setFormat] = useState<"mp3" | "wav">("mp3");
  const [savedAudio, setSavedAudio] = useState<SourceOption[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<TransformOutcome | null>(null);

  useEffect(() => {
    const deliverables = loadDeliverables();
    setSavedAudio(uniqueOptions([
      ...deliverables
        .filter((d): d is typeof d & { r2_key: string } => Boolean(d.r2_key) && /\.(mp3|wav|m4a|ogg|flac|aac|webm)$/i.test(d.r2_key!))
        .map((d) => ({ key: d.r2_key!, label: `${d.title} · ${d.r2_key!}` })),
      ...loadSpeechHistory()
        .filter((s): s is typeof s & { audio_r2_key: string } => Boolean(s.audio_r2_key))
        .map((s) => ({ key: s.audio_r2_key, label: `${s.topic || "Speech"} · ${s.engine_used || "speech"} · ${s.audio_r2_key}` })),
    ]));
  }, []);

  const sourceConflict = Boolean(audioFile && audioKey.trim());
  const hasSource = Boolean(audioFile || audioKey.trim());
  const unchanged = Math.abs(speed - 1) < 0.001 && Math.abs(pitch) < 0.001 && Math.abs(volume - 1) < 0.001;
  const canSubmit = hasSource && !sourceConflict && !unchanged && !busy;
  const applyPreset = (s: number, p: number, v = 1) => { setSpeed(s); setPitch(p); setVolume(v); };

  const handleSubmit = async () => {
    if (!audioFile && !audioKey.trim()) { setError("Choose an audio file or a saved audio key."); return; }
    if (audioFile && audioKey.trim()) { setError("Choose a file or a saved key, not both."); return; }
    if (unchanged) { setError("Change speed, pitch, or volume before transforming."); return; }
    setBusy(true); setError(null); setOutcome(null);
    try {
      const result = await transformAudio({
        file: audioFile,
        audio_r2_key: audioKey.trim() || null,
        speed, pitch_semitones: pitch, volume, output_format: format,
      });
      const outKey = result.audio_r2_key || "";
      const outUrl = result.audio_url;
      addDeliverable({ kind: "transform", title: `Transform · ${fmtSemitones(pitch)} · ${speed.toFixed(2)}x`, url: outUrl, r2_key: outKey, meta: { speed, pitch_semitones: pitch, volume, duration_seconds: result.duration_seconds } });
      setOutcome({ url: outUrl, key: outKey, duration: result.duration_seconds, speed, pitch, volume });
    } catch (e) {
      clearTokenIfAuthError(e);
      setError(messageFrom(e, "Audio transform failed"));
    } finally { setBusy(false); }
  };

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6 px-4 py-8">
      <div>
        <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">🎛️ Speed &amp; Pitch</h1>
        <p className="mt-2 text-sm text-gray-600 sm:text-base">
          Change tempo, shift pitch, or adjust volume without re-recording.{" "}
          <InfoTip label="How it works" text="Tempo changes speed while keeping pitch natural. Pitch shift moves notes up or down without changing duration. You can combine both." />
        </p>
      </div>

      <section className="space-y-4 rounded-xl border bg-white p-4 shadow-sm sm:p-5">
        <h2 className="text-base font-semibold text-gray-900">1. Choose audio</h2>
        <div className="space-y-2">
          <DropZone
            accept={AUDIO_ACCEPT}
            label={audioFile ? `Selected: ${audioFile.name}` : "Drop an audio file here"}
            hint="MP3, WAV, M4A, OGG, FLAC, AAC or WebM. Click to browse."
            rejectMessage="Choose an MP3, WAV, M4A, OGG, FLAC, AAC or WebM file."
            disabled={busy}
            onFiles={(files) => setAudioFile(files[0] ?? null)}
          >
            <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
              <label htmlFor="at-file" className={`inline-flex cursor-pointer items-center rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 transition hover:bg-gray-50 ${busy ? "pointer-events-none opacity-60" : ""}`}>
                Browse files
              </label>
              {audioFile && (
                <button type="button" onClick={() => setAudioFile(null)} className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50">
                  Clear
                </button>
              )}
            </div>
            <input id="at-file" type="file" accept="audio/*,.mp3,.wav,.m4a,.ogg,.flac,.aac,.webm" onChange={(e) => setAudioFile(e.target.files?.[0] || null)} className="hidden" />
          </DropZone>
        </div>
        <div>
          <label htmlFor="at-key" className="mb-1 block text-xs font-medium text-gray-600">Or saved audio key</label>
          <input id="at-key" list="saved-at-audio" value={audioKey} onChange={(e) => setAudioKey(e.target.value)} placeholder="audio/.../file.mp3" className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm" />
          <datalist id="saved-at-audio">{savedAudio.map((o) => <option key={o.key} value={o.key} label={o.label} />)}</datalist>
        </div>
        {sourceConflict && <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-700">Use either an uploaded file or a saved key, not both.</p>}
      </section>

      <section className="space-y-5 rounded-xl border bg-white p-4 shadow-sm sm:p-5">
        <h2 className="text-base font-semibold text-gray-900">2. Adjust</h2>
        <div className="space-y-4">
          <label className="block">
            <div className="mb-1 flex items-center justify-between text-xs font-medium text-gray-600"><span>Tempo / speed</span><span className="font-mono text-gray-800">{speed.toFixed(2)}x</span></div>
            <input type="range" min={0.5} max={2} step={0.01} value={speed} onChange={(e) => setSpeed(parseFloat(e.target.value))} className="w-full accent-blue-600" />
            <div className="mt-1 flex justify-between text-[11px] text-gray-400"><span>0.50x slower</span><span>1.00x</span><span>2.00x faster</span></div>
          </label>
          <label className="block">
            <div className="mb-1 flex items-center justify-between text-xs font-medium text-gray-600"><span>Pitch shift</span><span className="font-mono text-gray-800">{fmtSemitones(pitch)}</span></div>
            <input type="range" min={-12} max={12} step={0.5} value={pitch} onChange={(e) => setPitch(parseFloat(e.target.value))} className="w-full accent-violet-600" />
            <div className="mt-1 flex justify-between text-[11px] text-gray-400"><span>-12 semitones</span><span>0</span><span>+12 semitones</span></div>
          </label>
          <label className="block">
            <div className="mb-1 flex items-center justify-between text-xs font-medium text-gray-600"><span>Volume</span><span className="font-mono text-gray-800">{Math.round(volume * 100)}%</span></div>
            <input type="range" min={0} max={2} step={0.01} value={volume} onChange={(e) => setVolume(parseFloat(e.target.value))} className="w-full accent-emerald-600" />
          </label>
        </div>
        <div className="flex flex-wrap gap-2">
          <span className="text-xs text-gray-500">Presets:</span>
          {([["Slower",0.85,0],["Faster",1.15,0],["Deep",1,-2],["Bright",1,2],["Chipmunk",1.1,4],["Reset",1,0]] as const).map(([l,s,p]) => (
            <button key={String(l)} type="button" onClick={() => applyPreset(Number(s), Number(p))} className="rounded-full border border-gray-200 px-2.5 py-1 text-xs text-gray-600 hover:bg-gray-50">{l}</button>
          ))}
        </div>
        <label className="block max-w-[200px]">
          <span className="mb-1 block text-xs font-medium text-gray-600">Output format</span>
          <select value={format} onChange={(e) => setFormat(e.target.value as "mp3"|"wav")} className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"><option value="mp3">MP3</option><option value="wav">WAV</option></select>
        </label>
      </section>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <button type="button" disabled={!canSubmit} onClick={() => void handleSubmit()} className="w-full rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-gray-300 sm:w-auto">
          {busy ? "Transforming…" : "Transform audio"}
        </button>
        {unchanged && hasSource && <span className="text-xs text-gray-500">Move a slider to enable.</span>}
      </div>

      {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700">{error}</div>}

      {outcome && (
        <section className="space-y-3 rounded-xl border bg-white p-4 shadow-sm sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-3">
            <h2 className="text-base font-semibold text-green-700">Done — transformed audio</h2>
            <span className="max-w-[200px] truncate rounded-full bg-gray-100 px-2.5 py-0.5 text-xs font-mono text-gray-600" title={outcome.key}>{outcome.key}</span>
          </div>
          <div className="flex flex-wrap gap-2 text-xs text-gray-600">
            <span className="rounded-full bg-blue-50 px-2.5 py-1">Tempo {outcome.speed.toFixed(2)}x</span>
            <span className="rounded-full bg-violet-50 px-2.5 py-1">Pitch {fmtSemitones(outcome.pitch)}</span>
            <span className="rounded-full bg-emerald-50 px-2.5 py-1">Volume {Math.round(outcome.volume*100)}%</span>
            {typeof outcome.duration === "number" && <span className="rounded-full bg-gray-100 px-2.5 py-1">{outcome.duration.toFixed(1)}s</span>}
          </div>
          <audio src={outcome.url} controls className="h-10 w-full" />
          <div className="flex flex-wrap gap-3">
            <button type="button" onClick={() => void downloadUrl(outcome.url, outcome.key.split("/").pop() || `transform.${format}`)} className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700">Download</button>
            <a href={outcome.url} target="_blank" rel="noreferrer" className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50">Open</a>
            <Link href={`/cut?tab=audio&key=${encodeURIComponent(outcome.key)}`} className="rounded-lg border border-blue-300 px-4 py-2 text-sm font-medium text-blue-700 hover:bg-blue-50">Cut segment →</Link>
          </div>
        </section>
      )}
    </div>
  );
}
