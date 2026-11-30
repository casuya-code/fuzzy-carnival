"use client";

import InfoTip from "@/components/InfoTip";

export type HookPosition = "top" | "middle" | "bottom";

interface Props {
  text: string;
  duration: number;
  position: HookPosition;
  onTextChange: (value: string) => void;
  onDurationChange: (value: number) => void;
  onPositionChange: (value: HookPosition) => void;
}

const POSITIONS: { id: HookPosition; label: string }[] = [
  { id: "top", label: "Top" },
  { id: "middle", label: "Middle" },
  { id: "bottom", label: "Bottom" },
];

/** Opening title card for vertical Reels/Shorts; burned in with the shared text style. */
export default function HookTextEditor({
  text,
  duration,
  position,
  onTextChange,
  onDurationChange,
  onPositionChange,
}: Props) {
  return (
    <div className="rounded-lg border p-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] uppercase tracking-wide text-gray-400 font-semibold">
          🎣 Reels hook text
        </span>
        <InfoTip
          text="A big opening line shown at full resolution on Facebook Reels, Instagram Reels, TikTok and Shorts. Keep it short so it stays readable on phones."
          label="Hook text"
        />
      </div>
      <input
        value={text}
        maxLength={120}
        aria-label="Reels hook text"
        onChange={(event) => onTextChange(event.target.value)}
        className="w-full rounded-md border border-gray-300 px-2 py-1.5 text-sm"
        placeholder="STOP SCROLLING — WATCH THIS"
      />
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-gray-500">
        <span>On screen</span>
        <input
          type="range"
          min={1}
          max={15}
          step={0.5}
          value={duration}
          aria-label="Hook seconds on screen"
          onChange={(event) => onDurationChange(Number(event.target.value))}
          className="w-full max-w-[10rem] accent-purple-600"
        />
        <span className="font-mono tabular-nums">{duration.toFixed(1)}s</span>
        <select
          value={position}
          aria-label="Hook text position"
          onChange={(event) => onPositionChange(event.target.value as HookPosition)}
          className="rounded-md border border-gray-300 px-2 py-1"
        >
          {POSITIONS.map((option) => (
            <option key={option.id} value={option.id}>{option.label}</option>
          ))}
        </select>
      </div>
      <p className="text-[10px] text-gray-400">
        Leave blank for no hook. Uses the shared caption style and is burned into the exported MP4.
      </p>
    </div>
  );
}
