import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cutAudio, cutVideo } from "@/lib/api";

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

describe("cut transport", () => {
  it("uploads a video with the interval fields", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ video_r2_key: "video/cut.mp4", video_url: "https://example.test/cut.mp4" })
    );
    const file = new File(["video"], "clip.mp4", { type: "video/mp4" });

    const result = await cutVideo({
      file,
      remove_start_sec: 1.5,
      remove_end_sec: 4,
      topic: "My clip",
      language: "sw",
    });

    expect(result.video_r2_key).toBe("video/cut.mp4");
    expect(fetchMock.mock.calls[0][0]).toContain("/api/v1/video/cut");
    const body = fetchMock.mock.calls[0][1].body as FormData;
    expect((body.get("video") as File).name).toBe("clip.mp4");
    expect(body.get("remove_start_sec")).toBe("1.5");
    expect(body.get("remove_end_sec")).toBe("4");
    expect(body.get("snap_to_beat")).toBe("true");
    expect(body.get("language")).toBe("sw");
  });

  it("uses the saved-key audio endpoint when no file is given", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ audio_r2_key: "audio/cut.mp3", audio_url: "https://example.test/cut.mp3" })
    );

    await cutAudio({
      audio_r2_key: "audio/voice.mp3",
      remove_start_sec: 2,
      remove_end_sec: 6,
    });

    expect(fetchMock.mock.calls[0][0]).toContain("/api/v1/audio/cut");
    expect(fetchMock.mock.calls[0][0]).not.toContain("/upload");
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body.audio_r2_key).toBe("audio/voice.mp3");
    expect(body.remove_start_sec).toBe(2);
    expect(body.snap_to_beat).toBe(true);
  });

  it("uses the audio upload endpoint when a file is given", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ audio_r2_key: "audio/cut.mp3", audio_url: "https://example.test/cut.mp3" })
    );

    await cutAudio({
      file: new File(["audio"], "voice.mp3", { type: "audio/mpeg" }),
      remove_start_sec: 0,
      remove_end_sec: 3,
      snap_to_beat: false,
    });

    expect(fetchMock.mock.calls[0][0]).toContain("/api/v1/audio/cut/upload");
    const body = fetchMock.mock.calls[0][1].body as FormData;
    expect((body.get("audio") as File).name).toBe("voice.mp3");
    expect(body.get("remove_end_sec")).toBe("3");
    expect(body.get("snap_to_beat")).toBe("false");
  });

  it("surfaces backend error details", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ detail: "remove_end_sec must be greater than remove_start_sec" }, 400)
    );

    await expect(
      cutVideo({
        video_r2_key: "video/a.mp4",
        remove_start_sec: 5,
        remove_end_sec: 2,
      })
    ).rejects.toThrow("remove_end_sec must be greater than remove_start_sec");
  });
});
