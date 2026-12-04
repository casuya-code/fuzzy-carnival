"use client";

import { useState } from "react";
import { getMusicCertificate } from "@/lib/musicStudioApi";
import type { ProvenanceCertificate } from "@/types/musicStudio";

export default function ProvenancePanel({ projectId }: { projectId: string }) {
  const [cert, setCert] = useState<ProvenanceCertificate | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setBusy(true); setError(null);
    try { setCert(await getMusicCertificate(projectId)); }
    catch (e: any) { setError(e?.message || "Failed to load certificate"); }
    finally { setBusy(false); }
  };

  const download = () => {
    if (!cert) return;
    const blob = new Blob([JSON.stringify(cert, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `provenance-${projectId}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="overflow-hidden rounded-xl border bg-white p-3 sm:p-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="text-sm font-semibold">Copyright Provenance</div>
          <div className="text-xs text-gray-500">Server-recorded asset hashes and project events for ownership proof.</div>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:flex">
          <button onClick={load} disabled={busy} className="rounded-lg border px-4 py-2.5 text-sm hover:bg-gray-50 disabled:opacity-50">{busy ? "Loading..." : "Generate"}</button>
          <button onClick={download} disabled={!cert} className="rounded-lg border px-4 py-2.5 text-sm hover:bg-gray-50 disabled:opacity-50">Download JSON</button>
        </div>
      </div>
      {error && <div className="mt-2 text-sm text-red-600">{error}</div>}
      {cert && (
        <div className="mt-3 space-y-2 text-xs text-gray-700">
          <div><span className="font-medium">Certificate SHA-256:</span> <code className="break-all">{cert.certificate_sha256}</code></div>
          <div><span className="font-medium">Assets:</span> {cert.assets.length} · <span className="font-medium">Events:</span> {cert.events.length}</div>
          <pre className="max-h-64 overflow-auto rounded bg-gray-50 p-2 text-[11px]">{JSON.stringify(cert, null, 2)}</pre>
        </div>
      )}
    </div>
  );
}
