"use client";

import { useMemo, useState } from "react";
import { useMusicStudioStore } from "@/store/useMusicStudioStore";
import { getStudioEngine } from "@/audio/studio/engine";

const ROWS = [
  { label: "Kick", pitch: "C2", midi: 36 },
  { label: "Snare", pitch: "D2", midi: 38 },
  { label: "Hi-Hat", pitch: "F#2", midi: 42 },
];
export default function DrumSequencer() {
  const project = useMusicStudioStore((s) => s.project);
  const addNote = useMusicStudioStore((s) => s.addNote);
  const removeNote = useMusicStudioStore((s) => s.removeNote);
  const clearTrackNotes = useMusicStudioStore((s) => s.clearTrackNotes);
  const [velocity, setVelocity] = useState(0.85);
  const [bars, setBars] = useState(4);
  const steps = bars * 8; // 8th-note grid
  const track = project?.state.tracks.find((t) => t.kind === "drums");
  const notes = useMemo(() => (project?.state.notes || []).filter((n) => n.trackId === track?.id), [project?.state.notes, track?.id]);
  if (!project || !track) return <div className="rounded-xl border bg-white p-3 text-sm text-gray-500">No drum track.</div>;
  return (
    <div className="overflow-hidden rounded-xl border bg-white p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-semibold">Drum Sequencer — {track.name}</div>
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-2 text-xs text-gray-600">Velocity {Math.round(velocity*100)}
            <input type="range" min={0.1} max={1} step={0.05} value={velocity} onChange={(e) => setVelocity(Number(e.target.value))} />
          </label>
          <label className="flex items-center gap-2 text-xs text-gray-600">Bars
            <select className="rounded border px-1 py-1 text-xs" value={bars} onChange={(e) => setBars(Number(e.target.value))}>
              <option value={1}>1</option>
              <option value={2}>2</option>
              <option value={4}>4</option>
              <option value={8}>8</option>
            </select>
          </label>
          <button onClick={() => clearTrackNotes(track.id)} className="rounded border px-2 py-1 text-xs hover:bg-gray-50">Clear</button>
        </div>
      </div>
      <div className="overflow-auto">
        <div style={{ minWidth: 64 + steps * 32 }}>
          {ROWS.map((row) => (
            <div key={row.label} className="grid" style={{ gridTemplateColumns: `64px repeat(${steps}, minmax(0, 1fr))` }}>
              <div className="border-b border-r px-2 py-2 text-xs text-gray-600">{row.label}</div>
              {Array.from({ length: steps }).map((_, step) => {
                const beat = step / 2;
                const existing = notes.find((n) => n.pitch === row.pitch && Math.abs(n.start - beat) < 0.01);
                return (
                  <button
                    key={step}
                    onClick={() => {
                      if (existing) { removeNote(existing.id); return; }
                      try { getStudioEngine().previewNote(track.id, row.pitch, 0.2, velocity); } catch {}
                      addNote(track.id, row.pitch, row.midi, beat, 0.25, velocity);
                    }}
                    className={`h-9 border-b border-r ${existing ? "bg-emerald-500" : step % 4 === 0 ? "bg-gray-50 hover:bg-emerald-100" : "hover:bg-emerald-100"}`}
                    style={existing ? { opacity: 0.45 + existing.velocity * 0.55 } : undefined}
                    title={`${row.label} @ ${beat}${existing ? ` vel ${Math.round(existing.velocity*100)}` : ""}`}
                  />
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
