/** Shared helpers for the ordered photo-to-video builder. */

export type MotionMode = "zoom-in" | "zoom-out" | "pan-left" | "pan-right" | "none";

export const MOTION_OPTIONS: { id: MotionMode; label: string; tip: string }[] = [
  { id: "zoom-in", label: "Zoom in", tip: "Slowly push into each picture." },
  { id: "zoom-out", label: "Zoom out", tip: "Start close and pull back." },
  { id: "pan-left", label: "Pan left", tip: "Glide across the picture to the left." },
  { id: "pan-right", label: "Pan right", tip: "Glide across the picture to the right." },
  { id: "none", label: "Still", tip: "Keep each picture perfectly still." },
];

export const DEFAULT_IMAGE_DURATION_SEC = 3;
export const MIN_IMAGE_DURATION_SEC = 0.5;
export const MAX_IMAGE_DURATION_SEC = 20;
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

/** Move one item to a new position without mutating the input. */
export function moveItem<T>(items: T[], from: number, to: number): T[] {
  if (
    from === to ||
    from < 0 ||
    to < 0 ||
    from >= items.length ||
    to >= items.length
  ) {
    return items;
  }
  const next = [...items];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

/** Reorder by explicit indexes. Invalid permutations leave the list unchanged. */
export function reorderItems<T>(items: T[], order: number[]): T[] {
  const valid =
    order.length === items.length &&
    new Set(order).size === items.length &&
    order.every((i) => Number.isInteger(i) && i >= 0 && i < items.length);
  return valid ? order.map((i) => items[i]) : items;
}

/** Rough timeline length before transition overlaps. */
export function totalPhotoDuration(items: PhotoItem[]): number {
  return items.reduce((sum, item) => sum + item.durationSec, 0);
}
