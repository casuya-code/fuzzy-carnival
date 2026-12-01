/** Presets and payload mapping for the Improve Quality hub.

Settings mirror backend validation in `app/services/media_quality.py`; the UI
fills sliders from a preset, then sends the exact values as form fields.
*/

import type {
  MediaQualityMode,
  MediaQualityRequest,
} from "@/lib/api";

export interface ImageQualitySettings {
  preset: string;
  mode: MediaQualityMode;
  denoise: boolean;
  denoise_strength: number;
  sharpen: boolean;
  sharpen_amount: number;
  upscale: boolean;
  upscale_factor: number;
  color_correct: boolean;
  clip_limit: number;
  white_balance: boolean;
  output_format: string;
  background: boolean;
}

export interface VideoQualitySettings {
  preset: string;
  mode: MediaQualityMode;
  denoise: boolean;
  denoise_strength: number;
  sharpen: boolean;
  sharpen_amount: number;
  upscale: boolean;
  upscale_factor: number;
  color_correct: boolean;
  color_strength: number;
  stabilize: boolean;
  loudnorm: boolean;
  /** Encoding quality for the final MP4 (distinct from the enhancement preset). */
  export_quality: string;
  background: boolean;
}

type ImagePresetValues = Omit<ImageQualitySettings, "preset" | "mode" | "background">;
type VideoPresetValues = Omit<
  VideoQualitySettings,
  "preset" | "mode" | "background" | "export_quality"
>;

export const IMAGE_QUALITY_PRESETS: Record<string, ImagePresetValues> = {
  natural: {
    denoise: true, denoise_strength: 6,
    sharpen: true, sharpen_amount: 0.8,
    upscale: true, upscale_factor: 2,
    color_correct: true, clip_limit: 2, white_balance: true,
    output_format: "source",
  },
  portrait: {
    denoise: true, denoise_strength: 9,
    sharpen: true, sharpen_amount: 0.6,
    upscale: true, upscale_factor: 2,
    color_correct: true, clip_limit: 1.5, white_balance: false,
    output_format: "source",
  },
  text: {
    denoise: true, denoise_strength: 4,
    sharpen: true, sharpen_amount: 1.4,
    upscale: true, upscale_factor: 2,
    color_correct: false, clip_limit: 0, white_balance: false,
    output_format: "png",
  },
};

export const VIDEO_QUALITY_PRESETS: Record<string, VideoPresetValues> = {
  social: {
    denoise: true, denoise_strength: 0.5,
    sharpen: true, sharpen_amount: 0.7,
    upscale: true, upscale_factor: 2,
    color_correct: true, color_strength: 0.5,
    stabilize: false, loudnorm: true,
  },
  "low-light": {
    denoise: true, denoise_strength: 0.85,
    sharpen: true, sharpen_amount: 0.6,
    upscale: true, upscale_factor: 2,
    color_correct: true, color_strength: 0.8,
    stabilize: false, loudnorm: true,
  },
  screen: {
    denoise: false, denoise_strength: 0.2,
    sharpen: true, sharpen_amount: 1.1,
    upscale: true, upscale_factor: 2,
    color_correct: false, color_strength: 0.2,
    stabilize: false, loudnorm: false,
  },
  animation: {
    denoise: true, denoise_strength: 0.25,
    sharpen: true, sharpen_amount: 0.9,
    upscale: true, upscale_factor: 2,
    color_correct: true, color_strength: 0.6,
    stabilize: false, loudnorm: true,
  },
  "old-shaky": {
    denoise: true, denoise_strength: 0.9,
    sharpen: true, sharpen_amount: 0.8,
    upscale: true, upscale_factor: 2,
    color_correct: true, color_strength: 0.65,
    stabilize: true, loudnorm: true,
  },
};

export function defaultImageSettings(): ImageQualitySettings {
  return { preset: "natural", mode: "fast", background: false, ...IMAGE_QUALITY_PRESETS.natural };
}

export function defaultVideoSettings(): VideoQualitySettings {
  return { preset: "social", mode: "fast", background: false, export_quality: "high", ...VIDEO_QUALITY_PRESETS.social };
}

export function applyImagePreset(
  current: ImageQualitySettings,
  name: string,
): ImageQualitySettings {
  const values = IMAGE_QUALITY_PRESETS[name];
  if (!values) return current;
  return { ...current, preset: name, ...values };
}

export function applyVideoPreset(
  current: VideoQualitySettings,
  name: string,
): VideoQualitySettings {
  const values = VIDEO_QUALITY_PRESETS[name];
  if (!values) return current;
  return { ...current, preset: name, ...values };
}

export function imageQualityRequest(
  settings: ImageQualitySettings,
  file: File,
  topic: string,
  language: string,
): MediaQualityRequest {
  return {
    file,
    mode: settings.mode,
    preset: settings.preset,
    denoise: settings.denoise,
    denoise_strength: settings.denoise_strength,
    sharpen: settings.sharpen,
    sharpen_amount: settings.sharpen_amount,
    upscale: settings.upscale,
    upscale_factor: settings.upscale_factor,
    color_correct: settings.color_correct,
    clip_limit: settings.clip_limit,
    white_balance: settings.white_balance,
    output_format: settings.output_format,
    background: settings.background,
    topic: topic || "Untitled",
    language: language || "en",
  };
}

export function videoQualityRequest(
  settings: VideoQualitySettings,
  file: File | null,
  videoR2Key: string | null,
  topic: string,
  language: string,
): MediaQualityRequest {
  return {
    file: file || undefined,
    video_r2_key: !file && videoR2Key ? videoR2Key : undefined,
    mode: settings.mode,
    preset: settings.preset,
    denoise: settings.denoise,
    denoise_strength: settings.denoise_strength,
    sharpen: settings.sharpen,
    sharpen_amount: settings.sharpen_amount,
    upscale: settings.upscale,
    upscale_factor: settings.upscale_factor,
    color_correct: settings.color_correct,
    color_strength: settings.color_strength,
    stabilize: settings.stabilize,
    loudnorm: settings.loudnorm,
    export_quality: settings.export_quality,
    background: settings.background,
    topic: topic || "Untitled",
    language: language || "en",
  };
}
