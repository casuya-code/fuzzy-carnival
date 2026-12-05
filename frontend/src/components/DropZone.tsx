"use client";

import { useRef, useState } from "react";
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
  /** Makes the whole zone clickable/keyboard-activatable (e.g. to open a picker). */
  onActivate?: () => void;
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
  onActivate,
  children,
  className = "",
}: DropZoneProps) {
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Counter (not boolean) so moving over a child doesn't flicker the highlight.
  const dragDepth = useRef(0);

  const handleDragEnter = (event: React.DragEvent) => {
    event.preventDefault();
    if (disabled) return;
    dragDepth.current += 1;
    setDragging(true);
  };

  const handleDragOver = (event: React.DragEvent) => {
    event.preventDefault();
    if (disabled) return;
    event.dataTransfer.dropEffect = "copy";
    if (!dragging) setDragging(true);
  };

  const handleDragLeave = (event: React.DragEvent) => {
    event.preventDefault();
    if (disabled) return;
    dragDepth.current -= 1;
    if (dragDepth.current <= 0) {
      dragDepth.current = 0;
      setDragging(false);
    }
  };

  const handleDrop = (event: React.DragEvent) => {
    event.preventDefault();
    dragDepth.current = 0;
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

  const handleActivate = (event: React.MouseEvent | React.KeyboardEvent) => {
    if (disabled || !onActivate) return;
    const target = event.target as HTMLElement;
    if (target.closest("button, a, input, label, select, textarea")) return;
    onActivate();
  };

  return (
    <div className={className}>
      <div
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        onClick={onActivate ? handleActivate : undefined}
        onKeyDown={
          onActivate
            ? (event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  handleActivate(event);
                }
              }
            : undefined
        }
        role={onActivate ? "button" : undefined}
        tabIndex={onActivate && !disabled ? 0 : undefined}
        aria-disabled={onActivate && disabled ? true : undefined}
        className={`rounded-xl border-2 border-dashed px-4 py-5 text-center transition ${
          dragging ? "border-blue-500 bg-blue-50 ring-2 ring-blue-200" : "border-gray-300 bg-gray-50 hover:border-gray-400 hover:bg-gray-100/70"
        } ${disabled ? "opacity-60" : ""} ${onActivate && !disabled ? "cursor-pointer" : ""}`}
      >
        <div className={`mx-auto mb-2 flex h-10 w-10 items-center justify-center rounded-full ring-1 ${dragging ? "bg-blue-100 text-blue-600 ring-blue-200" : "bg-white text-gray-400 ring-gray-200"}`}>
          <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 16V4" />
            <path d="m8 8 4-4 4 4" />
            <path d="M4 20h16" />
          </svg>
        </div>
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
