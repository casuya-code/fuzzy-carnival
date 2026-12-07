/** Shared helpers for the ordered photo-to-video builder. */

export type MotionMode = "zoom-in" | "zoom-out" | "pan-left" | "pan-right" | "none";

export const MOTION_OPTIONS: { id: MotionMode; label: string; tip: string }[] = [
  { id: "zoom-in", label: "Zoom in", tip: "Slowly push into each picture." },
  { id: "zoom-out", label: "Zoom out", tip: "Start close and pull back." },
  { id: "pan-left", label: "Pan left", tip: "Glide across the picture to the left." },
  { id: "pan-right", label: "Pan right", tip: "Glide across the picture to the right." },
  { id: "none", label: "Still", tip: "Keep each picture perfectly still." },
];

export const DEFAULT_IMAGE_DURATION_SEC = 30;
export const MIN_IMAGE_DURATION_SEC = 0.5;
export const MAX_IMAGE_DURATION_SEC = 55;
export const MAX_PHOTOS = 500;
export const PHOTO_ACCEPT = "image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp";

export interface PhotoItem {
  id: string;
  file: File;
  url: string;
  durationSec: number;
}

export function clampImageDuration(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_IMAGE_DURATION_SEC;
  return Math.min(
    MAX_IMAGE_DURATION_SEC,
    Math.max(MIN_IMAGE_DURATION_SEC, Math.round(value * 10) / 10)
  );
}

/** Reordering helpers live in lib/reorder; re-exported here for existing imports. */
export { moveItem, reorderItems } from "./reorder";

/** Rough timeline length before transition overlaps. */
export function totalPhotoDuration(items: PhotoItem[]): number {
  return items.reduce((sum, item) => sum + item.durationSec, 0);
}
