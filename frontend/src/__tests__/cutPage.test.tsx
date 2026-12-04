import { fireEvent, render, screen, within } from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/RequireAuth", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

/** Overridable by individual tests: ?key= / ?tab= handoff params. */
const searchParamsStore = vi.hoisted(() => ({ current: new URLSearchParams() }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/cut",
  useSearchParams: () => searchParamsStore.current,
}));

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    cutVideo: vi.fn(async () => ({
      video_url: "https://example.test/cut.mp4",
      video_r2_key: "cuts/cut.mp4",
      duration_seconds: 10,
      removed_start_sec: 2,
      removed_end_sec: 4,
    })),
    cutAudio: vi.fn(async () => ({
      audio_url: "https://example.test/cut.mp3",
      audio_r2_key: "cuts/cut.mp3",
      duration_seconds: 10,
      removed_start_sec: 2,
      removed_end_sec: 4,
    })),
  };
});

import CutPage from "@/app/cut/page";
import { cutVideo } from "@/lib/api";

/** Minimal DataTransfer stand-in for jsdom drag events. */
function makeDataTransfer(files: File[] = []) {
  const store = new Map<string, string>();
  return {
    files,
    effectAllowed: "move",
    dropEffect: "",
    setData: (type: string, value: string) => store.set(type, value),
    getData: (type: string) => store.get(type) ?? "",
    types: [],
  };
}

const videoFile = (name: string) => new File(["x"], name, { type: "video/mp4" });

describe("Cut page", () => {
  beforeEach(() => {
    window.localStorage.clear();
    searchParamsStore.current = new URLSearchParams();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("shows a drop zone and queues dropped video files in order", () => {
    render(<CutPage />);

    const zone = screen.getByText(/drag & drop video files here/i).closest("div")!;
    fireEvent.drop(zone, {
      dataTransfer: makeDataTransfer([videoFile("a.mp4"), videoFile("b.mp4")]),
    });

    const list = screen.getByRole("list");
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(within(items[0]).getByText("a.mp4")).toBeTruthy();
    expect(within(items[1]).getByText("b.mp4")).toBeTruthy();
    expect(screen.getByRole("button", { name: /cut 2 files/i })).toBeTruthy();
  });

  it("rejects files of the wrong type with a helpful message", () => {
    render(<CutPage />);

    const zone = screen.getByText(/drag & drop video files here/i).closest("div")!;
    fireEvent.drop(zone, {
      dataTransfer: makeDataTransfer([new File(["x"], "song.mp3", { type: "audio/mpeg" })]),
    });

    expect(screen.getByRole("alert").textContent).toMatch(/switch to the audio tab/i);
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("reorders queued files by dragging a card", () => {
    render(<CutPage />);

    const zone = screen.getByText(/drag & drop video files here/i).closest("div")!;
    fireEvent.drop(zone, {
      dataTransfer: makeDataTransfer([videoFile("a.mp4"), videoFile("b.mp4"), videoFile("c.mp4")]),
    });

    const items = () => within(screen.getByRole("list")).getAllByRole("listitem");
    const dragTransfer = makeDataTransfer();
    fireEvent.dragStart(items()[0], { dataTransfer: dragTransfer });
    fireEvent.dragOver(items()[2], { dataTransfer: dragTransfer });
    fireEvent.drop(items()[2], { dataTransfer: dragTransfer });

    const names = items().map((li) => li.textContent);
    expect(names[0]).toContain("b.mp4");
    expect(names[1]).toContain("c.mp4");
    expect(names[2]).toContain("a.mp4");
  });

  it("cuts every queued file in order", async () => {
    render(<CutPage />);

    const zone = screen.getByText(/drag & drop video files here/i).closest("div")!;
    fireEvent.drop(zone, {
      dataTransfer: makeDataTransfer([videoFile("first.mp4"), videoFile("second.mp4")]),
    });

    fireEvent.click(screen.getByRole("button", { name: /cut 2 files/i }));

    await screen.findByText(/done — 2 files cut/i);
    expect(cutVideo).toHaveBeenCalledTimes(2);
    const first = vi.mocked(cutVideo).mock.calls[0][0];
    const second = vi.mocked(cutVideo).mock.calls[1][0];
    expect(first.file?.name).toBe("first.mp4");
    expect(second.file?.name).toBe("second.mp4");

    const done = screen.getByText(/done — 2 files cut/i).closest("section")!;
    expect(within(done).getByText("first.mp4")).toBeTruthy();
    expect(within(done).getByText("second.mp4")).toBeTruthy();
  });

  it("prefills the saved-key input from a ?key= handoff", async () => {
    searchParamsStore.current = new URLSearchParams("tab=video&key=video%2F2026%2Fclip.mp4");
    render(<CutPage />);

    const input = await screen.findByLabelText(/saved video key/i);
    expect((input as HTMLInputElement).value).toBe("video/2026/clip.mp4");
    // Saved-key path: no queue, so the button is enabled and the conflict is off.
    expect(screen.getByRole("button", { name: /cut video/i })).toHaveProperty("disabled", false);
    expect(screen.queryByText(/use either queued files/i)).toBeNull();
  });

  it("prefills the audio tab from a ?tab=audio handoff", async () => {
    searchParamsStore.current = new URLSearchParams("tab=audio&key=audio%2F2026%2Fmix.mp3");
    render(<CutPage />);

    expect(screen.getByRole("tab", { name: /audio/i }).getAttribute("aria-selected")).toBe("true");
    const input = await screen.findByLabelText(/saved audio key/i);
    expect((input as HTMLInputElement).value).toBe("audio/2026/mix.mp3");
  });

  it("refuses to run when a saved key is combined with queued files", () => {
    render(<CutPage />);

    const zone = screen.getByText(/drag & drop video files here/i).closest("div")!;
    fireEvent.drop(zone, { dataTransfer: makeDataTransfer([videoFile("a.mp4")]) });

    fireEvent.change(screen.getByLabelText(/saved video key/i), {
      target: { value: "video/20261130/x.mp4" },
    });

    expect(screen.getByText(/use either queued files or a saved key/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: /cut/i })).toHaveProperty("disabled", true);
  });
});
