import { describe, expect, it } from "vitest";
import {
  analyzePixels,
  clamp,
  describeIssues,
  recommendImageSettings,
  recommendVideoSettings,
  type MediaAnalysis,
} from "@/lib/mediaQualityAuto";

function analysis(overrides: Partial<MediaAnalysis> = {}): MediaAnalysis {
  return {
    width: 2400,
    height: 1800,
    brightness: 0.5,
    contrast: 0.25,
    colorCast: 0.01,
    noise: 0.01,
    blur: 0.1,
    issues: [],
    ...overrides,
  };
}

describe("auto-detect analysis", () => {
  it("flags noise, blur, low contrast and colour casts", () => {
    // Flat base with grain-like variations and a red colour cast.
    const width = 32;
    const height = 32;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const i = (y * width + x) * 4;
        const bx = Math.floor(x / 4);
        const by = Math.floor(y / 4);
        const grain = ((bx * 37 + by * 17) % 5) * 12;
        data[i] = 120 + grain;
        data[i + 1] = 120 + grain;
        data[i + 2] = 80 + grain;
        data[i + 3] = 255;
      }
    }
    const issues: string[] = [];
    const result = analyzePixels(data, width, height, issues);
    expect(result.noise).toBeGreaterThan(0.04);
    expect(result.colorCast).toBeGreaterThan(0.05);
    expect(issues.join(" ")).toContain("noise");
    expect(issues.join(" ")).toContain("colour cast");
  });

  it("clamps values to the slider ranges", () => {
    expect(clamp(50, 1, 20)).toBe(20);
    expect(clamp(-5, 0, 1)).toBe(0);
  });

  it("leaves a clean, sharp, high-resolution image mostly untouched", () => {
    const settings = recommendImageSettings(analysis());
    expect(settings.denoise).toBe(false);
    expect(settings.sharpen).toBe(false);
    expect(settings.upscale).toBe(false);
    expect(settings.color_correct).toBe(false);
    expect(settings.white_balance).toBe(false);
    expect(settings.preset).toBe("natural");
  });

  it("raises denoise and sharpen for noisy, soft, low-resolution images", () => {
    const settings = recommendImageSettings(
      analysis({ noise: 0.12, blur: 0.7, width: 640, height: 480, contrast: 0.1 }),
    );
    expect(settings.denoise).toBe(true);
    expect(settings.denoise_strength).toBe(8);
    expect(settings.sharpen).toBe(true);
    expect(settings.sharpen_amount).toBeGreaterThan(1);
    expect(settings.upscale).toBe(true);
    expect(settings.upscale_factor).toBe(4);
    expect(settings.color_correct).toBe(true);
    expect(settings.clip_limit).toBeGreaterThan(0.5);
    expect(settings.preset).toBe("portrait");
  });

  it("keeps suggestions reasonable — never maxes a slider out", () => {
    const worst = recommendImageSettings(
      analysis({ noise: 0.5, blur: 1, contrast: 0, width: 100, height: 100 }),
    );
    expect(worst.denoise_strength).toBeLessThanOrEqual(8);
    expect(worst.sharpen_amount).toBeLessThanOrEqual(2);
    expect(worst.clip_limit).toBeLessThanOrEqual(3);

    const moderate = recommendImageSettings(
      analysis({ noise: 0.06, blur: 0.4, contrast: 0.14, width: 1200, height: 800 }),
    );
    expect(moderate.denoise_strength).toBe(6);
    expect(moderate.sharpen_amount).toBe(1);
    expect(moderate.clip_limit).toBe(0.7);
    expect(moderate.upscale_factor).toBe(2);
  });

  it("recommends a valid video preset and bounded strengths", () => {
    const settings = recommendVideoSettings(
      analysis({ brightness: 0.2, noise: 0.1, blur: 0.5, width: 1280, height: 720 }),
    );
    expect(settings.preset).toBe("low-light");
    expect(settings.denoise_strength).toBeGreaterThan(0);
    expect(settings.denoise_strength).toBeLessThanOrEqual(0.8);
    expect(settings.sharpen_amount).toBeLessThanOrEqual(1.5);
    expect(settings.color_strength).toBeLessThanOrEqual(0.75);
    expect(settings.loudnorm).toBe(true);
    expect(settings.upscale_factor).toBe(2);
  });

  it("describes detected issues in plain language", () => {
    expect(describeIssues(analysis({ issues: ["noise 9%"] }))).toContain("noise 9%");
    expect(describeIssues(analysis())).toContain("no major weaknesses");
  });

  it("generates distinct notes from distinct measurements — no canned text", () => {
    const first = describeIssues(
      analysis({ issues: ["noise 9%", "low resolution 800×600"] }),
    );
    const second = describeIssues(
      analysis({ issues: ["noise 14%", "low resolution 480×320"] }),
    );
    expect(first).not.toBe(second);
    expect(first).toContain("800×600");
    expect(second).toContain("480×320");
  });
});
