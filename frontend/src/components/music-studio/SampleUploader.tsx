"use client";

import { useRef, useState } from "react";
import DropZone from "@/components/DropZone";
import { uploadMusicAsset } from "@/lib/musicStudioApi";
import { useVaultStore } from "@/store/useVaultStore";

export default function SampleUploader({ projectId }: { projectId?: string }) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const upsert = useVaultStore((s) => s.upsertAsset);

  const onFiles = async (files: File[]) => {
    if (!files.length) return;
    setBusy(true); setError(null);
    try {
      for (const file of files) {
        const asset = await uploadMusicAsset({ file, filename: file.name, kind: "sample", projectId });
        upsert(asset);
      }
    } catch (e: any) {
      setError(e?.message || "Upload failed");
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  return (
    <div className="overflow-hidden rounded-xl border bg-white p-3 sm:p-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="text-sm font-semibold">Vault Samples</div>
          <div className="text-xs text-gray-500">Upload your own audio. Files are SHA-256 hashed and recorded for provenance.</div>
        </div>
        <button onClick={() => inputRef.current?.click()} disabled={busy} className="w-full rounded-lg bg-blue-600 px-4 py-2.5 text-sm text-white disabled:opacity-50 sm:w-auto">{busy ? "Uploading..." : "Upload"}</button>
      </div>
      <input ref={inputRef} type="file" accept="audio/*,.wav,.mp3,.ogg,.m4a,.flac,.webm" multiple className="hidden" onChange={(e) => void onFiles(Array.from(e.target.files || []))} />
      <div className="mt-3">
        <DropZone
          accept="audio/*,.wav,.mp3,.ogg,.m4a,.flac,.webm"
          label="Drop audio samples here"
          hint="WAV, MP3, OGG, M4A, FLAC or WebM — files are hashed for provenance."
          rejectMessage="Only audio files can be uploaded here."
          disabled={busy}
          onFiles={(files) => void onFiles(files)}
        />
      </div>
      {error && <div className="mt-2 text-sm text-red-600">{error}</div>}
    </div>
  );
}
