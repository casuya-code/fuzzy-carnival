import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { processPhotos, submitVideoJob } from "@/lib/api";
import {
  clampImageDuration,
  DEFAULT_IMAGE_DURATION_SEC,
  MAX_IMAGE_DURATION_SEC,
  MIN_IMAGE_DURATION_SEC,
  moveItem,
  reorderItems,
  totalPhotoDuration,
  type PhotoItem,
} from "@/lib/photosToVideo";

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
});

function photo(name: string, durationSec: number): PhotoItem {
  return {
    id: name,
    file: new File(["x"], name, { type: "image/png" }),
    url: `blob:${name}`,
    durationSec,
  };
}

describe("photo order helpers", () => {
  it("moves one picture without mutating the original list", () => {
    const items = ["a", "b", "c", "d"];
    const moved = moveItem(items, 3, 1);
    expect(moved).toEqual(["a", "d", "b", "c"]);
    expect(items).toEqual(["a", "b", "c", "d"]);
  });

  it("applies explicit orders and ignores invalid permutations", () => {
    const items = ["a", "b", "c"];
    expect(reorderItems(items, [2, 0, 1])).toEqual(["c", "a", "b"]);
    expect(reorderItems(items, [0, 0, 1])).toBe(items);
    expect(reorderItems(items, [0, 1])).toBe(items);
  });

  it("clamps durations and totals the timeline", () => {
    expect(clampImageDuration(0)).toBe(MIN_IMAGE_DURATION_SEC);
    expect(clampImageDuration(60)).toBe(MAX_IMAGE_DURATION_SEC);
    expect(clampImageDuration(2.26)).toBe(2.3);
    expect(clampImageDuration(Number.NaN)).toBe(DEFAULT_IMAGE_DURATION_SEC);
    expect(totalPhotoDuration([photo("a", 1.5), photo("b", 2)])).toBe(3.5);
  });
});

describe("photo render transport", () => {
  it("sends images and durations in the exact displayed order", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        video_r2_key: "video/photo.mp4",
        video_url: "https://example.test/photo.mp4",
        duration_seconds: 4,
        images_processed: 2,
      })
    );
    const first = new File(["a"], "first.png", { type: "image/png" });
    const second = new File(["b"], "second.png", { type: "image/png" });

    await processPhotos({
      images: [second, first],
      durations: [2, 1.5],
      motion: "pan-left",
      aspect_ratio: "1:1",
      transition: "fade",
      transitions: ["fade"],
      loudnorm: false,
      hook_text: "STOP SCROLLING",
      hook_duration_sec: 4,
      hook_position: "bottom",
    });

    const call = fetchMock.mock.calls.find(([url]) => String(url).includes("/photos/process"));
    expect(call?.[0]).toContain("/api/v1/photos/process");
    const body = call?.[1].body as FormData;
    expect(body.getAll("images").map((file) => (file as File).name)).toEqual([
      "second.png",
      "first.png",
    ]);
    expect(JSON.parse(String(body.get("durations")))).toEqual([2, 1.5]);
    expect(body.get("motion")).toBe("pan-left");
    expect(body.get("aspect_ratio")).toBe("1:1");
    expect(JSON.parse(String(body.get("transitions")))).toEqual(["fade"]);
    expect(body.get("loudnorm")).toBe("false");
    expect(body.get("hook_text")).toBe("STOP SCROLLING");
    expect(body.get("hook_duration_sec")).toBe("4");
    expect(body.get("hook_position")).toBe("bottom");
    expect(body.get("audio")).toBeNull();
  });

  it("posts photo jobs to the background photos endpoint", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ job_id: "p1", status: "queued", status_url: "/api/v1/video/jobs/p1" })
    );
    const image = new File(["a"], "one.png", { type: "image/png" });

    const accepted = await submitVideoJob("photos", {
      images: [image],
      durations: [3],
      motion: "zoom-out",
      aspect_ratio: "9:16",
      hook_text: "FIRST LOOK",
      hook_duration_sec: 5,
      hook_position: "middle",
    });

    expect(accepted.job_id).toBe("p1");
    const call = fetchMock.mock.calls.find(([url]) => String(url).includes("/video/jobs/photos"));
    expect(call?.[1].method).toBe("POST");
    const body = call?.[1].body as FormData;
    expect(body.getAll("images")).toHaveLength(1);
    expect(JSON.parse(String(body.get("durations")))).toEqual([3]);
    expect(body.get("motion")).toBe("zoom-out");
    expect(body.get("hook_text")).toBe("FIRST LOOK");
    expect(body.get("hook_duration_sec")).toBe("5");
    expect(body.get("hook_position")).toBe("middle");
  });
});
