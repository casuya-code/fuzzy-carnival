"use client";

import { useEffect, useState } from "react";
import RequireAuth from "@/components/RequireAuth";
import SampleUploader from "@/components/music-studio/SampleUploader";
import { deleteMusicAsset, listMusicAssets } from "@/lib/musicStudioApi";
import { useVaultStore } from "@/store/useVaultStore";

export default function MusicVaultPage() {
  const { assets, setAssets, removeAsset } = useVaultStore();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listMusicAssets().then(setAssets).catch((e) => setError(e?.message || "Failed to load assets"));
  }, [setAssets]);

  const onDelete = async (id: string) => {
    try { await deleteMusicAsset(id); removeAsset(id); }
    catch (e: any) { setError(e?.message || "Delete failed"); }
  };

  return (
    <RequireAuth>
      <div className="space-y-6">
        <div className="overflow-hidden rounded-2xl border bg-white p-4 sm:p-6">
          <h1 className="text-2xl font-bold text-gray-900">Music Vault</h1>
          <p className="mt-1 text-sm text-gray-600">Your private samples and recordings. Every upload is hashed (SHA-256) for provenance.</p>
        </div>
        <SampleUploader />
        {error && <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}
        <div className="overflow-hidden rounded-2xl border bg-white p-4 sm:p-6">
          <h2 className="text-lg font-semibold">Assets</h2>
          <div className="mt-3 space-y-2">
            {assets.map((a) => (
              <div key={a.id} className="flex flex-col gap-3 rounded-lg border p-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <div className="font-medium text-gray-900 truncate">{a.filename}</div>
                  <div className="text-xs text-gray-500 break-all">SHA-256: {a.sha256}</div>
                  <div className="text-xs text-gray-500">{a.kind} · {(a.bytes/1024).toFixed(1)} KB · {new Date(a.created_at*1000).toLocaleString()}</div>
                </div>
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  {a.url && <audio controls src={a.url} className="h-10 w-full sm:w-56" />}
                  <button onClick={() => onDelete(a.id)} className="w-full rounded-lg border px-3 py-2 text-xs text-red-600 hover:bg-red-50 sm:w-auto">Delete</button>
                </div>
              </div>
            ))}
            {!assets.length && <div className="text-sm text-gray-500">No assets yet.</div>}
          </div>
        </div>
      </div>
    </RequireAuth>
  );
}
