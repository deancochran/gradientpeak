export type TrainingPlanSummarySession = {
  activityPlanId: string | null;
  dayOffset: number;
  demand: {
    targetCommonLoad: number | null;
    targetDurationMinutes: number | null;
  };
};

export type ActivityPlanSummaryMetrics = {
  commonLoad: number | null;
  durationSeconds: number | null;
};

export type TrainingPlanMetricSummary = {
  commonLoad: number | null;
  durationMinutes: number | null;
};

export type TrainingPlanMicrocycleSummary = TrainingPlanMetricSummary & {
  microcycle: number;
};

function availableMetric(value: number | null): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function sessionMetrics(
  session: TrainingPlanSummarySession,
  linkedActivityPlanMetricsById: ReadonlyMap<string, ActivityPlanSummaryMetrics>,
): TrainingPlanMetricSummary {
  const linkedMetrics = session.activityPlanId
    ? linkedActivityPlanMetricsById.get(session.activityPlanId)
    : undefined;
  const linkedDurationSeconds = availableMetric(linkedMetrics?.durationSeconds ?? null);
  const linkedLoad = availableMetric(linkedMetrics?.commonLoad ?? null);
  const authoredDurationMinutes = availableMetric(session.demand.targetDurationMinutes);
  const authoredLoad = availableMetric(session.demand.targetCommonLoad);

  return {
    durationMinutes:
      authoredDurationMinutes === null
        ? linkedDurationSeconds === null
          ? null
          : linkedDurationSeconds / 60
        : authoredDurationMinutes,
    commonLoad: authoredLoad === null ? linkedLoad : authoredLoad,
  };
}

function addSummary(
  total: TrainingPlanMetricSummary,
  session: TrainingPlanMetricSummary,
): TrainingPlanMetricSummary {
  return {
    durationMinutes:
      total.durationMinutes === null || session.durationMinutes === null
        ? null
        : total.durationMinutes + session.durationMinutes,
    commonLoad:
      total.commonLoad === null || session.commonLoad === null
        ? null
        : total.commonLoad + session.commonLoad,
  };
}

const emptySummary = (): TrainingPlanMetricSummary => ({
  commonLoad: 0,
  durationMinutes: 0,
});

/**
 * Summarizes scheduled occurrences, not unique linked resource cards. Authored session demand
 * remains the occurrence truth; available linked metrics only estimate an absent demand.
 */
export function summarizeTrainingPlanSessions(
  sessions: readonly TrainingPlanSummarySession[],
  linkedActivityPlanMetricsById: ReadonlyMap<string, ActivityPlanSummaryMetrics>,
): {
  microcycles: TrainingPlanMicrocycleSummary[];
  total: TrainingPlanMetricSummary;
} {
  const summariesByMicrocycle = new Map<number, TrainingPlanMetricSummary>();
  let total = emptySummary();

  for (const session of sessions) {
    const metrics = sessionMetrics(session, linkedActivityPlanMetricsById);
    total = addSummary(total, metrics);
    const microcycle = Math.floor(session.dayOffset / 7) + 1;
    summariesByMicrocycle.set(
      microcycle,
      addSummary(summariesByMicrocycle.get(microcycle) ?? emptySummary(), metrics),
    );
  }

  return {
    microcycles: [...summariesByMicrocycle.entries()]
      .sort(([left], [right]) => left - right)
      .map(([microcycle, summary]) => ({ microcycle, ...summary })),
    total,
  };
}
