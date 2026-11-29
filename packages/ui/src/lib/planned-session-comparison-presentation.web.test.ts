import type { PlannedSessionComparison } from "@repo/core/calendar";
import { describe, expect, it } from "vitest";
import { getPlannedSessionComparisonRows } from "./planned-session-comparison-presentation";

function observed(input: {
  durationSeconds: number | null;
  distanceMeters: number | null;
}): PlannedSessionComparison {
  const knownMetricCount =
    Number(input.durationSeconds !== null) + Number(input.distanceMeters !== null);
  if (knownMetricCount === 0) throw new Error("Observed comparisons require a known metric.");
  return {
    planned: { durationSeconds: null, distanceMeters: null },
    actual: {
      state: "observed",
      ...input,
      knownMetricCount,
      missingMetricCount: 2 - knownMetricCount,
    },
  };
}

function unknown(): PlannedSessionComparison {
  return {
    planned: { durationSeconds: null, distanceMeters: null },
    actual: {
      state: "unknown",
      durationSeconds: null,
      distanceMeters: null,
      knownMetricCount: 0,
      missingMetricCount: 2,
    },
  };
}

describe("planned session comparison presentation", () => {
  it("keeps missing planned and observed values explicitly unknown", () => {
    expect(getPlannedSessionComparisonRows(null)).toEqual([
      { label: "Planned duration", value: "Unknown" },
    ]);
    expect(getPlannedSessionComparisonRows(unknown())).toEqual([
      { label: "Planned duration", value: "Unknown" },
      { label: "Actual duration", value: "Unknown" },
      { label: "Actual distance", value: "Unknown" },
    ]);
  });

  it.each([
    [0, "0 sec"],
    [0.01, "<1 sec"],
    [12.095, "12 sec"],
    [59.5, "60 sec"],
    [60, "1 min"],
    [3_599, "1h 0m"],
    [3_600, "1h 0m"],
  ])("formats observed duration %p seconds as %s", (durationSeconds, expected) => {
    expect(
      getPlannedSessionComparisonRows(observed({ durationSeconds, distanceMeters: null })),
    ).toEqual([
      { label: "Planned duration", value: "Unknown" },
      { label: "Actual duration", value: expected },
      { label: "Actual distance", value: "Unknown" },
    ]);
  });

  it("preserves exact existing distance display rules", () => {
    expect(
      getPlannedSessionComparisonRows(observed({ durationSeconds: 12.095, distanceMeters: 999.5 })),
    ).toEqual([
      { label: "Planned duration", value: "Unknown" },
      { label: "Actual duration", value: "12 sec" },
      { label: "Actual distance", value: "1000 m" },
    ]);
    expect(
      getPlannedSessionComparisonRows(observed({ durationSeconds: 12.095, distanceMeters: 1_000 })),
    ).toContainEqual({ label: "Actual distance", value: "1.0 km" });
  });

  it.each([
    ["scheduled", "Actual", "Not performed"],
    ["skipped", "Actual", "Not performed"],
    ["cancelled", "Actual", "Not performed"],
    ["activity_deleted", "Actual", "Not performed"],
  ] as const)("keeps %s sessions explicitly not performed", (reason, label, value) => {
    expect(
      getPlannedSessionComparisonRows({
        planned: { durationSeconds: 0, distanceMeters: null },
        actual: { state: "not_performed", reason },
      }),
    ).toEqual([
      { label: "Planned duration", value: "0 sec" },
      { label, value },
    ]);
  });
});
