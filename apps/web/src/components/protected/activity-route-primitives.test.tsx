// @vitest-environment jsdom
import { fireEvent, renderWeb, screen } from "@repo/ui/test/render-web";
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ActivityEffortListCard,
  ActivityListCard,
  RouteListCard,
} from "./activity-route-primitives";

afterEach(() => {
  try {
    const cards = document.querySelectorAll('[data-slot="card"]');
    expect(cards).toHaveLength(1);
    const card = cards[0];
    expect(card?.classList.contains("transition-colors")).toBe(true);
    expect(card?.classList.contains("hover:border-primary/30")).toBe(true);
    expect(card?.children).toHaveLength(1);
    const content = card?.firstElementChild;
    expect(content?.getAttribute("data-slot")).toBe("card-content");
    expect(content?.classList.contains("space-y-4")).toBe(true);
    expect(content?.classList.contains("p-4")).toBe(true);
    expect(card?.hasAttribute("tabindex")).toBe(false);
    const buttons = screen.getAllByRole("button", { name: "Open" });
    expect(buttons).toHaveLength(1);
    expect(document.querySelectorAll("button")).toHaveLength(1);
    const open = buttons[0];
    expect(open?.getAttribute("type")).toBe("button");
    open?.focus();
    expect(document.activeElement).toBe(open);
  } finally {
    cleanup();
  }
});

describe("resource list card presentation", () => {
  it("keeps route visibility, unknown metrics and explicit navigation", () => {
    const onOpen = vi.fn();
    const { container } = renderWeb(
      <RouteListCard
        onOpen={onOpen}
        route={{
          name: "Ridge loop",
          created_at: "2026-01-01T12:00:00Z",
          description: "A saved route",
          is_public: false,
          total_distance: null,
          total_ascent: null,
          total_descent: null,
        }}
      />,
    );
    expect(screen.getByText("Private")).toBeTruthy();
    expect(screen.getByText("A saved route")).toBeTruthy();
    // Preserve the current distance fallback; elevation remains explicitly unknown.
    expect(screen.getByText("0.00 km")).toBeTruthy();
    expect(screen.getAllByText("-")).toHaveLength(2);
    fireEvent.click(screen.getByRole("heading", { name: "Ridge loop" }));
    expect(onOpen).not.toHaveBeenCalled();
    const open = screen.getByRole("button", { name: "Open" });
    open.focus();
    expect(document.activeElement).toBe(open);
    expect(open.getAttribute("type")).toBe("button");
    fireEvent.click(open);
    expect(onOpen).toHaveBeenCalledOnce();
    expect(container.querySelectorAll("button")).toHaveLength(1);
  });

  it("retains public visibility and all four route metrics", () => {
    renderWeb(
      <RouteListCard
        onOpen={vi.fn()}
        route={{
          name: "Public loop",
          created_at: "2026-01-01T12:00:00Z",
          is_public: true,
          total_distance: 10000,
          total_ascent: 100,
          total_descent: 90,
        }}
      />,
    );
    for (const text of ["Public", "Distance", "Ascent", "Descent", "Visibility"]) {
      expect(screen.getByText(text)).toBeTruthy();
    }
  });

  it("keeps activity notes and unknown power/load distinct from zero", () => {
    const onOpen = vi.fn();
    renderWeb(
      <ActivityListCard
        activity={{
          name: "Morning ride",
          type: "cycling",
          started_at: "2026-01-01T12:00:00Z",
          notes: "Easy effort",
          distance_meters: 10000,
          duration_seconds: 1800,
          derived: null,
          avg_power: null,
        }}
        onOpen={onOpen}
      />,
    );
    expect(screen.getByText("Easy effort")).toBeTruthy();
    expect(screen.getAllByText("-")).toHaveLength(2);
    fireEvent.click(screen.getByRole("heading", { name: "Morning ride" }));
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it("preserves measured zero power and load rather than showing unknown", () => {
    renderWeb(
      <ActivityListCard
        activity={{
          name: "Zero readings",
          type: "cycling",
          started_at: "2026-01-01T12:00:00Z",
          distance_meters: 0,
          duration_seconds: 0,
          derived: { tss: 0 },
          avg_power: 0,
        }}
        onOpen={vi.fn()}
      />,
    );
    expect(screen.getByText("0")).toBeTruthy();
    expect(screen.getByText("0 W")).toBeTruthy();
    expect(screen.queryByText("-")).toBeNull();
  });

  it("keeps effort metrics and its independent Open action", () => {
    const onOpen = vi.fn();
    renderWeb(
      <ActivityEffortListCard
        effort={{
          activity_category: "cycling",
          effort_type: "power",
          recorded_at: "2026-01-01T12:00:00Z",
          value: 250,
          unit: "W",
          duration_seconds: 300,
          start_offset: null,
        }}
        onOpen={onOpen}
      />,
    );
    expect(screen.getByText("250 W")).toBeTruthy();
    expect(screen.getByText("-")).toBeTruthy();
    expect(screen.getByText("Start offset")).toBeTruthy();
    fireEvent.click(screen.getByRole("heading", { name: "cycling power" }));
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(onOpen).toHaveBeenCalledOnce();
  });
});
