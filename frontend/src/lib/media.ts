/** Read a file's media metadata entirely in the browser (no upload). */
const DURATION_TIMEOUT_MS = 8_000;

/** Accept lists shared by the file pickers and the drag-and-drop zones. */
export const VIDEO_ACCEPT = "video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm";
export const AUDIO_ACCEPT = "audio/*,.mp3,.wav,.m4a,.ogg,.flac,.aac,.webm";

/**
 * Does a dropped file satisfy an `accept` list (mime types and/or extensions)?
 * Unlike the native input filter this also runs on files from a drag event.
 */
export function fileMatchesAccept(file: File, accept: string): boolean {
  const name = file.name.toLowerCase();
  const type = (file.type || "").toLowerCase();
  return accept.split(",").some((raw) => {
    const entry = raw.trim().toLowerCase();
    if (!entry) return false;
    if (entry.startsWith(".")) return name.endsWith(entry);
    if (entry.endsWith("/*")) return type.startsWith(entry.slice(0, -1));
    return type === entry;
  });
}

export interface VideoMeta {
  duration: number;
  width: number;
  height: number;
}

export function getVideoMeta(file: File): Promise<VideoMeta> {
  return new Promise((resolve) => {
    if (typeof document === "undefined") {
      resolve({ duration: 0, width: 0, height: 0 });
      return;
    }
    const el = document.createElement("video");
    const url = URL.createObjectURL(file);
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (meta: VideoMeta) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      el.onloadedmetadata = null;
      el.onerror = null;
      URL.revokeObjectURL(url);
      resolve(meta);
    };

    timer = setTimeout(
      () => finish({ duration: 0, width: 0, height: 0 }),
      DURATION_TIMEOUT_MS,
    );
    el.preload = "metadata";
    el.onloadedmetadata = () =>
      finish({
        duration: Number.isFinite(el.duration) ? el.duration : 0,
        width: el.videoWidth || 0,
        height: el.videoHeight || 0,
      });
    el.onerror = () => finish({ duration: 0, width: 0, height: 0 });
    el.src = url;
  });
}

export function getMediaDuration(
  file: File,
  kind: "video" | "audio" = "video"
): Promise<number> {
  if (kind === "video") {
    return getVideoMeta(file).then((m) => m.duration);
  }
  return new Promise((resolve) => {
    if (typeof document === "undefined") {
      resolve(0);
      return;
    }
    const el = document.createElement("audio");
    const url = URL.createObjectURL(file);
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (value: number) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      el.onloadedmetadata = null;
      el.onerror = null;
      URL.revokeObjectURL(url);
      resolve(value);
    };

    timer = setTimeout(() => finish(0), DURATION_TIMEOUT_MS);
    el.preload = "metadata";
    el.onloadedmetadata = () =>
      finish(Number.isFinite(el.duration) ? el.duration : 0);
    el.onerror = () => finish(0);
    el.src = url;
  });
}
