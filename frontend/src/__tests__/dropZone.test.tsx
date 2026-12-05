import { fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import DropZone from "@/components/DropZone";

/** Minimal DataTransfer stand-in for jsdom drag events. */
function makeDataTransfer(files: File[]) {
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

function drop(zone: Element, files: File[]) {
  fireEvent.drop(zone, { dataTransfer: makeDataTransfer(files) });
}

describe("DropZone", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("passes files matching accept to onFiles", () => {
    const onFiles = vi.fn();
    render(
      <DropZone
        accept="video/mp4,.mp4"
        label="Drop a video here"
        hint="MP4 only"
        onFiles={onFiles}
      />,
    );

    const zone = screen.getByText("Drop a video here").closest("div")!;
    drop(zone, [new File(["x"], "clip.mp4", { type: "video/mp4" })]);

    expect(onFiles).toHaveBeenCalledTimes(1);
    expect(onFiles.mock.calls[0][0][0].name).toBe("clip.mp4");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("rejects files failing accept with the custom message and still passes valid ones", () => {
    const onFiles = vi.fn();
    render(
      <DropZone
        accept="video/mp4,.mp4"
        label="Drop a video here"
        rejectMessage="Choose an MP4 video."
        onFiles={onFiles}
      />,
    );

    const zone = screen.getByText("Drop a video here").closest("div")!;
    drop(zone, [
      new File(["x"], "bad.txt", { type: "text/plain" }),
      new File(["x"], "good.mp4", { type: "video/mp4" }),
    ]);

    expect(screen.getByRole("alert").textContent).toBe("Choose an MP4 video.");
    expect(onFiles).toHaveBeenCalledTimes(1);
    expect(onFiles.mock.calls[0][0]).toHaveLength(1);
    expect(onFiles.mock.calls[0][0][0].name).toBe("good.mp4");
  });

  it("uses describeReject over rejectMessage when provided", () => {
    const onFiles = vi.fn();
    render(
      <DropZone
        accept="video/mp4"
        label="Drop here"
        rejectMessage="static"
        describeReject={(rejected) => `dynamic: ${rejected[0].name}`}
        onFiles={onFiles}
      />,
    );

    const zone = screen.getByText("Drop here").closest("div")!;
    drop(zone, [new File(["x"], "song.mp3", { type: "audio/mpeg" })]);

    expect(screen.getByRole("alert").textContent).toBe("dynamic: song.mp3");
    expect(onFiles).not.toHaveBeenCalled();
  });

  it("ignores drops while disabled", () => {
    const onFiles = vi.fn();
    render(
      <DropZone accept="video/mp4" label="Drop here" disabled onFiles={onFiles} />,
    );

    const zone = screen.getByText("Drop here").closest("div")!;
    drop(zone, [new File(["x"], "clip.mp4", { type: "video/mp4" })]);

    expect(onFiles).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("activates on click when onActivate is provided", () => {
    const onActivate = vi.fn();
    render(
      <DropZone accept="video/mp4" label="Drop here" onFiles={() => {}} onActivate={onActivate}>
        <button type="button">Browse files</button>
      </DropZone>,
    );

    fireEvent.click(screen.getByText("Drop here"));
    expect(onActivate).toHaveBeenCalledTimes(1);

    // clicking an inner button should not double-trigger activation
    fireEvent.click(screen.getByRole("button", { name: "Browse files" }));
    expect(onActivate).toHaveBeenCalledTimes(1);
  });

  it("activates on keyboard and ignores when disabled", () => {
    const onActivate = vi.fn();
    const { rerender } = render(
      <DropZone accept="video/mp4" label="Drop here" onFiles={() => {}} onActivate={onActivate} />,
    );

    const zone = screen.getByRole("button", { name: /drop here/i });
    fireEvent.keyDown(zone, { key: "Enter" });
    fireEvent.keyDown(zone, { key: " " });
    expect(onActivate).toHaveBeenCalledTimes(2);

    rerender(<DropZone accept="video/mp4" label="Drop here" onFiles={() => {}} onActivate={onActivate} disabled />);
    fireEvent.click(screen.getByText("Drop here"));
    fireEvent.keyDown(screen.getByText("Drop here").closest("[role=button]")!, { key: "Enter" });
    expect(onActivate).toHaveBeenCalledTimes(2);
  });
});
