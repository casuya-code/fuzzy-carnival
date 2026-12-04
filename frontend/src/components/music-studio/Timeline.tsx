"use client";

import { useMusicStudioStore } from "@/store/useMusicStudioStore";

export default function Timeline({ onSeek, loopBeats }: { onSeek?: (beat: number) => void; loopBeats?: number }) {
  const project = useMusicStudioStore((s) => s.project);
  const selectedTrackId = useMusicStudioStore((s) => s.selectedTrackId);
  const selectTrack = useMusicStudioStore((s) => s.selectTrack);
  const positionBeats = useMusicStudioStore((s) => s.positionBeats);
  if (!project) return null;
  const maxEnd = Math.max(
    0,
    ...project.state.notes.map((n) => n.start + n.duration),
    ...project.state.clips.map((c) => c.start + c.duration),
  );
  const total = Math.max(16, Math.ceil(maxEnd / 4) * 4, loopBeats || 0);
  const bars = total / 4;
  const loopPct = loopBeats ? Math.min(100, (loopBeats / total) * 100) : 100;
  return (
    <div className="overflow-hidden rounded-xl border bg-white p-3">
      <div className="mb-2 flex items-center justify-between">
        <div className="text-sm font-semibold">Timeline</div>
        <div className="text-xs text-gray-500">{bars} bars · {total} beats · click a lane to seek</div>
      </div>
      <div className="overflow-auto">
        <div className="min-w-[900px] space-y-1">
          {project.state.tracks.map((track) => {
            const clips = project.state.clips.filter((c) => c.trackId === track.id);
            const notes = project.state.notes.filter((n) => n.trackId === track.id);
            return (
              <div key={track.id} className={`grid grid-cols-[140px_1fr] gap-2 rounded ${selectedTrackId === track.id ? "bg-blue-50/40" : ""}`} onClick={() => selectTrack(track.id)}>
                <div className="px-2 py-2 text-xs font-medium text-gray-700 border-r">{track.name}<div className="text-[10px] text-gray-400">{track.kind}</div></div>
                <div
                  className="relative h-10 cursor-pointer border rounded bg-gray-50"
                  onClick={(e) => {
                    if (!onSeek) return;
                    const rect = e.currentTarget.getBoundingClientRect();
                    if (!rect.width) return;
                    const ratio = (e.clientX - rect.left) / rect.width;
                    onSeek(Math.max(0, Math.min(total, ratio * total)));
                  }}
                >
                  {Array.from({ length: total + 1 }).map((_, i) => (
                    <div key={i} className={`absolute top-0 bottom-0 border-l ${i % 4 === 0 ? "border-gray-300" : "border-gray-200"}`} style={{ left: `${(i / total) * 100}%` }} />
                  ))}
                  {clips.map((c) => (
                    <div key={c.id} className="absolute top-1 bottom-1 rounded bg-indigo-400/70 px-1 text-[10px] text-white overflow-hidden" style={{ left: `${(c.start / total) * 100}%`, width: `${(Math.max(0.25, c.duration) / total) * 100}%` }} title={c.name}>{c.name}</div>
                  ))}
                  {notes.map((n) => (
                    <div key={n.id} className="absolute top-2 bottom-2 rounded bg-blue-500/70" style={{ left: `${(n.start / total) * 100}%`, width: `${(Math.max(0.25, n.duration) / total) * 100}%` }} title={`${n.pitch} @ ${n.start}`} />
                  ))}
                  {loopBeats ? (
                    <div className="pointer-events-none absolute top-0 bottom-0 z-10 border-r-2 border-dashed border-emerald-500/70" style={{ left: `${loopPct}%` }} title={`Loop end · ${loopBeats} beats`} />
                  ) : null}
                  <div className="pointer-events-none absolute top-0 bottom-0 z-10 w-0.5 -translate-x-1/2 bg-red-500 shadow-[0_0_4px_rgba(239,68,68,0.8)]" style={{ left: `${Math.min(1, Math.max(0, positionBeats / total)) * 100}%` }} />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
