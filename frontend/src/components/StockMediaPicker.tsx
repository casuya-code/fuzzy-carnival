"use client";

import { useEffect, useMemo, useState } from "react";
import {
  generateAiStockImage,
  getStockStatus,
  importStockMedia,
  searchStockMedia,
  suggestStockMedia,
  type StockMediaItem,
  type StockImportResult,
  type StockProvidersStatus,
} from "@/lib/api";

type Kind = "photo" | "video" | "audio";

interface Props {
  kind: Kind;
  orientation?: string;
  /** Text used for auto-suggestions (hook/script/topic). */
  suggestionText?: string;
  title?: string;
  onImported: (result: StockImportResult, item?: StockMediaItem) => void | Promise<void>;
}

type RecentImport = StockImportResult & { imported_at: number };

const RECENT_KEY = "yakodonyo_stock_imports";

function loadRecent(kind: Kind): RecentImport[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(RECENT_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(arr)) return [];
    return arr.filter((x) => x && x.kind === kind && typeof x.url === "string").slice(0, 12);
  } catch {
    return [];
  }
}

function saveRecent(item: StockImportResult) {
  if (typeof window === "undefined") return;
  try {
    const raw = window.localStorage.getItem(RECENT_KEY);
    const arr = Array.isArray(raw ? JSON.parse(raw) : null) ? JSON.parse(raw as string) : [];
    const next = [{ ...item, imported_at: Date.now() }, ...arr.filter((x: any) => x?.url !== item.url)].slice(0, 40);
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {}
}

function orientationLabel(value: string) {
  if (value === "portrait") return "Portrait (9:16/4:5)";
  if (value === "landscape") return "Landscape (16:9)";
  if (value === "square") return "Square (1:1)";
  return "Any orientation";
}

function providerKinds(status: StockProvidersStatus | null, kind: Kind) {
  if (!status) return [] as { id: string; label: string; configured: boolean }[];
  return Object.entries(status.providers)
    .filter(([, p]) => p.kinds.includes(kind))
    .map(([id, p]) => ({ id, label: p.label, configured: p.configured }));
}

export default function StockMediaPicker({ kind, orientation, suggestionText, title, onImported }: Props) {
  const [status, setStatus] = useState<StockProvidersStatus | null>(null);
  const [query, setQuery] = useState("");
  const [provider, setProvider] = useState("");
  const [orient, setOrient] = useState(orientation || "");
  const [items, setItems] = useState<StockMediaItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [importingId, setImportingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [tab, setTab] = useState<"search" | "ai">("search");
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [recent, setRecent] = useState<RecentImport[]>([]);

  useEffect(() => { setRecent(loadRecent(kind)); }, [kind]);

  useEffect(() => { setOrient(orientation || ""); }, [orientation]);

  useEffect(() => {
    getStockStatus().then(setStatus).catch(() => setStatus(null));
  }, []);

  const providers = useMemo(() => providerKinds(status, kind), [status, kind]);
  const configuredProviders = providers.filter((p) => p.configured);
  const activeProvider = provider || configuredProviders[0]?.id || providers[0]?.id || "";
  const canGenerate = kind === "photo" && !!status?.providers?.openai?.configured;

  const runSearch = async (nextPage = 1, append = false) => {
    setLoading(true);
    setError(null);
    try {
      const res = await searchStockMedia({
        query,
        kind,
        provider: activeProvider || undefined,
        orientation: orient || undefined,
        page: nextPage,
        per_page: 20,
      });
      setItems((prev) => (append ? [...prev, ...res.items] : res.items));
      setTotal(res.total || res.items.length);
      setPage(nextPage);
    } catch (e: any) {
      setError(e?.message || "Search failed");
      if (!append) setItems([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    // Auto-load curated/popular results for the default provider.
    if (status) {
      runSearch(1, false).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, kind, activeProvider, orient]);

  const doSuggest = async () => {
    if (!suggestionText?.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const res = await suggestStockMedia({
        text: suggestionText,
        kind,
        provider: activeProvider || undefined,
        orientation: orient || undefined,
        limit: 12,
      });
      setItems(res.items || []);
      setTotal(res.total || (res.items || []).length);
      setQuery(res.query || "");
      setPage(1);
    } catch (e: any) {
      setError(e?.message || "Suggestion failed");
    } finally {
      setLoading(false);
    }
  };

  const doImport = async (item: StockMediaItem) => {
    setImportingId(item.id);
    setError(null);
    try {
      const result = await importStockMedia({
        provider: item.provider,
        asset_id: item.id,
        kind: kind,
        download_url: item.download_url,
        title: item.title,
        source_url: item.source_url,
        author: item.author,
        license: item.license,
        attribution_required: item.attribution_required,
      });
      await onImported(result, item);
      saveRecent(result);
      setRecent(loadRecent(kind));
    } catch (e: any) {
      setError(e?.message || "Import failed");
    } finally {
      setImportingId(null);
    }
  };

  const doGenerate = async () => {
    if (!aiPrompt.trim()) return;
    setAiBusy(true);
    setError(null);
    try {
      const result = await generateAiStockImage({ prompt: aiPrompt.trim(), size: "auto", orientation: orient || orientation });
      await onImported(result);
      saveRecent(result);
      setRecent(loadRecent(kind));
      setAiPrompt("");
    } catch (e: any) {
      setError(e?.message || "Image generation failed");
    } finally {
      setAiBusy(false);
    }
  };

  return (
    <div className="rounded-xl border border-gray-200 bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-gray-800">{title || `Stock ${kind === "photo" ? "photos" : kind === "video" ? "videos" : "audio"}`}</h3>
          <p className="text-xs text-gray-500">Search free stock media (server-side keys) or import into this project.</p>
        </div>
        {kind === "photo" && (
          <div className="flex rounded-lg border border-gray-200 bg-gray-50 p-0.5 text-xs">
            <button type="button" onClick={() => setTab("search")} className={`rounded-md px-3 py-1.5 ${tab === "search" ? "bg-white shadow text-gray-900" : "text-gray-600"}`}>Stock</button>
            <button type="button" onClick={() => setTab("ai")} className={`rounded-md px-3 py-1.5 ${tab === "ai" ? "bg-white shadow text-gray-900" : "text-gray-600"}`} disabled={!canGenerate} title={canGenerate ? "Generate an image with AI" : "Set OPENAI_API_KEY on server to enable"}>AI Generate</button>
          </div>
        )}
      </div>

      {tab === "ai" && kind === "photo" ? (
        <div className="mt-3 space-y-3">
          <label className="block text-xs font-medium text-gray-700">Describe the image you want</label>
          <textarea value={aiPrompt} onChange={(e) => setAiPrompt(e.target.value)} rows={3} className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm" placeholder="e.g. A clean modern workspace with a laptop and coffee, bright natural light, portrait orientation" />
          <div className="flex items-center gap-2">
            <button type="button" onClick={doGenerate} disabled={aiBusy || !aiPrompt.trim()} className="rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">{aiBusy ? "Generating..." : "Generate & add"}</button>
            <span className="text-xs text-gray-500">Uses server-side OpenAI key. Review provider terms before commercial use.</span>
          </div>
        </div>
      ) : (
        <>
          <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_auto_auto_auto]">
            <input value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); runSearch(1, false); } }} className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm" placeholder={kind === "audio" ? "Search music/SFX (e.g. upbeat, ambient)..." : `Search ${kind}s (e.g. Nairobi market, laptop, ocean)...`} />
            <select value={activeProvider} onChange={(e) => { setProvider(e.target.value); setPage(1); }} className="rounded-lg border border-gray-300 px-3 py-2 text-sm">
              {providers.map((p) => <option key={p.id} value={p.id}>{p.label}{p.configured ? "" : " (not configured)"}</option>)}
            </select>
            <select value={orient} onChange={(e) => setOrient(e.target.value)} className="rounded-lg border border-gray-300 px-3 py-2 text-sm">
              <option value="">Any orientation</option>
              <option value="portrait">Portrait</option>
              <option value="landscape">Landscape</option>
              <option value="square">Square</option>
            </select>
            <button type="button" onClick={() => runSearch(1, false)} disabled={loading} className="rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">{loading ? "Searching..." : "Search"}</button>
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-gray-500">
            <span>{total} results</span>
            {orient && <span className="rounded-full bg-gray-100 px-2 py-0.5">{orientationLabel(orient)}</span>}
            {suggestionText?.trim() && (
              <button type="button" onClick={doSuggest} className="rounded-full border border-blue-200 bg-blue-50 px-2 py-0.5 text-blue-700 hover:bg-blue-100">Suggest from script/hook</button>
            )}
            {configuredProviders.length === 0 && <span className="text-amber-700">No provider configured on server. Add PEXELS_API_KEY / PIXABAY_API_KEY / UNSPLASH_ACCESS_KEY.</span>}
          </div>

          {error && <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">{error}</p>}

          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {items.map((item) => (
              <div key={item.id} className="overflow-hidden rounded-lg border border-gray-200 bg-gray-50">
                <div className="relative aspect-[4/5] bg-gray-200">
                  {item.thumbnail_url ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={item.thumbnail_url} alt={item.title} className="h-full w-full object-cover" loading="lazy" />
                  ) : (
                    <div className="flex h-full items-center justify-center text-xs text-gray-500">{kind}</div>
                  )}
                  <div className="absolute left-1 top-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white">{item.provider}</div>
                  {item.duration_sec ? <div className="absolute bottom-1 right-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white">{Math.round(item.duration_sec)}s</div> : null}
                </div>
                <div className="space-y-1 p-2">
                  <p className="line-clamp-2 text-[11px] font-medium text-gray-800" title={item.title}>{item.title || "Untitled"}</p>
                  <p className="line-clamp-1 text-[10px] text-gray-500">by {item.author || "Unknown"} · {item.license || "Free"}</p>
                  <div className="flex items-center gap-1">
                    <button type="button" onClick={() => doImport(item)} disabled={importingId === item.id} className="flex-1 rounded-md bg-blue-600 px-2 py-1.5 text-[11px] font-medium text-white disabled:opacity-50">{importingId === item.id ? "Adding..." : "Add"}</button>
                    {item.source_url && <a href={item.source_url} target="_blank" rel="noreferrer" className="rounded-md border border-gray-300 px-2 py-1.5 text-[11px] text-gray-700 hover:bg-gray-100">Source</a>}
                  </div>
                </div>
              </div>
            ))}
          </div>

          {!loading && items.length === 0 && (
            <p className="mt-3 text-xs text-gray-500">No results. Try a different search, orientation, or provider.</p>
          )}

          {items.length > 0 && items.length < total && (
            <div className="mt-3">
              <button type="button" onClick={() => runSearch(page + 1, true)} disabled={loading} className="rounded-lg border border-gray-300 px-4 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50">Load more</button>
            </div>
          )}

          {recent.length > 0 && (
            <div className="mt-4 border-t pt-3">
              <p className="mb-2 text-xs font-medium text-gray-700">Recently imported (click to add again)</p>
              <div className="flex flex-wrap gap-2">
                {recent.slice(0, 8).map((r) => (
                  <button key={`${r.provider}:${r.asset_id}:${r.url}`} type="button" onClick={() => void onImported(r)} className="rounded-full border border-gray-200 bg-white px-3 py-1 text-[11px] text-gray-700 hover:bg-gray-50" title={`${r.title || r.asset_id} · ${r.license || r.provider}${r.attribution_required ? " · attribution required" : ""}`}>
                    + {(r.title || r.asset_id || "asset").slice(0, 36)}
                  </button>
                ))}
              </div>
              <p className="mt-1 text-[10px] text-gray-500">License/attribution is preserved in import metadata.</p>
            </div>
          )}
        </>
      )}
    </div>
  );
}
