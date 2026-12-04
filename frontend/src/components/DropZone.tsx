"use client";

import { useState } from "react";
import { fileMatchesAccept } from "@/lib/media";

interface DropZoneProps {
  /** Accept list, same syntax as `<input type="file" accept>`. */
  accept: string;
  /** Main instruction line, e.g. "Drop a video here". */
  label: string;
  /** Optional secondary line (formats, hints). */
  hint?: string;
  /** Message shown when dropped files fail `accept`. */
  rejectMessage?: string;
  /** Dynamic alternative to `rejectMessage`, called with the rejected files. */
  describeReject?: (rejected: File[]) => string;
  disabled?: boolean;
  /** Called with the dropped files that match `accept`. */
  onFiles: (files: File[]) => void;
  /** Extra content inside the zone (e.g. a browse button). */
  children?: React.ReactNode;
  className?: string;
}

/**
 * Dashed drag-and-drop zone shared by the tool pages.
 * Validates drops against `accept` (the native input filter does not apply to
 * drag events) and reports skipped files inline.
 */
export default function DropZone({
  accept,
  label,
  hint,
  rejectMessage,
  describeReject,
  disabled = false,
  onFiles,
  children,
  className = "",
}: DropZoneProps) {
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleDrop = (event: React.DragEvent) => {
    event.preventDefault();
    setDragging(false);
    if (disabled) return;
    const dropped = Array.from(event.dataTransfer?.files ?? []);
    if (dropped.length === 0) return;
    const accepted = dropped.filter((file) => fileMatchesAccept(file, accept));
    const rejected = dropped.length - accepted.length;
    if (rejected > 0) {
      const rejectedFiles = dropped.filter((file) => !fileMatchesAccept(file, accept));
      setError(
        describeReject?.(rejectedFiles) ??
          rejectMessage ??
          `Skipped ${rejected} ${rejected === 1 ? "file" : "files"} — wrong format for this drop zone.`,
      );
    } else {
      setError(null);
    }
    if (accepted.length > 0) onFiles(accepted);
  };

  return (
    <div className={className}>
      <div
        onDragOver={(event) => {
          event.preventDefault();
          if (!disabled) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        className={`rounded-xl border-2 border-dashed px-4 py-5 text-center transition ${
          dragging ? "border-blue-500 bg-blue-50" : "border-gray-300 bg-gray-50"
        } ${disabled ? "opacity-60" : ""}`}
      >
        <p className="text-sm font-medium text-gray-700">{label}</p>
        {hint && <p className="mt-1 text-xs text-gray-500">{hint}</p>}
        {children}
      </div>
      {error && (
        <p role="alert" className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}
