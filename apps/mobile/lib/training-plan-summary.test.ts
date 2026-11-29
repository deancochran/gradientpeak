import { describe, expect, it } from "vitest";
import { summarizeTrainingPlanSessions } from "./training-plan-summary";

const session = (
  dayOffset: number,
  activityPlanId: string | null,
  targetDurationMinutes: number | null,
  targetCommonLoad: number | null,
) => ({
  activityPlanId,
  dayOffset,
  demand: { targetDurationMinutes, targetCommonLoad },
});

describe("summarizeTrainingPlanSessions", () => {
  it("counts repeated linked session occurrences while retaining one linked resource metric", () => {
    expect(
      summarizeTrainingPlanSessions(
        [session(0, "ride", 30, 20), session(2, "ride", 30, 20)],
        new Map([["ride", { durationSeconds: 1_800, commonLoad: 20 }]]),
      ),
    ).toEqual({
      microcycles: [{ microcycle: 1, durationMinutes: 60, commonLoad: 40 }],
      total: { durationMinutes: 60, commonLoad: 40 },
    });
  });

  it("uses authored demand for unlinked sessions and keeps each unavailable metric unknown", () => {
    expect(
      summarizeTrainingPlanSessions(
        [session(0, null, 45, 42), session(7, "partial", null, 0), session(14, null, null, null)],
        new Map([["partial", { durationSeconds: null, commonLoad: null }]]),
      ),
    ).toEqual({
      microcycles: [
        { microcycle: 1, durationMinutes: 45, commonLoad: 42 },
        { microcycle: 2, durationMinutes: null, commonLoad: 0 },
        { microcycle: 3, durationMinutes: null, commonLoad: null },
      ],
      total: { durationMinutes: null, commonLoad: null },
    });
  });

  it("keeps authored occurrence demand when the linked resource metrics change", () => {
    const sessions = [session(0, "linked", 45, 42)];

    expect(
      summarizeTrainingPlanSessions(
        sessions,
        new Map([["linked", { durationSeconds: 1_800, commonLoad: 20 }]]),
      ),
    ).toEqual({
      microcycles: [{ microcycle: 1, durationMinutes: 45, commonLoad: 42 }],
      total: { durationMinutes: 45, commonLoad: 42 },
    });
    expect(
      summarizeTrainingPlanSessions(
        sessions,
        new Map([["linked", { durationSeconds: 3_600, commonLoad: 50 }]]),
      ),
    ).toEqual({
      microcycles: [{ microcycle: 1, durationMinutes: 45, commonLoad: 42 }],
      total: { durationMinutes: 45, commonLoad: 42 },
    });
  });

  it("uses available linked metrics only when authored demand is absent", () => {
    expect(
      summarizeTrainingPlanSessions(
        [session(0, "linked", null, null), session(7, "missing", null, null)],
        new Map([["linked", { durationSeconds: 1_800, commonLoad: 20 }]]),
      ),
    ).toEqual({
      microcycles: [
        { microcycle: 1, durationMinutes: 30, commonLoad: 20 },
        { microcycle: 2, durationMinutes: null, commonLoad: null },
      ],
      total: { durationMinutes: null, commonLoad: null },
    });
  });

  it("keeps explicit authored zero and counts a reused linked id in each week", () => {
    expect(
      summarizeTrainingPlanSessions(
        [session(0, "linked", 0, 0), session(7, "linked", 30, 20)],
        new Map([["linked", { durationSeconds: 1_800, commonLoad: 10 }]]),
      ),
    ).toEqual({
      microcycles: [
        { microcycle: 1, durationMinutes: 0, commonLoad: 0 },
        { microcycle: 2, durationMinutes: 30, commonLoad: 20 },
      ],
      total: { durationMinutes: 30, commonLoad: 20 },
    });
  });
});
