"use client";

import { useMusicStudioStore } from "@/store/useMusicStudioStore";
import type { MusicAsset, StudioTrack } from "@/types/musicStudio";

const EMPTY_TRACKS: StudioTrack[] = [];

export default function MixerConsole({ assets = [] }: { assets?: MusicAsset[] }) {
  const tracks = useMusicStudioStore((s) => s.project?.state.tracks ?? EMPTY_TRACKS);
  const selectedTrackId = useMusicStudioStore((s) => s.selectedTrackId);
  const selectTrack = useMusicStudioStore((s) => s.selectTrack);
  const updateTrack = useMusicStudioStore((s) => s.updateTrack);
  if (!tracks.length) return null;
  return (
    <div className="overflow-hidden rounded-xl border bg-white p-3 sm:p-4">
      <div className="mb-2 text-sm font-semibold">Mixer</div>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        {tracks.map((t) => (
          <div key={t.id} className={`min-w-0 overflow-hidden rounded-lg border p-3 ${selectedTrackId === t.id ? "border-blue-400 bg-blue-50/30" : ""}`} onClick={() => selectTrack(t.id)}>
            <div className="mb-2 flex items-center justify-between gap-2">
              <input className="min-w-0 w-full rounded border px-2 py-1 text-sm" value={t.name} onChange={(e) => updateTrack(t.id, { name: e.target.value })} />
              <span className="shrink-0 text-xs text-gray-500">{t.kind}</span>
            </div>
            {t.kind === "instrument" && (
              <div className="mb-2 space-y-1">
                <label className="block text-xs">Preset
                  <select className="mt-0.5 w-full rounded border px-1 py-1 text-xs" value={t.preset || "keys"} onChange={(e) => updateTrack(t.id, { preset: e.target.value as any })}>
                    <option value="keys">Keys</option>
                    <option value="piano">Piano</option>
                    <option value="lead">Lead</option>
                    <option value="pad">Pad</option>
                    <option value="bass">Bass</option>
                  </select>
                </label>
                <label className="block text-xs">Owned sample
                  <select
                    className="mt-0.5 w-full rounded border px-1 py-1 text-xs"
                    value={t.sampleAssetId || ""}
                    onChange={(e) => updateTrack(t.id, { sampleAssetId: e.target.value || undefined })}
                    title="Pitch an uploaded/self-owned sample across the keyboard instead of a synth"
                  >
                    <option value="">Built-in synth</option>
                    {assets.map((a) => <option key={a.id} value={a.id}>{a.filename}</option>)}
                  </select>
                </label>
                <label className="block text-[11px] text-gray-600">Attack {(t.attack ?? 0.02).toFixed(2)}s
                  <input type="range" min={0.001} max={1.5} step={0.01} value={t.attack ?? 0.02} onChange={(e) => updateTrack(t.id, { attack: Number(e.target.value) })} className="w-full" />
                </label>
                <label className="block text-[11px] text-gray-600">Release {(t.release ?? 0.4).toFixed(2)}s
                  <input type="range" min={0.01} max={3} step={0.01} value={t.release ?? 0.4} onChange={(e) => updateTrack(t.id, { release: Number(e.target.value) })} className="w-full" />
                </label>
                <label className="block text-[11px] text-gray-600">Detune {(t.detune ?? 0)}c
                  <input type="range" min={-100} max={100} step={1} value={t.detune ?? 0} onChange={(e) => updateTrack(t.id, { detune: Number(e.target.value) })} className="w-full" />
                </label>
                <label className="block text-[11px] text-gray-600">Filter {Math.round(t.filterHz ?? 20000)}Hz
                  <input type="range" min={200} max={20000} step={100} value={t.filterHz ?? 20000} onChange={(e) => updateTrack(t.id, { filterHz: Number(e.target.value) })} className="w-full" />
                </label>
                <label className="block text-[11px] text-gray-600">Reverb {Math.round((t.reverbSend ?? 0.12)*100)}%
                  <input type="range" min={0} max={1} step={0.01} value={t.reverbSend ?? 0.12} onChange={(e) => updateTrack(t.id, { reverbSend: Number(e.target.value) })} className="w-full" />
                </label>
              </div>
            )}
            {t.kind !== "instrument" && (
              <label className="block text-[11px] text-gray-600 mb-1">Reverb {Math.round((t.reverbSend ?? 0.12)*100)}%
                <input type="range" min={0} max={1} step={0.01} value={t.reverbSend ?? 0.12} onChange={(e) => updateTrack(t.id, { reverbSend: Number(e.target.value) })} className="w-full" />
              </label>
            )}
            <label className="block text-xs">Volume {Math.round(t.volume * 100)}%
              <input type="range" min={0} max={1} step={0.01} value={t.volume} onChange={(e) => updateTrack(t.id, { volume: Number(e.target.value) })} className="w-full" />
            </label>
            <label className="block text-xs">Pan {t.pan.toFixed(2)}
              <input type="range" min={-1} max={1} step={0.01} value={t.pan} onChange={(e) => updateTrack(t.id, { pan: Number(e.target.value) })} className="w-full" />
            </label>
            <div className="mt-2 flex flex-wrap items-center gap-3 text-xs">
              <label className="flex items-center gap-2"><input type="checkbox" checked={t.mute} onChange={(e) => updateTrack(t.id, { mute: e.target.checked })} /> Mute</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={t.solo} onChange={(e) => updateTrack(t.id, { solo: e.target.checked })} /> Solo</label>
              {t.kind === "instrument" && (
                <button
                  onClick={() => updateTrack(t.id, { attack: 0.02, release: 0.4, detune: 0, filterHz: 20000, reverbSend: 0.12, pan: 0 })}
                  className="ml-auto rounded border px-2 py-1 text-[11px] text-gray-600 hover:bg-gray-50"
                  title="Reset tuning to default"
                >
                  Reset
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
