export type AspectRatio = "4:5" | "9:16" | "16:9";

export interface PlatformAspect {
  ratio: AspectRatio;
  label: string;
  tip: string;
}

export const PLATFORM_ASPECTS: PlatformAspect[] = [
  { ratio: "4:5", label: "Feed 4:5", tip: "Instagram/Facebook feed portrait (recommended). Output 1080x1350 (4:5). Full image visible, safe margins, no stretch." },
  { ratio: "9:16", label: "Reel / Story / Short", tip: "Instagram/Facebook Reels+Stories, TikTok video, YouTube Shorts. Output 1080x1920 (9:16). Full image centered with safe margins + blurred background." },
  { ratio: "16:9", label: "Landscape 16:9", tip: "YouTube/Facebook landscape. Output 1920x1080 (16:9). Full image visible, safe margins, no stretch." },
];
