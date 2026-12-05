"use client";

import Link from "next/link";
import DropZone from "@/components/DropZone";
import { useEffect, useRef, useState } from "react";
import RequireAuth from "@/components/RequireAuth";
import { createMusicProject, deleteMusicProject, getMusicProject, listMusicProjects, saveMusicProject } from "@/lib/musicStudioApi";
import { normalizeProjectState } from "@/store/useMusicStudioStore";
import type { MusicProjectSummary } from "@/types/musicStudio";

export default function MusicStudioDashboard() {
  const [projects, setProjects] = useState<MusicProjectSummary[]>([]);
  const [title, setTitle] = useState("My Beat");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const importRef = useRef<HTMLInputElement | null>(null);

  const load = async () => {
    try { setProjects(await listMusicProjects()); }
    catch (e: any) { setError(e?.message || "Failed to load projects"); }
  };
  useEffect(() => { load(); }, []);

  const create = async () => {
    setBusy(true); setError(null);
    try {
      const p = await createMusicProject({ title: title.trim() || "Untitled Project", bpm: 120, time_signature: "4/4" });
      window.location.href = `/music-studio/${p.id}`;
    } catch (e: any) { setError(e?.message || "Failed to create project"); }
    finally { setBusy(false); }
  };

  const onDelete = async (id: string) => {
    if (!confirm("Delete this project? This cannot be undone.")) return;
    try {
      await deleteMusicProject(id);
      setProjects((prev) => prev.filter((p) => p.id !== id));
    } catch (e: any) {
      setError(e?.message || "Failed to delete project");
    }
  };

  const onExport = async (id: string) => {
    try {
      const p = await getMusicProject(id);
      const blob = new Blob([JSON.stringify(p, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = `${p.title.replace(/[^a-zA-Z0-9-_]+/g, "_") || "project"}.musicstudio.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      // Revoking synchronously can cancel the download before the browser reads
      // the blob; release it on the next tick instead.
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e: any) { setError(e?.message || "Export failed"); }
  };

  const onImportFile = async (file: File | null) => {
    if (!file) return;
    setBusy(true); setError(null);
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      const p = await createMusicProject({
        title: String(data?.title || "Imported Project"),
        bpm: Number(data?.bpm || 120),
        time_signature: String(data?.time_signature || "4/4"),
      });
      if (data?.state && typeof data.state === "object") {
        await saveMusicProject(p.id, { state: normalizeProjectState(data.state) });
      }
      window.location.href = `/music-studio/${p.id}`;
    } catch (e: any) {
      setError(e?.message || "Import failed");
    } finally {
      setBusy(false);
      if (importRef.current) importRef.current.value = "";
    }
  };

  return (
    <RequireAuth>
      <div className="space-y-6">
        <div className="rounded-2xl border bg-white p-6">
          <h1 className="text-2xl font-bold text-gray-900">Music Studio</h1>
          <p className="mt-1 text-sm text-gray-600">Create beats, record samples, arrange tracks, and export with built-in SHA-256 provenance tracking.</p>
          <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
            <input value={title} onChange={(e) => setTitle(e.target.value)} className="w-full rounded-lg border px-3 py-2.5 text-sm sm:w-64" placeholder="Project name" />
            <button onClick={create} disabled={busy} className="w-full rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50 sm:w-auto">{busy ? "Working..." : "New Project"}</button>
            <button onClick={() => importRef.current?.click()} disabled={busy} className="w-full rounded-lg border px-4 py-2.5 text-sm hover:bg-gray-50 disabled:opacity-50 sm:w-auto">Import JSON</button>
            <Link href="/music-studio/vault" className="w-full rounded-lg border px-4 py-2.5 text-center text-sm hover:bg-gray-50 sm:w-auto">Open Vault</Link>
            <input ref={importRef} type="file" accept="application/json,.json" className="hidden" onChange={(e) => onImportFile(e.target.files?.[0] || null)} />
          </div>
          <div className="mt-4">
            <DropZone
              accept="application/json,.json"
              label="Drop a project JSON here"
              hint="Exported .musicstudio.json files are imported as a new project, or click to browse."
              rejectMessage="Only .json project files can be imported."
              disabled={busy}
              onActivate={() => importRef.current?.click()}
              onFiles={(files) => void onImportFile(files[0] ?? null)}
            >
              <button
                type="button"
                disabled={busy}
                onClick={() => importRef.current?.click()}
                className="mt-3 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 transition hover:bg-gray-50 disabled:opacity-60"
              >
                Browse JSON
              </button>
            </DropZone>
          </div>
          {error && <div className="mt-3 text-sm text-red-600">{error}</div>}
        </div>

        <div className="overflow-hidden rounded-2xl border bg-white p-4 sm:p-6">
          <h2 className="text-lg font-semibold">Projects</h2>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {projects.map((p) => (
              <div key={p.id} className="overflow-hidden rounded-xl border p-4 hover:border-blue-300 hover:bg-blue-50/20">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <Link href={`/music-studio/${p.id}`} className="min-w-0 flex-1">
                    <div className="font-medium text-gray-900 truncate">{p.title}</div>
                    <div className="mt-1 text-xs text-gray-500">{p.bpm} BPM · {p.time_signature} · updated {new Date(p.updated_at * 1000).toLocaleString()}</div>
                  </Link>
                  <div className="flex gap-2 sm:shrink-0">
                    <button onClick={() => onExport(p.id)} className="flex-1 rounded-md border px-3 py-2 text-xs hover:bg-gray-50 sm:flex-none">Export</button>
                    <button onClick={() => onDelete(p.id)} className="flex-1 rounded-md border px-3 py-2 text-xs text-red-600 hover:bg-red-50 sm:flex-none">Delete</button>
                  </div>
                </div>
              </div>
            ))}
            {!projects.length && <div className="text-sm text-gray-500">No projects yet. Create your first beat.</div>}
          </div>
        </div>
      </div>
    </RequireAuth>
  );
}
