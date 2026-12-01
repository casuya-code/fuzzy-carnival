"use client";

import { ENGINE_LABEL, ENGINES_BY_LANGUAGE, type Engine, type Language } from "@/lib/api";
import InfoTip from "@/components/InfoTip";

interface Props {
  engine: Engine;
  onChange: (e: Engine) => void;
  language: Language;
  /** Enabled engines reported by /health; when provided, unavailable ones are hidden. */
  availableEngines?: string[] | null;
}

type EngineMeta = {
  id: Engine;
  desc: string;
  tip: string;
  bestFor: string;
  usesSample: boolean;
  tier: "online" | "server";
  badge?: string;
};

const ENGINES: EngineMeta[] = [
  // English
  {
    id: "kyutai",
    desc: "Cloned · English",
    tip: "Copies your voice sample to read English text. Best for: English voiceovers. Uses your sample. Runs on server.",
    bestFor: "EN voiceovers",
    usesSample: true,
    tier: "server",
  },
  {
    id: "afrispeech",
    desc: "Cloned · African English",
    tip: "Copies your voice sample with an East African English style. Best for: African-accented English. Uses your sample. Runs on server.",
    bestFor: "African EN",
    usesSample: true,
    tier: "server",
  },
  // Swahili
  {
    id: "azure",
    desc: "Swahili · preset",
    tip: "High-quality Swahili narration with a preset voice. Falls back to basic Swahili if online quota is used. Best for: Stories & narration. Preset voice. Online.",
    bestFor: "SW narration",
    usesSample: false,
    tier: "online",
    badge: "Best for SW",
  },
  {
    id: "msingi",
    desc: "Cloned · Swahili",
    tip: "Tries to copy your voice sample for Swahili. Runs on the server. Best for: Custom Swahili voice. Uses your sample. Server.",
    bestFor: "SW voice",
    usesSample: true,
    tier: "server",
  },
  {
    id: "mms",
    desc: "Basic Swahili · preset",
    tip: "Simple, reliable Swahili voice. Good fallback when online voice is busy or out of quota. Best for: Drafts & backup. Preset voice. Server.",
    bestFor: "SW drafts",
    usesSample: false,
    tier: "server",
  },
  // Multilingual cloud
  {
    id: "elevenlabs",
    desc: "Expressive · EN/SW",
    tip: "Expressive voice for English or Swahili. Uses your voice sample for cloning when enabled, otherwise a preset voice. Best for: Characters & hooks. Uses your sample. Online.",
    bestFor: "Characters",
    usesSample: true,
    tier: "online",
  },
];

export default function EngineSelector({ engine, onChange, language, availableEngines }: Props) {
  const allowed = ENGINES_BY_LANGUAGE[language];
  const availableSet = availableEngines ? new Set(availableEngines) : null;
  const filtered = ENGINES.filter(
    (e) => allowed.includes(e.id) && (!availableSet || availableSet.has(e.id))
  );

  return (
    <section className="rounded-xl border bg-white p-4 sm:p-5 shadow-sm space-y-4">
      <div className="flex items-start justify-between gap-3 border-b pb-3">
        <div>
          <div className="flex items-center gap-1.5">
            <h3 className="text-base sm:text-lg font-semibold">Voice</h3>
            <InfoTip
              text={language === "sw" ? "For most Swahili projects, the online voice is the best start." : "Use a voice-clone option if you added a sample."}
              label="Choose a voice"
              placement="bottom"
            />
          </div>
          <p className="mt-1 text-sm text-gray-600">Pick how your text sounds.</p>
        </div>
        <span className="rounded-full bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700 shrink-0">
          {filtered.length}
        </span>
      </div>

      <div className="flex flex-nowrap gap-2 overflow-x-auto pb-1 -mx-1 px-1 sm:mx-0 sm:px-0">
        {filtered.length === 0 ? (
          <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-3">
            No voice engines are available for this language in the current deployment. Check backend configuration.
          </p>
        ) : (
          filtered.map((e) => {
          const selected = engine === e.id;
          return (
            <button
              key={e.id}
              type="button"
              onClick={() => onChange(e.id)}
              className={`min-w-[220px] flex-1 sm:min-w-0 text-left rounded-lg border p-3 sm:p-4 transition ${
                selected
                  ? "border-blue-500 bg-blue-50/60 ring-1 ring-blue-200"
                  : "border-gray-200 bg-white hover:border-gray-300 hover:bg-gray-50"
              }`}
            >
              <div className="flex items-start gap-3">
                <div className={`mt-0.5 h-4 w-4 rounded-full border flex items-center justify-center ${selected ? "border-blue-600" : "border-gray-300"}`}>
                  {selected && <div className="h-2 w-2 rounded-full bg-blue-600" />}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="font-semibold text-gray-900">{ENGINE_LABEL[e.id]}</div>
                    <InfoTip text={e.tip} label={ENGINE_LABEL[e.id]} placement="bottom" focusable={false} />
                    {e.badge && (
                      <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                        {e.badge}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-sm text-gray-600">{e.desc}</p>
                  <div className="mt-2 flex flex-wrap gap-1.5 text-[11px]">
                    <span className="rounded-md bg-gray-100 px-2 py-0.5 text-gray-700">{e.bestFor}</span>
                    <span className={`rounded-md px-2 py-0.5 ${e.usesSample ? "bg-purple-100 text-purple-700" : "bg-slate-100 text-slate-700"}`}>
                      {e.usesSample ? "Sample" : "Preset"}
                    </span>
                    <span className={`rounded-md px-2 py-0.5 ${e.tier === "online" ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-700"}`}>
                      {e.tier === "online" ? "Online" : "Server"}
                    </span>
                  </div>
                </div>
              </div>
            </button>
          );
          })
        )}
      </div>

      {language === "sw" && (
        <div className="flex items-center gap-1.5 text-xs text-gray-500">
          <span>Auto-fallback</span>
          <InfoTip text="If the online Swahili voice is busy or out of quota, the app switches to the basic Swahili voice for that request." label="Auto-fallback" />
        </div>
      )}
    </section>
  );
}
