// @vitest-environment jsdom
import { renderWeb } from "@repo/ui/test/render-web";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActivityListCard, RouteListCard } from "./activity-route-primitives";

afterEach(cleanup);

describe("resource distance availability", () => {
  for (const distance of [null, undefined, 0, 10000]) {
    it(`keeps activity distance ${distance} distinct from unavailable`, () => {
      renderWeb(
        <ActivityListCard
          activity={{
            name: "Synthetic ride",
            type: "cycling",
            started_at: "2026-01-01T12:00:00Z",
            distance_meters: distance,
            duration_seconds: 1800,
            avg_power: 0,
            derived: { training_load: 0 },
          }}
          onOpen={vi.fn()}
        />,
      );
      const metric = screen.getByText("Distance").parentElement;
      expect(metric?.textContent).toBe(
        `Distance${distance == null ? "-" : distance === 0 ? "0.00 km" : "10.00 km"}`,
      );
    });

    it(`defensively renders route distance ${distance} without inventing zero`, () => {
      const onOpen = vi.fn();
      renderWeb(
        <RouteListCard
          route={{
            name: "Synthetic route",
            created_at: "2026-01-01T12:00:00Z",
            total_distance: distance,
            total_ascent: 0,
            total_descent: 0,
            is_public: false,
          }}
          onOpen={onOpen}
        />,
      );
      expect(screen.getByText("Distance").parentElement?.textContent).toBe(
        `Distance${distance == null ? "-" : distance === 0 ? "0.00 km" : "10.00 km"}`,
      );
      fireEvent.click(screen.getByRole("heading", { name: "Synthetic route" }));
      expect(onOpen).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Open" }));
      expect(onOpen).toHaveBeenCalledOnce();
    });
  }
});
