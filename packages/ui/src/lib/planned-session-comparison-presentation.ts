import type { PlannedSessionComparison } from "@repo/core/calendar";

export type PlannedSessionComparisonRow = {
  label: "Planned duration" | "Actual duration" | "Actual distance" | "Actual";
  value: string;
};

function formatDuration(value: number | null) {
  if (value === null) return "Unknown";
  if (value === 0) return "0 sec";
  if (value < 1) return "<1 sec";
  if (value < 60) return `${Math.round(value)} sec`;
  const minutes = Math.round(value / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function formatDistance(value: number | null) {
  if (value === null) return "Unknown";
  return value >= 1000 ? `${(value / 1000).toFixed(1)} km` : `${Math.round(value)} m`;
}

export function getPlannedSessionComparisonRows(
  comparison: PlannedSessionComparison | null | undefined,
): PlannedSessionComparisonRow[] {
  const rows: PlannedSessionComparisonRow[] = [
    {
      label: "Planned duration",
      value: formatDuration(comparison?.planned.durationSeconds ?? null),
    },
  ];
  const actual = comparison?.actual;
  if (actual?.state === "observed" || actual?.state === "unknown") {
    rows.push(
      { label: "Actual duration", value: formatDuration(actual.durationSeconds) },
      { label: "Actual distance", value: formatDistance(actual.distanceMeters) },
    );
  } else if (actual?.state === "not_performed") {
    rows.push({ label: "Actual", value: "Not performed" });
  }
  return rows;
}
