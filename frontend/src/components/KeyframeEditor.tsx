"use client";

import { useMemo } from "react";
import type { MotionKeyframe } from "@/lib/keyframes";
import { DEFAULT_KEYFRAME, keyframeSummary } from "@/lib/keyframes";

type Props = {
  value: MotionKeyframe[];
  onChange: (next: MotionKeyframe[]) => void;
  durationSec: number;
  playheadSec?: number;
  onPlayheadChange?: (t: number) => void;
};

const EASINGS = ["linear", "ease-in", "ease-out", "ease-in-out", "step"] as const;

export default function KeyframeEditor({ value, onChange, durationSec, playheadSec, onPlayheadChange }: Props) {
  const rows = useMemo(() => [...value].sort((a, b) => a.time - b.time), [value]);

  function update(i: number, patch: Partial<MotionKeyframe>) {
    const next = rows.map((r, idx) => (idx === i ? { ...r, ...patch } : r));
    onChange(next);
  }
  function add() {
    const t = rows.length ? Math.min(durationSec, Number((rows[rows.length - 1].time + Math.max(0.5, durationSec / 4)).toFixed(2))) : 0;
    onChange([...rows, { ...DEFAULT_KEYFRAME, time: t }]);
  }
  function remove(i: number) {
    onChange(rows.filter((_, idx) => idx !== i));
  }
  function addPreset(kind: "fade-in" | "fade-out" | "zoom-in" | "slide-left") {
    const end = Math.max(0.5, Number(durationSec.toFixed(2)));
    const mid = Number((end * 0.5).toFixed(2));
    const presets: Record<string, MotionKeyframe[]> = {
      "fade-in": [{ time: 0, opacity: 0, scale: 1, x: 0, y: 0, easing: "ease-out" }, { time: Math.min(1, end), opacity: 1, scale: 1, x: 0, y: 0, easing: "linear" }],
      "fade-out": [{ time: Math.max(0, end - 1), opacity: 1, scale: 1, x: 0, y: 0, easing: "ease-in" }, { time: end, opacity: 0, scale: 1, x: 0, y: 0, easing: "linear" }],
      "zoom-in": [{ time: 0, scale: 1, x: 0, y: 0, opacity: 1, easing: "ease-in-out" }, { time: end, scale: 1.12, x: 0, y: 0, opacity: 1, easing: "linear" }],
      "slide-left": [{ time: 0, scale: 1.02, x: 40, y: 0, opacity: 1, easing: "ease-in-out" }, { time: end, scale: 1.02, x: -40, y: 0, opacity: 1, easing: "linear" }],
    };
    onChange(presets[kind] || []);
  }

  return (
    <div className="space-y-2 rounded-lg border border-gray-200 bg-gray-50 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-xs font-semibold text-gray-800">Keyframes (motion)</div>
          <div className="text-[11px] text-gray-500">Set scale/position/opacity at times. Editor animates between points.</div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] text-gray-500">{keyframeSummary(rows)}</span>
          <select defaultValue="" onChange={(e)=>{ const v=e.target.value as any; if(v){ addPreset(v); e.currentTarget.value=''; } }} className="rounded border border-gray-300 bg-white px-2 py-1 text-xs">
            <option value="">Preset…</option>
            <option value="fade-in">Fade in</option>
            <option value="fade-out">Fade out</option>
            <option value="zoom-in">Slow zoom in</option>
            <option value="slide-left">Slide left</option>
          </select>
          <button type="button" onClick={add} className="rounded border border-gray-300 bg-white px-2 py-1 text-xs hover:bg-gray-50">+ Keyframe</button>
          {rows.length > 0 && <button type="button" onClick={() => onChange([])} className="rounded border border-gray-300 bg-white px-2 py-1 text-xs hover:bg-gray-50">Clear</button>}
        </div>
      </div>

      <div className="rounded border border-gray-200 bg-white px-2 py-2">
        <div className="mb-1 flex justify-between text-[10px] text-gray-400"><span>0s</span><span>Timeline (click to move playhead)</span><span>{Math.max(0, durationSec).toFixed(1)}s</span></div>
        <div
          className="relative h-8 rounded bg-gray-100 cursor-pointer select-none"
          onClick={(e) => {
            if (!onPlayheadChange || durationSec <= 0) return;
            const rect = (e.currentTarget as HTMLDivElement).getBoundingClientRect();
            const p = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
            onPlayheadChange(Number((p * durationSec).toFixed(2)));
          }}
        >
          {rows.map((k, i) => {
            const pct = durationSec > 0 ? Math.max(0, Math.min(100, (k.time / durationSec) * 100)) : 0;
            return (
              <button
                type="button"
                key={`m-${i}-${k.time}`}
                title={`t=${k.time}s (drag to move)`}
                onClick={(ev)=>{ev.stopPropagation(); onPlayheadChange?.(k.time);}}
                onPointerDown={(ev) => {
                  ev.preventDefault();
                  ev.stopPropagation();
                  const bar = (ev.currentTarget.parentElement as HTMLDivElement);
                  const startX = ev.clientX;
                  const rect = bar.getBoundingClientRect();
                  const startTime = k.time;
                  const onMove = (mv: PointerEvent) => {
                    if (durationSec <= 0) return;
                    const dx = mv.clientX - startX;
                    const dt = (dx / Math.max(1, rect.width)) * durationSec;
                    const nt = Math.max(0, Math.min(durationSec, Number((startTime + dt).toFixed(2))));
                    update(i, { time: nt });
                    onPlayheadChange?.(nt);
                  };
                  const onUp = () => {
                    window.removeEventListener('pointermove', onMove);
                    window.removeEventListener('pointerup', onUp);
                  };
                  window.addEventListener('pointermove', onMove);
                  window.addEventListener('pointerup', onUp);
                }}
                className="absolute top-1 h-6 w-2.5 -translate-x-1/2 rounded bg-purple-600 hover:bg-purple-700 cursor-ew-resize"
                style={{ left: `${pct}%` }}
              />
            );
          })}
          {typeof playheadSec === "number" && durationSec > 0 && (
            <div className="absolute top-0 h-8 w-0.5 -translate-x-1/2 bg-red-500" style={{ left: `${Math.max(0, Math.min(100, (playheadSec / durationSec) * 100))}%` }} />
          )}
        </div>
        <div className="mt-2 flex items-center gap-2">
          <label className="text-[11px] text-gray-600">Playhead</label>
          <input type="range" min={0} max={Math.max(0.1, durationSec)} step={0.01} value={Math.max(0, Math.min(durationSec, playheadSec ?? 0))} onChange={(e)=>onPlayheadChange?.(Number(e.target.value))} className="w-full" />
          <span className="w-12 text-right text-[11px] text-gray-500">{(playheadSec ?? 0).toFixed(2)}s</span>
        </div>
        <div className="mt-2">
          <button type="button" onClick={()=> {
            const t = Number((playheadSec ?? 0).toFixed(2));
            onChange([...(rows.filter(r=>Math.abs(r.time - t) > 0.01)), { ...DEFAULT_KEYFRAME, time: t }].sort((a,b)=>a.time-b.time));
          }} className="rounded border border-purple-300 bg-purple-50 px-2 py-1 text-xs text-purple-700 hover:bg-purple-100">+ Keyframe at playhead</button>
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="text-[11px] text-gray-500">No keyframes. Motion preset is used. Add keyframes for custom animation (e.g. zoom 1.00→1.08, x 0→-40).</p>
      ) : (
        <div className="space-y-2">
          {rows.map((k, i) => (
            <div key={`${i}-${k.time}`} className="grid grid-cols-2 gap-2 rounded-md border bg-white p-2 sm:grid-cols-6">
              <label className="text-[11px] text-gray-600">Time (s)
                <input type="number" min={0} max={durationSec} step={0.1} value={k.time}
                  onChange={(e) => update(i, { time: Number(e.target.value) })} className="mt-1 w-full rounded border px-2 py-1 text-xs" />
              </label>
              <label className="text-[11px] text-gray-600">Scale
                <input type="number" min={0.2} max={4} step={0.01} value={k.scale ?? 1}
                  onChange={(e) => update(i, { scale: Number(e.target.value) })} className="mt-1 w-full rounded border px-2 py-1 text-xs" />
              </label>
              <label className="text-[11px] text-gray-600">X offset
                <input type="number" min={-1000} max={1000} step={1} value={k.x ?? 0}
                  onChange={(e) => update(i, { x: Number(e.target.value) })} className="mt-1 w-full rounded border px-2 py-1 text-xs" />
              </label>
              <label className="text-[11px] text-gray-600">Y offset
                <input type="number" min={-1000} max={1000} step={1} value={k.y ?? 0}
                  onChange={(e) => update(i, { y: Number(e.target.value) })} className="mt-1 w-full rounded border px-2 py-1 text-xs" />
              </label>
              <label className="text-[11px] text-gray-600">Opacity
                <input type="number" min={0} max={1} step={0.05} value={k.opacity ?? 1}
                  onChange={(e) => update(i, { opacity: Number(e.target.value) })} className="mt-1 w-full rounded border px-2 py-1 text-xs" />
              </label>
              <label className="text-[11px] text-gray-600">Easing
                <div className="mt-1 flex gap-1">
                  <select value={k.easing || "linear"} onChange={(e) => update(i, { easing: e.target.value as MotionKeyframe["easing"] })} className="w-full rounded border px-2 py-1 text-xs">
                    {EASINGS.map((e) => <option key={e} value={e}>{e}</option>)}
                  </select>
                  <button type="button" onClick={() => remove(i)} className="rounded border border-red-200 px-2 py-1 text-xs text-red-600 hover:bg-red-50">✕</button>
                </div>
              </label>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
