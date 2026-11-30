import { fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/RequireAuth", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    processMediaQuality: vi.fn(async () => ({
      kind: "image",
      url: "https://example.test/out.png",
      r2_key: "thumbs/out.png",
    })),
  };
});

import ImproveQualityPage from "@/app/improve-quality/page";

describe("Improve Quality page", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("renders both media tabs and the shared controls", () => {
    render(<ImproveQualityPage />);

    expect(screen.getByRole("heading", { name: /improve quality/i })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /image/i }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByLabelText("Upload image")).toBeTruthy();
    expect(screen.getByRole("button", { name: /improve quality/i })).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: /video/i }));
    expect(screen.getByRole("tab", { name: /video/i }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByLabelText("Upload video")).toBeTruthy();
    expect(screen.getByText(/old & shaky/i)).toBeTruthy();
  });
});
