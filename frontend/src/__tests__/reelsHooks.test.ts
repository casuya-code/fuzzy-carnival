import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { burnCaptions, processVideo } from "@/lib/api";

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
  fetchMock = vi.fn(async () => jsonResponse({ video_url: "https://example.test/out.mp4" }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("reels hook transport", () => {
  it("sends hook fields when burning captions onto an existing video", async () => {
    await burnCaptions({
      video_r2_key: "video/master.mp4",
      script_text: "hello",
      intro_delay_sec: 0,
      aspect_ratio: "9:16",
      words_per_chunk: 3,
      hook_text: "WATCH THIS",
      hook_duration_sec: 4,
      hook_position: "middle",
    });

    const call = fetchMock.mock.calls.find(([url]) => String(url).includes("/captions/burn"));
    const body = call?.[1].body as FormData;
    expect(body.get("hook_text")).toBe("WATCH THIS");
    expect(body.get("hook_duration_sec")).toBe("4");
    expect(body.get("hook_position")).toBe("middle");
  });

  it("sends hook fields when processing fresh video", async () => {
    await processVideo({
      clips: [new File(["x"], "clip.mp4", { type: "video/mp4" })],
      aspect_ratio: "9:16",
      trim_end_sec: 0.5,
      hook_text: "STOP SCROLLING",
      hook_duration_sec: 3,
      hook_position: "top",
    });

    const call = fetchMock.mock.calls.find(([url]) => String(url).includes("/video/process"));
    const body = call?.[1].body as FormData;
    expect(body.get("hook_text")).toBe("STOP SCROLLING");
    expect(body.get("hook_duration_sec")).toBe("3");
    expect(body.get("hook_position")).toBe("top");
  });
});
