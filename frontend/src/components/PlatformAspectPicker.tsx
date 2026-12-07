"use client";

import InfoTip from "@/components/InfoTip";
import { PLATFORM_ASPECTS, type AspectRatio } from "@/lib/platformAspects";

interface Props {
  value: AspectRatio;
  onChange: (ratio: AspectRatio) => void;
  compact?: boolean;
  className?: string;
}

/** Short platform chips that map to the existing aspect ratios. */
export default function PlatformAspectPicker({ value, onChange, compact = false, className = "" }: Props) {
  return (
    <div role="group" aria-label="Platform aspect" className={`flex flex-wrap gap-1 ${className}`}>
      {PLATFORM_ASPECTS.map((option) => (
        <button
          key={option.ratio}
          type="button"
          aria-pressed={value === option.ratio}
          onClick={() => onChange(option.ratio)}
          className={`${compact ? "rounded px-2 py-1 text-[11px]" : "rounded-md px-3 py-2 text-xs font-medium"} border transition ${
            value === option.ratio
              ? "border-blue-600 bg-blue-600 text-white shadow-sm"
              : "border-gray-200 bg-white text-gray-700 hover:bg-gray-50"
          }`}
        >
          <span className="block">{option.label}</span>
          <span className={`block text-[10px] font-normal ${value === option.ratio ? "text-blue-100" : "text-gray-400"}`}>
            {option.ratio === "4:5" ? "1080x1350" : option.ratio === "9:16" ? "1080x1920" : "1920x1080"}
          </span>
        </button>
      ))}
    </div>
  );
}
