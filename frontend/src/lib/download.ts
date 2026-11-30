/** Force a file download even when its URL is cross-origin.

 * The HTML ``download`` attribute is ignored for cross-origin URLs, so a plain
 * ``<a href download>`` just opens the file in a new tab. This helper fetches
 * the bytes first (when CORS allows it) and saves them via a blob URL, falling
 * back to a normal anchor click when fetching is not possible.
 */
export async function downloadUrl(url: string, filename?: string): Promise<void> {
  const fallbackName =
    filename ||
    (url.split("?")[0].split("/").pop() || "download").trim() ||
    "download";

  // Try a true force-download via a blob URL first.
  try {
    const res = await fetch(url, { mode: "cors", credentials: "omit" });
    if (!res.ok) throw new Error(`Download failed (${res.status})`);
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = objectUrl;
    a.download = fallbackName;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    a.remove();
    // Revoke after the browser has had a chance to start the download.
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    return;
  } catch {
    // Fall through to the anchor-based fallback below.
  }

  const a = document.createElement("a");
  a.href = url;
  a.download = fallbackName;
  a.target = "_blank";
  a.rel = "noreferrer";
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** Convenience wrapper returning a click handler. */
export function downloadOnClick(url: string, filename?: string): () => void {
  return () => {
    void downloadUrl(url, filename);
  };
}