import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import QualityGuidePage from "@/app/quality-guide/page";
import {
  QUALITY_MODES,
  QUALITY_PRESETS,
  effectiveBitrate,
  presetSummary,
} from "@/lib/qualityPresets";

describe("Quality Guide page", () => {
  it("renders platform presets and upload checklists", () => {
    render(<QualityGuidePage />);
    expect(screen.getByRole("heading", { name: /quality guide/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Facebook" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Instagram" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "YouTube" })).toBeTruthy();
    expect(screen.getByText(/upload videos in hd/i)).toBeTruthy();
  });

  it("switches platform checklist and selected preset", () => {
    render(<QualityGuidePage />);
    fireEvent.click(screen.getByRole("button", { name: "Instagram" }));
    expect(screen.getAllByText(/upload at highest quality/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/instagram reels/i)).toBeTruthy();
  });

  it("shows quality mode details when Best is selected", () => {
    render(<QualityGuidePage />);
    fireEvent.click(screen.getByRole("button", { name: /best/i }));
    expect(screen.getByText(/crf 18/i)).toBeTruthy();
  });
});

describe("quality preset claims", () => {
  const youtube = QUALITY_PRESETS.find((p) => p.id === "youtube-1080")!;
  const high = QUALITY_MODES.find((m) => m.id === "high")!;
  const max = QUALITY_MODES.find((m) => m.id === "max")!;

  it("reports the bitrate actually applied by the selected mode", () => {
    expect(effectiveBitrate(youtube, high)).toContain("16 Mbps max");
    expect(effectiveBitrate(youtube, max)).toContain("20 Mbps max");
  });

  it("reports the audio bitrate actually applied by the selected mode", () => {
    expect(presetSummary(youtube, high)).toContain("AAC 192 kbps");
    expect(presetSummary(youtube, max)).toContain("AAC 320 kbps");
  });
});
