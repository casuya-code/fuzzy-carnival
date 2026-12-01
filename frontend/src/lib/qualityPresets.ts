export type QualityPlatform = "facebook" | "instagram" | "youtube";
export type QualityModeId = "fast" | "social" | "high" | "max";

export interface QualityPreset {
  id: string;
  platform: QualityPlatform;
  kind: "reel" | "feed" | "story" | "long" | "fourk" | "photo";
  label: string;
  ratio: string;
  width: number;
  height: number;
  fps: 30 | 60;
  bitrate: string;
  maxRateMbps: number;
  audioBitrate: string;
  note: string;
}

export interface QualityMode {
  id: QualityModeId;
  label: string;
  detail: string;
  crf: number;
  preset: string;
  maxRateMbps: number;
  audioBitrate: string;
}

export const QUALITY_PRESETS: QualityPreset[] = [
  {
    id: "facebook-reels",
    platform: "facebook",
    kind: "reel",
    label: "Facebook Reels",
    ratio: "9:16",
    width: 1080,
    height: 1920,
    fps: 30,
    bitrate: "12–16 Mbps",
    maxRateMbps: 16,
    audioBitrate: "192 kbps",
    note: "Vertical Reels export. Upload the final file with HD upload enabled.",
  },
  {
    id: "facebook-feed",
    platform: "facebook",
    kind: "feed",
    label: "Facebook Feed video",
    ratio: "16:9",
    width: 1920,
    height: 1080,
    fps: 30,
    bitrate: "12–16 Mbps",
    maxRateMbps: 16,
    audioBitrate: "192 kbps",
    note: "Standard feed video. Square 1080×1080 or portrait 1080×1350 also work well.",
  },
  {
    id: "facebook-photo",
    platform: "facebook",
    kind: "photo",
    label: "Facebook photo",
    ratio: "4:5 / 1:1",
    width: 1080,
    height: 1350,
    fps: 30,
    bitrate: "JPG quality 90+",
    maxRateMbps: 0,
    audioBitrate: "—",
    note: "Use a sharp original image, not a screenshot or a re-downloaded post.",
  },
  {
    id: "instagram-reels",
    platform: "instagram",
    kind: "reel",
    label: "Instagram Reels",
    ratio: "9:16",
    width: 1080,
    height: 1920,
    fps: 30,
    bitrate: "12–16 Mbps",
    maxRateMbps: 16,
    audioBitrate: "192 kbps",
    note: "Reels and Stories use the same vertical size. Upload at highest quality over WiFi.",
  },
  {
    id: "instagram-feed-square",
    platform: "instagram",
    kind: "feed",
    label: "Instagram Feed square",
    ratio: "1:1",
    width: 1080,
    height: 1080,
    fps: 30,
    bitrate: "12–16 Mbps",
    maxRateMbps: 16,
    audioBitrate: "192 kbps",
    note: "Classic square feed post. Keep important text away from the edges.",
  },
  {
    id: "instagram-feed-portrait",
    platform: "instagram",
    kind: "feed",
    label: "Instagram Feed portrait",
    ratio: "4:5",
    width: 1080,
    height: 1350,
    fps: 30,
    bitrate: "12–16 Mbps",
    maxRateMbps: 16,
    audioBitrate: "192 kbps",
    note: "Portrait feed posts take more screen space on mobile.",
  },
  {
    id: "instagram-photo",
    platform: "instagram",
    kind: "photo",
    label: "Instagram photo",
    ratio: "4:5 / 1:1",
    width: 1080,
    height: 1350,
    fps: 30,
    bitrate: "JPG quality 90+",
    maxRateMbps: 0,
    audioBitrate: "—",
    note: "Use sRGB colors and a high-quality original file.",
  },
  {
    id: "youtube-shorts",
    platform: "youtube",
    kind: "reel",
    label: "YouTube Shorts",
    ratio: "9:16",
    width: 1080,
    height: 1920,
    fps: 30,
    bitrate: "12–16 Mbps",
    maxRateMbps: 16,
    audioBitrate: "192 kbps",
    note: "Shorts use vertical 1080×1920. Upload through Studio when possible.",
  },
  {
    id: "youtube-1080",
    platform: "youtube",
    kind: "long",
    label: "YouTube 1080p",
    ratio: "16:9",
    width: 1920,
    height: 1080,
    fps: 30,
    bitrate: "16 Mbps target / 20 Mbps max",
    maxRateMbps: 20,
    audioBitrate: "192 kbps (320 kbps in Best)",
    note: "Best default for normal YouTube videos. Use 60fps only when the source has fast motion.",
  },
  {
    id: "youtube-4k",
    platform: "youtube",
    kind: "fourk",
    label: "YouTube 4K target",
    ratio: "16:9",
    width: 3840,
    height: 2160,
    fps: 30,
    bitrate: "35–45 Mbps",
    maxRateMbps: 45,
    audioBitrate: "192 kbps (320 kbps in Best)",
    note: "This app targets 4K by upscaling. Use only when the source already has real 4K-level detail.",
  },
  {
    id: "youtube-thumbnail",
    platform: "youtube",
    kind: "photo",
    label: "YouTube thumbnail",
    ratio: "16:9",
    width: 1280,
    height: 720,
    fps: 30,
    bitrate: "JPG/PNG quality 90+",
    maxRateMbps: 0,
    audioBitrate: "—",
    note: "Keep the face and text large enough to read on a phone.",
  },
];

export const QUALITY_MODES: QualityMode[] = [
  {
    id: "fast",
    label: "Fast preview",
    detail: "Quick draft only. Smaller file, lower detail.",
    crf: 26,
    preset: "veryfast",
    maxRateMbps: 8,
    audioBitrate: "128 kbps",
  },
  {
    id: "social",
    label: "Social standard",
    detail: "Balanced default for everyday posts.",
    crf: 22,
    preset: "veryfast",
    maxRateMbps: 12,
    audioBitrate: "160 kbps",
  },
  {
    id: "high",
    label: "High quality",
    detail: "Sharper final export. Slower, larger file.",
    crf: 20,
    preset: "fast",
    maxRateMbps: 16,
    audioBitrate: "192 kbps",
  },
  {
    id: "max",
    label: "Best",
    detail: "Maximum detail for important uploads. Slowest.",
    crf: 18,
    preset: "medium",
    maxRateMbps: 20,
    audioBitrate: "320 kbps",
  },
];

export const UPLOAD_CHECKLISTS: Record<QualityPlatform, string[]> = {
  facebook: [
    "Settings → Media → Upload Videos in HD = ON.",
    "Upload over WiFi, not mobile data.",
    "Upload the exported file directly — no extra edits inside Facebook.",
    "Do not re-upload a video downloaded from another social app.",
  ],
  instagram: [
    "Settings → Media Quality → Upload at Highest Quality = ON.",
    "Upload Reels and stories over WiFi.",
    "Add all text, music, and effects before export — not inside Instagram.",
    "Do not re-upload a downloaded Reel or TikTok video.",
  ],
  youtube: [
    "Upload through YouTube Studio on a computer when possible.",
    "Video quality preference → Always HD.",
    "Use 4K only when the exported file and source footage are true 4K.",
    "Keep the original high-quality file — do not replace it with a compressed copy.",
  ],
};

export const QUALITY_MISTAKES = [
  {
    title: "Uploading with mobile data",
    detail: "Apps compress harder to save data. Always use WiFi for final uploads.",
  },
  {
    title: "Re-uploading a downloaded video",
    detail: "A video downloaded from TikTok or Instagram is already compressed. Uploading it again doubles that compression.",
  },
  {
    title: "Editing again inside the social app",
    detail: "Adding music, filters, or text inside the app causes another compression pass. Finish editing first.",
  },
] as const;

export const PLATFORM_LABELS: Record<QualityPlatform, string> = {
  facebook: "Facebook",
  instagram: "Instagram",
  youtube: "YouTube",
};

export function effectiveBitrate(preset: QualityPreset, mode: QualityMode): string {
  if (preset.kind === "photo" || preset.maxRateMbps <= 0) return preset.bitrate;
  const applied = Math.min(preset.maxRateMbps, mode.maxRateMbps);
  return `${applied} Mbps max (${mode.label} mode; preset range ${preset.bitrate})`;
}

export function presetSummary(preset: QualityPreset, mode: QualityMode): string {
  const resolution = `${preset.width}×${preset.height}`;
  const fps = preset.fps === 60 ? "60fps" : "30fps";
  return `${PLATFORM_LABELS[preset.platform]} · ${preset.label}: ${resolution} (${preset.ratio}), ${fps}, H.264 MP4, ${effectiveBitrate(preset, mode)}, AAC ${mode.audioBitrate}, quality ${mode.label}. Upload checklist: ${UPLOAD_CHECKLISTS[preset.platform].join(" ")}`;
}
