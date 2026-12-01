import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildMediaQualityForm,
  isMediaQualityJob,
  processMediaQuality,
} from "@/lib/api";
import {
  applyImagePreset,
  applyVideoPreset,
  defaultImageSettings,
  defaultVideoSettings,
  imageQualityRequest,
  videoQualityRequest,
} from "@/lib/mediaQuality";

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as any;
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(async () => jsonResponse({}));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  if (window.localStorage) window.localStorage.clear();
});

describe("media quality payloads", () => {
  it("sends explicit booleans and numbers for image processing", () => {
    const file = new File(["png"], "portrait.png", { type: "image/png" });
    const settings = applyImagePreset(defaultImageSettings(), "text");
    const request = imageQualityRequest(settings, file, "My text", "en");
    const fd = buildMediaQualityForm("image", request);

    const sent = fd.get("image") as File;
    expect(sent.name).toBe("portrait.png");
    expect(sent.type).toBe("image/png");
    expect(fd.get("preset")).toBe("text");
    expect(fd.get("denoise_strength")).toBe("4");
    expect(fd.get("sharpen_amount")).toBe("1.4");
    expect(fd.get("color_correct")).toBe("false");
    expect(fd.get("clip_limit")).toBe("0");
    expect(fd.get("white_balance")).toBe("false");
    expect(fd.get("upscale_factor")).toBe("2");
    expect(fd.get("output_format")).toBe("png");
    expect(fd.get("background")).toBe("false");
    expect(fd.get("topic")).toBe("My text");
  });

  it("uses a saved video key when no new file is uploaded", () => {
    const settings = applyVideoPreset(defaultVideoSettings(), "old-shaky");
    const request = videoQualityRequest(settings, null, "video/old.mp4", "Clip", "sw");
    const fd = buildMediaQualityForm("video", request);

    expect(fd.has("video")).toBe(false);
    expect(fd.get("video_r2_key")).toBe("video/old.mp4");
    expect(fd.get("stabilize")).toBe("true");
    expect(fd.get("loudnorm")).toBe("true");
    expect(fd.get("denoise_strength")).toBe("0.9");
    expect(fd.get("color_strength")).toBe("0.65");
    expect(fd.get("language")).toBe("sw");
    expect(fd.get("export_quality")).toBe("high");
  });

  it("sends an explicit export quality override for video", () => {
    const settings = { ...defaultVideoSettings(), export_quality: "max" };
    const request = videoQualityRequest(settings, new File(["v"], "clip.mp4", { type: "video/mp4" }), null, "Clip", "en");
    const fd = buildMediaQualityForm("video", request);
    expect(fd.get("export_quality")).toBe("max");
  });

  it("omits steps when individual toggles are supplied", () => {
    const fd = buildMediaQualityForm("video", {
      file: new File(["v"], "clip.mp4", { type: "video/mp4" }),
      steps: ["denoise", "upscale"],
      denoise: true,
      denoise_strength: 0.25,
      upscale: false,
    });
    expect(fd.get("steps")).toBe("denoise,upscale");
    expect(fd.get("upscale")).toBe("false");
    expect(fd.get("denoise_strength")).toBe("0.25");
  });
});

describe("media quality transport", () => {
  it("calls the image endpoint and recognises both sync and job results", async () => {
    const job = { job_id: "job-1", status: "queued", status_url: "/api/v1/image-quality/jobs/job-1" };
    fetchMock.mockResolvedValueOnce(jsonResponse(job, 202));
    const result = await processMediaQuality("image", {
      file: new File(["png"], "a.png", { type: "image/png" }),
      mode: "fast",
    });

    expect(isMediaQualityJob(result)).toBe(true);
    expect(fetchMock.mock.calls[0][0]).toContain("/api/v1/image-quality/process");
    const body = fetchMock.mock.calls[0][1].body as FormData;
    expect(body.get("mode")).toBe("fast");

    const sync = { kind: "image", url: "https://example.test/a.png", r2_key: "thumbs/a.png" };
    expect(isMediaQualityJob(sync)).toBe(false);
  });

  it("surfaces backend error details", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ detail: "Image must be PNG, JPG or WebP" }, 400));
    await expect(
      processMediaQuality("image", { file: new File(["x"], "a.txt", { type: "text/plain" }) }),
    ).rejects.toThrow("Image must be PNG, JPG or WebP");
  });
});
