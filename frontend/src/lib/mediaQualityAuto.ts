/** Client-side media analysis for the Improve Quality "Auto-detect" button.

 * No server round trip: we sample the image (or one video frame) on a small
 * canvas, estimate the main weaknesses (noise, blur, low contrast, colour
 * casts, low resolution), then map those estimates onto the same slider values
 * the user would otherwise set by hand. Results are advisory suggestions — the
 * user can still drag any slider afterwards.
 */

import type {
  ImageQualitySettings,
  VideoQualitySettings,
} from "@/lib/mediaQuality";

export interface MediaAnalysis {
  width: number;
  height: number;
  /** Mean luminance, 0..1. */
  brightness: number;
  /** Luminance standard deviation, 0..1. Low means flat / washed out. */
  contrast: number;
  /** Largest channel-mean difference, 0..1. High means a colour cast. */
  colorCast: number;
  /** Estimated noise in flat regions, 0..1. */
  noise: number;
  /** Estimated blur, 0..1 (1 = very soft). */
  blur: number;
  /** Human-readable list of detected weaknesses. */
  issues: string[];
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** Analyse raw RGBA pixels. Exported separately so it can be unit-tested. */
export function analyzePixels(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  issues: string[],
): Omit<MediaAnalysis, "issues"> {
  const count = width * height;
  const luminance = new Float32Array(count);
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let sumY = 0;
  let sumY2 = 0;

  for (let i = 0; i < count; i += 1) {
    const r = data[i * 4];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    sumR += r;
    sumG += g;
    sumB += b;
    const y = 0.299 * r + 0.587 * g + 0.114 * b;
    luminance[i] = y;
    sumY += y;
    sumY2 += y * y;
  }

  const meanR = sumR / count;
  const meanG = sumG / count;
  const meanB = sumB / count;
  const meanY = sumY / count;
  const contrast = Math.sqrt(Math.max(0, sumY2 / count - meanY * meanY)) / 255;
  const brightness = meanY / 255;
  const colorCast =
    Math.max(
      Math.abs(meanR - meanG),
      Math.abs(meanG - meanB),
      Math.abs(meanR - meanB),
    ) / 255;

  // Neighbour differences give a cheap sharpness estimate. Flat pixels (small
  // neighbour difference) are then measured for variance = noise.
  const gradient = new Float32Array(count);
  let gradientSum = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x;
      const right = x < width - 1 ? i + 1 : i;
      const down = y < height - 1 ? i + width : i;
      const g = Math.abs(luminance[i] - luminance[right]) +
        Math.abs(luminance[i] - luminance[down]);
      gradient[i] = g;
      gradientSum += g;
    }
  }
  const avgGradient = gradientSum / count;

  const flatThreshold = avgGradient * 0.5 + 1;
  let flatCount = 0;
  let flatSum = 0;
  let flatSum2 = 0;
  for (let i = 0; i < count; i += 1) {
    if (gradient[i] < flatThreshold) {
      flatCount += 1;
      flatSum += luminance[i];
      flatSum2 += luminance[i] * luminance[i];
    }
  }
  const noise = flatCount > 12
    ? Math.sqrt(Math.max(0, flatSum2 / flatCount - (flatSum / flatCount) ** 2)) / 255
    : 0;

  const blur = clamp(1 - avgGradient / 16, 0, 1);

  // Labels carry the live measurement, so two different files never produce
  // the same note — the text is computed, not a canned sentence.
  const pct = (value: number) => `${Math.round(value * 100)}%`;
  if (noise > 0.04) issues.push(`noise ${pct(noise)}`);
  if (blur > 0.35) issues.push(`blur ${pct(blur)}`);
  if (contrast < 0.17) issues.push(`low contrast ${pct(contrast)}`);
  if (colorCast > 0.055) issues.push(`colour cast ${pct(colorCast)}`);
  if (brightness < 0.28) issues.push(`underexposed ${pct(brightness)}`);
  if (brightness > 0.82) issues.push(`overexposed ${pct(brightness)}`);
  if (Math.min(width, height) < 1000) issues.push(`low resolution ${width}×${height}`);

  return {
    width,
    height,
    brightness,
    contrast,
    colorCast,
    noise,
    blur,
  };
}

function canvasFromSource(
  source: HTMLImageElement | HTMLVideoElement,
  sourceWidth: number,
  sourceHeight: number,
  issues: string[],
): MediaAnalysis {
  const maxSide = 320;
  const scale = Math.min(1, maxSide / Math.max(sourceWidth, sourceHeight));
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas 2D is unavailable");
  ctx.drawImage(source, 0, 0, width, height);
  const data = ctx.getImageData(0, 0, width, height).data;
  return {
    ...analyzePixels(data, width, height, issues),
    width: sourceWidth,
    height: sourceHeight,
    issues,
  };
}

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not decode this image"));
    };
    image.src = url;
  });
}

export async function analyzeImage(file: File): Promise<MediaAnalysis> {
  const image = await loadImage(file);
  const issues: string[] = [];
  return canvasFromSource(
    image,
    image.naturalWidth,
    image.naturalHeight,
    issues,
  );
}

function loadVideoFrame(file: File): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.muted = true;
    video.preload = "auto";
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(url);
      resolve(video);
    };
    const fail = () => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(url);
      reject(new Error("Could not decode a frame from this video"));
    };
    video.onerror = fail;
    video.onloadeddata = () => {
      const duration = Number.isFinite(video.duration) ? video.duration : 0;
      const target = Math.min(1, duration * 0.1);
      if (target > 0.05) {
        video.currentTime = target;
        video.onseeked = finish;
      } else {
        finish();
      }
    };
    video.src = url;
    video.load();
  });
}

export async function analyzeVideo(file: File): Promise<MediaAnalysis> {
  const video = await loadVideoFrame(file);
  const issues: string[] = [];
  return canvasFromSource(
    video,
    video.videoWidth,
    video.videoHeight,
    issues,
  );
}

export function describeIssues(analysis: MediaAnalysis): string {
  return analysis.issues.length
    ? `Detected: ${analysis.issues.join(", ")}.`
    : "Detected: no major weaknesses — kept a light touch.";
}

/** Map analysis estimates onto the image sliders/toggles. */
export function recommendImageSettings(
  analysis: MediaAnalysis,
): Partial<ImageQualitySettings> {
  const { noise, blur, contrast, colorCast, width, height } = analysis;
  const shortSide = Math.min(width, height);
  const denoise = noise > 0.035;
  const sharpen = blur > 0.28;
  const colorCorrect = contrast < 0.17 || colorCast > 0.05;
  const preset = noise > 0.09
    ? "portrait"
    : blur > 0.55
      ? "text"
      : "natural";

  return {
    preset,
    denoise,
    // Gentle, graduated mapping: a mild flaw gets a mild correction, and 8 is
    // the proven sweet spot — even badly noisy images are capped there so
    // detail is never smeared away.
    denoise_strength: denoise
      ? clamp(Math.round(noise * 100), 3, 8)
      : 2,
    sharpen,
    sharpen_amount: sharpen ? clamp(round1(blur * 2.5), 0.3, 2) : 0.2,
    upscale: shortSide < 1600,
    upscale_factor: shortSide < 640 ? 4 : 2,
    color_correct: colorCorrect,
    clip_limit: colorCorrect
      ? clamp(round1((0.2 - contrast) * 12), 0.3, 3)
      : 0.3,
    white_balance: colorCast > 0.045,
  };
}

/** Map analysis estimates onto the video sliders/toggles. */
export function recommendVideoSettings(
  analysis: MediaAnalysis,
): Partial<VideoQualitySettings> {
  const { noise, blur, contrast, colorCast, brightness, width, height } = analysis;
  const shortSide = Math.min(width, height);
  const denoise = noise > 0.035;
  const sharpen = blur > 0.28;
  const colorCorrect = contrast < 0.17 || colorCast > 0.05;
  const preset = brightness < 0.35 && noise > 0.07
    ? "low-light"
    : noise > 0.08 && blur > 0.45
      ? "old-shaky"
      : contrast > 0.22 && noise < 0.03
        ? "screen"
        : "social";

  return {
    preset,
    denoise,
    // Same conservative approach for video — no maxing out for mild issues.
    denoise_strength: denoise
      ? clamp(round1(noise * 7), 0.1, 0.8)
      : 0.1,
    sharpen,
    sharpen_amount: sharpen ? clamp(round1(blur * 1.8), 0.2, 1.5) : 0.2,
    upscale: shortSide < 1280,
    upscale_factor: shortSide < 480 ? 4 : 2,
    color_correct: colorCorrect,
    color_strength: colorCorrect
      ? clamp(round1((0.2 - contrast) * 3), 0.2, 0.75)
      : 0.2,
    stabilize: false,
    loudnorm: true,
  };
}
