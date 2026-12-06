import type React from "react";
import { Pressable, Text, View } from "react-native";

import { createHost } from "../../../test/mock-components";
import { fireEvent, renderNative, screen } from "../../../test/render-native";
import { TrainingPathSection } from "./TrainingPathSection";
import type { TrainingPathViewModel } from "./trainingPathTypes";

jest.mock("react-native", () => ({
  __esModule: true,
  ...jest.requireActual("@repo/ui/test/react-native"),
  Pressable: createHost("Pressable"),
  Text: createHost("Text"),
  View: createHost("View"),
}));

jest.mock("./TrainingPathLoadChartSection", () => ({
  __esModule: true,
  TrainingPathLoadChartSection: ({
    onDisplayedWeekChange,
    onScrollInteractionSettled,
    onScrollInteractionStart,
    onSelectedWeekChange,
    renderBelowChart,
  }: any) => (
    <>
      <Pressable testID="training-path-chart-scroll-start" onPress={onScrollInteractionStart} />
      <Pressable testID="training-path-chart-scroll-settled" onPress={onScrollInteractionSettled} />
      <Pressable
        testID="training-path-chart-display-week"
        onPress={() => onDisplayedWeekChange("2026-04-13")}
      />
      <Pressable
        testID="training-path-chart-select-week"
        onPress={() => onSelectedWeekChange("2026-04-13")}
      />
      {renderBelowChart({
        selectedDate: "2026-04-14",
        selectedDayPoint: { date: "2026-04-14", completedLoadTss: 42 },
      })}
    </>
  ),
}));

jest.mock("./TrainingPathWeekSummaryCard", () => ({
  __esModule: true,
  TrainingPathSelectedDaySummaryCard: ({
    completedActivities,
    date,
    events,
    goals,
    groupEvents,
    loading,
    point,
  }: any) => (
    <View testID="training-path-selected-day-summary">
      <Text testID="training-path-selected-day-date">{date ?? "no-date"}</Text>
      <Text testID="training-path-selected-day-loading">{loading ? "loading" : "ready"}</Text>
      <Text testID="training-path-selected-day-point">{point?.date ?? "no-point"}</Text>
      <Text testID="training-path-selected-day-goals">
        {goals.map((goal: any) => goal.id).join(",")}
      </Text>
      <Text testID="training-path-selected-day-events">
        {events.map((event: any) => event.id).join(",")}
      </Text>
      <Text testID="training-path-selected-day-group-events">
        {groupEvents.map((event: any) => event.id).join(",")}
      </Text>
      <Text testID="training-path-selected-day-activities">
        {completedActivities.map((activity: any) => activity.id).join(",")}
      </Text>
    </View>
  ),
}));

const model: TrainingPathViewModel = {
  domains: { fitness: [30, 60], load: [0, 180] },
  emptyState: null,
  goalMarkers: [],
  selectedWeekSummary: {
    body: "Review the selected range.",
    completedLoad: 40,
    dateLabel: "Apr 13 - Apr 19",
    fatigue: 50,
    fitness: 42,
    fitnessGapToIdeal: -3,
    form: -8,
    freshnessLabel: "Fresh",
    headline: "Build week",
    loadDelta: 20,
    plannedLoad: 80,
    targetFitness: 45,
    targetLoad: 100,
    tentativePlannedLoad: 0,
    weekEnd: "2026-04-19",
    weekStart: "2026-04-13",
  },
  todayKey: "2026-04-10",
  weeks: [],
};

function renderSection(overrides: Partial<React.ComponentProps<typeof TrainingPathSection>> = {}) {
  return renderNative(
    <TrainingPathSection
      model={model}
      selectedWeekGoals={[]}
      selectedWeekEvents={[]}
      selectedWeekGroupEvents={[]}
      selectedWeekCompletedActivities={[]}
      onOpenActivity={jest.fn()}
      onOpenGoal={jest.fn()}
      onOpenGroupEvent={jest.fn()}
      onOpenScheduledEvent={jest.fn()}
      onOpenSettings={jest.fn()}
      onSelectedWeekChange={jest.fn()}
      {...overrides}
    />,
  );
}

describe("TrainingPathSection", () => {
  it("filters selected-week resources to the selected day before rendering the day summary", () => {
    renderSection({
      selectedWeekGoals: [
        { id: "goal-selected", label: "Selected", targetDate: "2026-04-14" },
        { id: "goal-other", label: "Other", targetDate: "2026-04-15" },
      ],
      selectedWeekEvents: [
        { date: "2026-04-14", id: "event-selected", title: "Selected event" },
        { date: "2026-04-15", id: "event-other", title: "Other event" },
      ],
      selectedWeekGroupEvents: [
        { date: "2026-04-14", id: "group-selected", title: "Selected group event" },
      ],
      selectedWeekCompletedActivities: [
        { date: "2026-04-14", id: "activity-selected", title: "Selected activity" },
        { date: "2026-04-15", id: "activity-other", title: "Other activity" },
      ],
    });

    expect(screen.getByTestId("training-path-selected-day-date").props.children).toBe("2026-04-14");
    expect(screen.getByTestId("training-path-selected-day-point").props.children).toBe(
      "2026-04-14",
    );
    expect(screen.getByTestId("training-path-selected-day-goals").props.children).toBe(
      "goal-selected",
    );
    expect(screen.getByTestId("training-path-selected-day-events").props.children).toBe(
      "event-selected",
    );
    expect(screen.getByTestId("training-path-selected-day-group-events").props.children).toBe(
      "group-selected",
    );
    expect(screen.getByTestId("training-path-selected-day-activities").props.children).toBe(
      "activity-selected",
    );
  });

  it("shows the selected-day summary loading state while the chart is scrolling", () => {
    renderSection();

    expect(screen.getByTestId("training-path-selected-day-loading").props.children).toBe("ready");
    fireEvent.press(screen.getByTestId("training-path-chart-scroll-start"));
    expect(screen.getByTestId("training-path-selected-day-loading").props.children).toBe("loading");

    fireEvent.press(screen.getByTestId("training-path-chart-scroll-settled"));
    expect(screen.getByTestId("training-path-selected-day-loading").props.children).toBe("ready");
  });

  it("requests a week change and begins selected-day loading immediately", () => {
    const onSelectedWeekChange = jest.fn();
    const onWeekScrollStart = jest.fn();
    renderSection({ onSelectedWeekChange, onWeekScrollStart });

    fireEvent.press(screen.getByTestId("training-path-chart-select-week"));

    expect(onWeekScrollStart).toHaveBeenCalledTimes(1);
    expect(onSelectedWeekChange).toHaveBeenCalledWith("2026-04-13");
    expect(screen.getByTestId("training-path-selected-day-loading").props.children).toBe("loading");
  });

  it("keeps chart display updates separate from committed week selection", () => {
    const onSelectedWeekChange = jest.fn();
    renderSection({ onSelectedWeekChange });

    fireEvent.press(screen.getByTestId("training-path-chart-display-week"));

    expect(onSelectedWeekChange).not.toHaveBeenCalled();
    expect(screen.getByTestId("training-path-selected-day-loading").props.children).toBe("ready");
  });
});
