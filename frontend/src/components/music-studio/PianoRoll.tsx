"use client";

import { useMemo, useState } from "react";
import { useMusicStudioStore } from "@/store/useMusicStudioStore";
import { getStudioEngine } from "@/audio/studio/engine";

const PITCHES = [
  "C5","B4","A#4","A4","G#4","G4","F#4","F4","E4","D#4","D4","C#4","C4",
  "B3","A#3","A3","G#3","G3","F#3","F3","E3","D#3","D3","C#3","C3"
];
const isBlack = (p: string) => p.includes("#");

function midiFromPitch(pitch: string) {
  const m = pitch.match(/^([A-G])(#?)(\d)$/);
  if (!m) return 60;
  const map: Record<string, number> = {C:0,D:2,E:4,F:5,G:7,A:9,B:11};
  return (Number(m[3]) + 1) * 12 + map[m[1]] + (m[2] === "#" ? 1 : 0);
}

export default function PianoRoll() {
  const project = useMusicStudioStore((s) => s.project);
  const selectedTrackId = useMusicStudioStore((s) => s.selectedTrackId);
  const addNote = useMusicStudioStore((s) => s.addNote);
  const removeNote = useMusicStudioStore((s) => s.removeNote);
  const clearTrackNotes = useMusicStudioStore((s) => s.clearTrackNotes);
  const [velocity, setVelocity] = useState(0.8);
  const [noteLen, setNoteLen] = useState(0.5);
  const [bars, setBars] = useState(4);
  const steps = bars * 8; // 8th-note grid
  const selected = project?.state.tracks.find((t) => t.id === selectedTrackId);
  // Pitched notes only make sense on instrument tracks. Targeting whatever is
  // selected silently dropped notes on audio tracks and mis-triggered drums.
  const track = (selected?.kind === "instrument" ? selected : null)
    || project?.state.tracks.find((t) => t.kind === "instrument");
  const notes = useMemo(() => (project?.state.notes || []).filter((n) => n.trackId === track?.id), [project?.state.notes, track?.id]);
  if (!project || !track) return <div className="rounded-xl border bg-white p-3 text-sm text-gray-500">Select an instrument track.</div>;

  const audition = (pitch: string) => {
    try { getStudioEngine().previewNote(track.id, pitch, 0.35, velocity); } catch {}
  };

  return (
    <div className="overflow-hidden rounded-xl border bg-white p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-semibold">Piano Roll — {track.name}</div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-xs text-gray-600">Velocity {Math.round(velocity*100)}
            <input type="range" min={0.1} max={1} step={0.05} value={velocity} onChange={(e) => setVelocity(Number(e.target.value))} />
          </label>
          <label className="flex items-center gap-2 text-xs text-gray-600">Length
            <select className="rounded border px-1 py-1 text-xs" value={noteLen} onChange={(e) => setNoteLen(Number(e.target.value))}>
              <option value={0.25}>1/16</option>
              <option value={0.5}>1/8</option>
              <option value={1}>1/4</option>
              <option value={2}>1/2</option>
            </select>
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
        <div style={{ minWidth: 72 + steps * 34 }}>
          {PITCHES.map((pitch) => {
            const black = isBlack(pitch);
            return (
              <div key={pitch} className="grid" style={{ gridTemplateColumns: `72px repeat(${steps}, minmax(0, 1fr))` }}>
                <button
                  onPointerDown={(e) => { e.preventDefault(); try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch {} try { void getStudioEngine().noteOn(track.id, pitch, velocity); } catch {} }}
                  onPointerUp={() => { try { getStudioEngine().noteOff(track.id, pitch); } catch {} }}
                  onPointerLeave={() => { try { getStudioEngine().noteOff(track.id, pitch); } catch {} }}
                  onPointerCancel={() => { try { getStudioEngine().noteOff(track.id, pitch); } catch {} }}
                  className={`border-b border-r px-2 py-1 text-left text-xs font-medium select-none ${black ? "bg-slate-800 text-white hover:bg-slate-700 active:bg-slate-600" : "bg-white text-gray-700 hover:bg-blue-50 active:bg-blue-100"}`}
                  title={`Hold to play ${pitch}`}
                >
                  {pitch}
                </button>
                {Array.from({ length: steps }).map((_, step) => {
                  const beat = step / 2; // 8th-note grid
                  const existing = notes.find((n) => n.pitch === pitch && Math.abs(n.start - beat) < 0.01);
                  return (
                    <button
                      key={step}
                      onClick={() => {
                        if (existing) { removeNote(existing.id); return; }
                        audition(pitch);
                        addNote(track.id, pitch, midiFromPitch(pitch), beat, noteLen, velocity);
                      }}
                      className={`h-7 border-b border-r text-[10px] ${existing ? "bg-blue-500" : black ? (step % 4 === 0 ? "bg-slate-100 hover:bg-blue-100" : "bg-slate-50 hover:bg-blue-100") : (step % 4 === 0 ? "bg-gray-50 hover:bg-blue-100" : "hover:bg-blue-100")}`}
                      style={existing ? { opacity: 0.45 + existing.velocity * 0.55 } : undefined}
                      title={`${pitch} @ ${beat}${existing ? ` vel ${Math.round(existing.velocity*100)}` : ""}`}
                    />
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
      <div className="mt-2 text-[11px] text-gray-500">Tip: hold piano keys to play continuously (tune before placing notes), click grid to place/remove notes. Use computer keyboard (Z–M lower, Q–U upper), Space for sustain. Use Length/Velocity for expression.</div>
    </div>
  );
}
