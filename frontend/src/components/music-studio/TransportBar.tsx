"use client";

import { useEffect, useState } from "react";
import { useMusicStudioStore } from "@/store/useMusicStudioStore";

function BpmField({ bpm, onChange }: { bpm: number; onChange: (bpm: number) => void }) {
  const [draft, setDraft] = useState(String(bpm));
  const [editing, setEditing] = useState(false);
  // Keep the visible text in sync with undo/redo or external updates, but never
  // fight the user mid-edit. Writing the clamped store value straight back into
  // the input made it impossible to type a tempo (clearing it snapped to 40).
  useEffect(() => {
    if (!editing) setDraft(String(bpm));
  }, [bpm, editing]);
  return (
    <input
      type="number"
      min={40}
      max={240}
      value={draft}
      onFocus={() => setEditing(true)}
      onBlur={() => { setEditing(false); setDraft(String(bpm)); }}
      onChange={(e) => {
        const raw = e.target.value;
        setDraft(raw);
        const next = Number(raw);
        // Only commit complete, in-range values; the store clamps defensively.
        if (raw !== "" && Number.isFinite(next) && next >= 40 && next <= 240) onChange(next);
      }}
      className="w-24 rounded border px-2 py-2 text-sm"
    />
  );
}

export default function TransportBar({
  onPlay, onStop, onRecord, onExport, onSave, saving, sustain, onToggleSustain, metronome, onToggleMetronome,
  onUndo, onRedo, canUndo, canRedo, loopBars, onLoopBarsChange,
}: {
  onPlay: () => void;
  onStop: () => void;
  onRecord: () => void;
  onExport: () => void;
  onSave: () => void;
  saving?: boolean;
  sustain?: boolean;
  onToggleSustain?: () => void;
  metronome?: boolean;
  onToggleMetronome?: () => void;
  onUndo?: () => void;
  onRedo?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  /** 0 = auto (cover all content); otherwise loop length in bars. */
  loopBars?: number;
  onLoopBarsChange?: (bars: number) => void;
}) {
  const project = useMusicStudioStore((s) => s.project);
  const isPlaying = useMusicStudioStore((s) => s.isPlaying);
  const isRecording = useMusicStudioStore((s) => s.isRecording);
  const updateProjectMeta = useMusicStudioStore((s) => s.updateProjectMeta);
  if (!project) return null;
  return (
    <div className="overflow-hidden rounded-xl border bg-white p-3 sm:p-4">
      <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
        <button onClick={onPlay} className="min-w-0 rounded-lg bg-blue-600 px-3 py-2.5 text-sm font-medium text-white hover:bg-blue-700 sm:px-4">{isPlaying ? "Pause" : "Play"}</button>
        <button onClick={onStop} className="min-w-0 rounded-lg border px-3 py-2.5 text-sm hover:bg-gray-50 sm:px-4">Stop</button>
        <button onClick={onRecord} className={`min-w-0 rounded-lg px-3 py-2.5 text-sm font-medium sm:px-4 ${isRecording ? "bg-red-600 text-white" : "border hover:bg-gray-50"}`}>{isRecording ? "Stop Rec" : "Record"}</button>
        <button onClick={onExport} className="min-w-0 rounded-lg border px-3 py-2.5 text-sm hover:bg-gray-50 sm:px-4">Export WAV</button>
        <button onClick={onSave} disabled={saving} className="min-w-0 rounded-lg border px-3 py-2.5 text-sm hover:bg-gray-50 disabled:opacity-50 sm:px-4">{saving ? "Saving..." : "Save"}</button>
        <button onClick={onToggleSustain} className={`min-w-0 rounded-lg px-3 py-2.5 text-sm font-medium sm:px-4 ${sustain ? "bg-amber-500 text-white" : "border hover:bg-gray-50"}`} title="Hold Space for sustain pedal">Sustain {sustain ? "On" : "Off"}</button>
        <button onClick={onToggleMetronome} className={`min-w-0 rounded-lg px-3 py-2.5 text-sm font-medium sm:px-4 ${metronome ? "bg-emerald-600 text-white" : "border hover:bg-gray-50"}`} title="Click track on every beat">Metronome {metronome ? "On" : "Off"}</button>
        <button onClick={onUndo} disabled={!canUndo} className="min-w-0 rounded-lg border px-3 py-2.5 text-sm hover:bg-gray-50 disabled:opacity-40 sm:px-4" title="Undo (Ctrl+Z)">Undo</button>
        <button onClick={onRedo} disabled={!canRedo} className="min-w-0 rounded-lg border px-3 py-2.5 text-sm hover:bg-gray-50 disabled:opacity-40 sm:px-4" title="Redo (Ctrl+Shift+Z)">Redo</button>
      </div>
      <div className="mt-2 flex items-center gap-2 text-xs text-gray-500">
        <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 ${isPlaying ? "bg-emerald-50 text-emerald-700" : "bg-gray-50 text-gray-500"}`}>
          <span className={`h-2 w-2 rounded-full ${isPlaying ? "animate-pulse bg-emerald-500" : "bg-gray-400"}`} />
          {isPlaying ? "Looping — press Stop to end" : "Loop plays until you press Stop"}
        </span>
      </div>
      <div className="mt-3 grid gap-3 sm:mt-3 sm:grid-cols-[auto_1fr] sm:items-center">
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center justify-between gap-2 text-sm sm:justify-start">BPM
            <BpmField bpm={project.bpm} onChange={(bpm) => updateProjectMeta({ bpm })} />
          </label>
          <label className="flex items-center gap-2 text-sm" title="How long the loop runs before repeating">
            Loop
            <select
              value={loopBars ?? 0}
              onChange={(e) => onLoopBarsChange?.(Number(e.target.value))}
              className="rounded border px-2 py-2 text-sm"
            >
              <option value={0}>Auto</option>
              <option value={1}>1 bar</option>
              <option value={2}>2 bars</option>
              <option value={4}>4 bars</option>
              <option value={8}>8 bars</option>
              <option value={16}>16 bars</option>
              <option value={32}>32 bars</option>
            </select>
          </label>
        </div>
        <label className="flex flex-col gap-1 text-sm sm:flex-row sm:items-center sm:gap-2">Title
          <input value={project.title} onChange={(e) => updateProjectMeta({ title: e.target.value })} className="w-full rounded border px-3 py-2 text-sm sm:max-w-md" />
        </label>
      </div>
    </div>
  );
}
