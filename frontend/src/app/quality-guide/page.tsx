"use client";

import Link from "next/link";
import { useState } from "react";
import InfoTip from "@/components/InfoTip";
import {
  QUALITY_MISTAKES,
  QUALITY_MODES,
  QUALITY_PRESETS,
  PLATFORM_LABELS,
  UPLOAD_CHECKLISTS,
  effectiveBitrate,
  presetSummary,
  type QualityModeId,
  type QualityPlatform,
} from "@/lib/qualityPresets";

const PLATFORMS: QualityPlatform[] = ["facebook", "instagram", "youtube"];

export default function QualityGuidePage() {
  const [platform, setPlatform] = useState<QualityPlatform>("facebook");
  const [presetId, setPresetId] = useState(QUALITY_PRESETS[0].id);
  const [modeId, setModeId] = useState<QualityModeId>("high");
  const [copied, setCopied] = useState<string | null>(null);

  const platformPresets = QUALITY_PRESETS.filter((p) => p.platform === platform);
  const selectedPreset = platformPresets.find((p) => p.id === presetId) || platformPresets[0];
  const mode = QUALITY_MODES.find((m) => m.id === modeId) || QUALITY_MODES[2];

  const choosePlatform = (next: QualityPlatform) => {
    setPlatform(next);
    const first = QUALITY_PRESETS.find((p) => p.platform === next);
    if (first) setPresetId(first.id);
  };

  const copyText = async (text: string, key: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const area = document.createElement("textarea");
        area.value = text;
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        document.execCommand("copy");
        document.body.removeChild(area);
      }
      setCopied(key);
      window.setTimeout(() => setCopied(null), 1800);
    } catch {
      setCopied(null);
    }
  };

  return (
    <div className="space-y-6 pb-10">
      <header className="rounded-2xl border bg-white p-4 sm:p-6 shadow-sm">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">🎯 Quality Guide</h1>
              <InfoTip
                text="How to export sharp video and photos for Facebook, Instagram, and YouTube."
                label="Quality guide"
              />
            </div>
            <p className="mt-2 max-w-3xl text-sm sm:text-base text-gray-600">
              Social apps compress uploads. Export a strong file first, then use the correct upload settings.
            </p>
          </div>
          <Link
            href="/publish-package"
            className="w-full sm:w-auto rounded-lg border border-gray-300 px-4 py-2 text-center text-sm font-medium text-gray-700 hover:bg-gray-50"
          >
            Open Publish
          </Link>
        </div>

        <div className="mt-4 min-h-[7.5rem] rounded-xl border border-blue-100 bg-blue-50/50 p-4">
          <p className="text-xs font-bold uppercase tracking-wide text-blue-700">The #1 fix for blurry uploads</p>
          <p className="mt-2 text-base font-semibold text-blue-950">
            Export high. Let the app compress from a strong file.
          </p>
          <p className="mt-1 text-sm text-blue-900/80">
            Minimum 1080p, 30fps, high bitrate, H.264 MP4, AAC audio, and WiFi upload.
          </p>
          <button
            type="button"
            onClick={() => void copyText(presetSummary(selectedPreset, mode), "hero")}
            className="mt-3 w-full sm:w-auto rounded-md bg-blue-600 px-3 py-2 text-xs sm:text-sm font-semibold text-white hover:bg-blue-700"
          >
            {copied === "hero" ? "Copied!" : "Copy settings"}
          </button>
        </div>
      </header>

      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <h2 className="text-lg font-semibold text-gray-900">1 · Choose a platform</h2>
          <InfoTip text="Each platform has different preferred sizes and upload settings." label="Choose platform" />
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {PLATFORMS.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => choosePlatform(p)}
              aria-pressed={platform === p}
              className={`w-full rounded-lg border px-3 py-3 text-sm font-semibold transition ${
                platform === p
                  ? "border-blue-600 bg-blue-600 text-white"
                  : "border-gray-200 bg-white text-gray-700 hover:bg-gray-50"
              }`}
            >
              {PLATFORM_LABELS[p]}
            </button>
          ))}
        </div>

        <p className="rounded-lg border border-blue-100 bg-blue-50/40 p-3 text-xs text-blue-900 break-words">
          These are platform <b>targets</b>. Yakodonyo currently exports a 16:9 master, 1080×1920 Reels/Shorts, and a 1280×720 YouTube thumbnail. Other feed sizes are guidance for preparing files in another editor.
        </p>

        <div className="grid gap-3 min-h-[24rem] sm:grid-cols-2 min-[1367px]:grid-cols-3">
          {platformPresets.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => setPresetId(preset.id)}
              aria-pressed={selectedPreset.id === preset.id}
              className={`min-w-0 rounded-xl border p-4 text-left shadow-sm transition ${
                selectedPreset.id === preset.id
                  ? "border-blue-500 bg-blue-50/60 ring-1 ring-blue-200"
                  : "border-gray-200 bg-white hover:border-gray-300 hover:bg-gray-50"
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-gray-900 break-words">{preset.label}</div>
                  <div className="mt-1 text-xs text-gray-500 font-mono">
                    {preset.width}×{preset.height} · {preset.ratio} · {preset.fps}fps
                  </div>
                </div>
                <span className="shrink-0 rounded-full bg-gray-100 px-2 py-0.5 text-[11px] text-gray-600">
                  {preset.kind}
                </span>
              </div>
              <p className="mt-2 text-xs text-gray-600">{preset.bitrate}</p>
              <p className="mt-1 text-xs text-gray-500 break-words">{preset.note}</p>
            </button>
          ))}
        </div>
      </section>

      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <h2 className="text-lg font-semibold text-gray-900">2 · Pick export quality</h2>
          <InfoTip text="Higher quality means a larger file and slower render, but better detail after upload." label="Export quality" />
        </div>
        <div className="grid grid-cols-2 gap-2 min-[1367px]:grid-cols-4">
          {QUALITY_MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setModeId(m.id)}
              aria-pressed={mode.id === m.id}
              className={`min-w-0 rounded-lg border p-3 text-left transition ${
                mode.id === m.id
                  ? "border-blue-600 bg-blue-50 text-blue-900"
                  : "border-gray-200 bg-white text-gray-700 hover:bg-gray-50"
              }`}
            >
              <div className="text-sm font-semibold break-words">{m.label}</div>
              <div className="mt-1 text-[11px] text-gray-500 break-words">{m.detail}</div>
              <div className="mt-2 font-mono text-[11px] text-gray-600">
                CRF {m.crf} · {m.maxRateMbps}M
              </div>
            </button>
          ))}
        </div>
        <p className="text-xs text-gray-500 break-words">
          Apply these in <Link href="/publish-package" className="font-medium text-blue-600 hover:underline">Publish Package</Link> → Master export options. Resolution and frame rate are available there too.
        </p>
      </section>

      <section className="grid gap-4 min-h-[22rem] min-[1367px]:grid-cols-2">
        <div className="rounded-xl border bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-gray-900">Upload checklist · {PLATFORM_LABELS[platform]}</h2>
            <button
              type="button"
              onClick={() => void copyText(UPLOAD_CHECKLISTS[platform].join("\n"), "checklist")}
              className="shrink-0 rounded-md border px-2 py-1 text-xs text-gray-600 hover:bg-gray-50"
            >
              {copied === "checklist" ? "Copied!" : "Copy"}
            </button>
          </div>
          <ul className="mt-3 space-y-2">
            {UPLOAD_CHECKLISTS[platform].map((step) => (
              <li key={step} className="flex gap-2 text-sm leading-6 text-gray-700">
                <span className="mt-0.5 shrink-0 text-blue-600">✓</span>
                <span className="min-w-0 break-words">{step}</span>
              </li>
            ))}
          </ul>
        </div>

        <div className="rounded-xl border bg-white p-4 shadow-sm">
          <h2 className="text-base font-semibold text-gray-900">Target export spec</h2>
          <dl className="mt-3 grid grid-cols-2 gap-2 text-sm min-w-0">
            <div className="rounded-lg bg-gray-50 p-3 min-w-0">
              <dt className="text-[11px] uppercase text-gray-500">Resolution</dt>
              <dd className="mt-1 font-semibold text-gray-900 break-words">
                {selectedPreset.width}×{selectedPreset.height}
              </dd>
            </div>
            <div className="rounded-lg bg-gray-50 p-3 min-w-0">
              <dt className="text-[11px] uppercase text-gray-500">Ratio / FPS</dt>
              <dd className="mt-1 font-semibold text-gray-900 break-words">
                {selectedPreset.ratio} · {selectedPreset.fps}fps
              </dd>
            </div>
            <div className="rounded-lg bg-gray-50 p-3 min-w-0">
              <dt className="text-[11px] uppercase text-gray-500">Video</dt>
              <dd className="mt-1 font-semibold text-gray-900 break-words">H.264 MP4</dd>
            </div>
            <div className="rounded-lg bg-gray-50 p-3 min-w-0">
              <dt className="text-[11px] uppercase text-gray-500">Bitrate</dt>
              <dd className="mt-1 font-semibold text-gray-900 break-words">{effectiveBitrate(selectedPreset, mode)}</dd>
            </div>
            <div className="rounded-lg bg-gray-50 p-3 min-w-0">
              <dt className="text-[11px] uppercase text-gray-500">Audio</dt>
              <dd className="mt-1 font-semibold text-gray-900 break-words">
                AAC {selectedPreset.kind === "photo" ? selectedPreset.audioBitrate : mode.audioBitrate}
              </dd>
            </div>
            <div className="rounded-lg bg-gray-50 p-3 min-w-0">
              <dt className="text-[11px] uppercase text-gray-500">Quality mode</dt>
              <dd className="mt-1 font-semibold text-gray-900 break-words">{mode.label}</dd>
            </div>
          </dl>
          <button
            type="button"
            onClick={() => void copyText(presetSummary(selectedPreset, mode), "selected")}
            className="mt-3 w-full rounded-md bg-gray-900 px-3 py-2 text-xs sm:text-sm font-semibold text-white hover:bg-gray-800"
          >
            {copied === "selected" ? "Copied!" : "Copy this export setup"}
          </button>
        </div>
      </section>

      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <h2 className="text-lg font-semibold text-gray-900">3 · Mistakes that make uploads blurry</h2>
          <InfoTip text="Each mistake adds another compression pass or lowers upload quality." label="Quality mistakes" />
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          {QUALITY_MISTAKES.map((item, i) => (
            <div key={item.title} className="rounded-xl border bg-white p-4 shadow-sm">
              <div className="text-xs font-bold uppercase tracking-wide text-red-600">Mistake {i + 1}</div>
              <h3 className="mt-1 text-sm font-semibold text-gray-900 break-words">{item.title}</h3>
              <p className="mt-1 text-sm text-gray-600 break-words">{item.detail}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="rounded-xl border border-gray-200 bg-gray-900 p-4 text-white shadow-sm sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <h2 className="text-base sm:text-lg font-semibold">Final checklist</h2>
            <p className="mt-1 text-sm text-gray-300 break-words">
              1080p (or 4K target) · source/30fps · high bitrate · H.264 MP4 · AAC audio · Quality Best · WiFi upload.
            </p>
          </div>
          <Link
            href="/improve-quality"
            className="w-full sm:w-auto rounded-lg bg-white px-4 py-2 text-center text-sm font-semibold text-gray-900 hover:bg-gray-100"
          >
            Improve a file
          </Link>
        </div>
      </section>
    </div>
  );
}
