import { fireEvent, render, screen, within } from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/RequireAuth", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/animated-captions",
  useSearchParams: () => new URLSearchParams(),
}));

import AnimatedCaptionsPage from "@/app/animated-captions/page";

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

const clipFile = (name: string) => new File(["x"], name, { type: "video/mp4" });

/** The clips table is the one whose last column header is "Remove". */
function clipRows(): HTMLElement[] {
  const th = screen.getByText("Remove", { selector: "th" });
  const table = th.closest("table")!;
  return Array.from(table.querySelectorAll("tbody tr")) as HTMLElement[];
}

async function openFreshMode() {
  render(<AnimatedCaptionsPage />);
  fireEvent.click(await screen.findByRole("button", { name: /fresh \(1-pass\)/i }));
  await screen.findByText(/drop video clips here/i);
}

describe("Animated Captions clips queue", () => {
  beforeEach(() => {
    window.localStorage.clear();
    let seq = 0;
    const url = URL as unknown as Record<string, unknown>;
    url.createObjectURL = vi.fn(() => `blob:clip-${++seq}`);
    url.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("drops video clips into the queue", async () => {
    await openFreshMode();

    const zone = screen.getByText(/drop video clips here/i).closest("div")!;
    fireEvent.drop(zone, {
      dataTransfer: makeDataTransfer([clipFile("intro.mp4"), clipFile("outro.mp4")]),
    });

    const rows = clipRows();
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText("intro.mp4")).toBeTruthy();
    expect(within(rows[1]).getByText("outro.mp4")).toBeTruthy();
    expect(screen.getByText(/n = 2/)).toBeTruthy();
  });

  it("rejects non-video drops with a message", async () => {
    await openFreshMode();

    const zone = screen.getByText(/drop video clips here/i).closest("div")!;
    fireEvent.drop(zone, {
      dataTransfer: makeDataTransfer([new File(["x"], "notes.txt", { type: "text/plain" })]),
    });

    expect(screen.getByRole("alert").textContent).toMatch(/only video clips/i);
    expect(screen.queryByText(/n = 1/)).toBeNull();
  });

  it("reorders clip rows by dragging", async () => {
    await openFreshMode();

    const zone = screen.getByText(/drop video clips here/i).closest("div")!;
    fireEvent.drop(zone, {
      dataTransfer: makeDataTransfer([
        clipFile("a.mp4"),
        clipFile("b.mp4"),
        clipFile("c.mp4"),
      ]),
    });

    const rows = () => clipRows();
    const transfer = makeDataTransfer();
    fireEvent.dragStart(rows()[0], { dataTransfer: transfer });
    fireEvent.dragOver(rows()[2], { dataTransfer: transfer });
    fireEvent.drop(rows()[2], { dataTransfer: transfer });

    const names = rows().map((row) => row.textContent);
    expect(names[0]).toContain("b.mp4");
    expect(names[1]).toContain("c.mp4");
    expect(names[2]).toContain("a.mp4");
  });
});
