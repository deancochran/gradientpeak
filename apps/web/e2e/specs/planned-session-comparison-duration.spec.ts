import { writeFile } from "node:fs/promises";
import { completedSegmentSummarySchema } from "@repo/core/activity-segments";
import { calculateCyclingNormalizedPower } from "@repo/core/calculations";
import { activities, activitySegments, plannedSessions } from "@repo/db/schema";
import { and, eq } from "drizzle-orm";
import { expect, test } from "../fixtures";
import { createDirectPlannedSessionFixture } from "../planning/planned-session";
import type { LocalE2EDatabase } from "../support/database";
import { waitForAppHydration } from "../support/hydration";

test.beforeEach(() => expect(process.env.E2E_DISPOSABLE_DATABASE).toBe("1"));

async function captureSurface(input: {
  name: string;
  page: import("@playwright/test").Page;
  testInfo: import("@playwright/test").TestInfo;
}) {
  const path = input.testInfo.outputPath(`${input.name}-${input.testInfo.project.name}.png`);
  await input.page.screenshot({ fullPage: true, path, scale: "css" });
  await input.testInfo.attach(input.name, { contentType: "image/png", path });
}

type PlannedSessionDetailResponse = Array<{
  result?: {
    data?: {
      json?: {
        comparison?: {
          actual?: {
            distanceMeters?: unknown;
            durationSeconds?: unknown;
            state?: unknown;
          };
          planned?: { durationSeconds?: unknown };
        };
        id?: unknown;
      };
    };
  };
}>;

async function readPersistedFixture(input: {
  activityId: string;
  database: LocalE2EDatabase;
  profileId: string;
  sessionId: string;
}) {
  const [fixture] = await input.database.db
    .select({
      completedActivityId: plannedSessions.completed_activity_id,
      elapsedMs: activities.elapsed_ms,
      sessionStatus: plannedSessions.status,
    })
    .from(plannedSessions)
    .innerJoin(
      activities,
      and(
        eq(activities.id, plannedSessions.completed_activity_id),
        eq(activities.profile_id, plannedSessions.profile_id),
      ),
    )
    .where(
      and(
        eq(plannedSessions.id, input.sessionId),
        eq(plannedSessions.profile_id, input.profileId),
        eq(activities.id, input.activityId),
      ),
    );
  return fixture;
}

test("planned session comparison preserves sub-minute observed duration across reload and return", async ({
  athleteActor,
  athletePage,
  e2eDatabase,
  e2eIdentity,
}, testInfo) => {
  test.setTimeout(60_000);
  if (testInfo.project.name === "Desktop Chrome") {
    await athletePage.setViewportSize({ width: 1440, height: 1000 });
  }
  const date = "2026-11-14";
  const activityId = e2eIdentity.uuid("comparison-duration-activity");
  const segmentId = e2eIdentity.uuid("comparison-duration-segment");
  const sessionId = await createDirectPlannedSessionFixture({
    actor: athleteActor,
    operationId: e2eIdentity.suffix("comparison-duration-session", 32),
    planningDate: date,
  });
  await e2eDatabase.typedTransaction(async (transaction) => {
    const startedAt = new Date(`${date}T17:00:00.000Z`);
    const finishedAt = new Date(startedAt.getTime() + 12_095);
    await transaction.insert(activities).values({
      id: activityId,
      profile_id: athleteActor.profileId,
      name: e2eIdentity.name("Comparison duration observation"),
      started_at: startedAt,
      finished_at: finishedAt,
      elapsed_ms: 12_095,
      active_ms: 12_095,
      moving_ms: 12_095,
      timing_coverage: "complete",
      parser_version: "e2e-comparison-duration-v1",
      decoded_contract_version: "e2e-comparison-duration-v1",
      materializer_version: "e2e-comparison-duration-v1",
      segments_generated_at: finishedAt,
      distance_meters: 8200,
    });
    await transaction.insert(activitySegments).values({
      id: segmentId,
      activity_id: activityId,
      profile_id: athleteActor.profileId,
      ordinal: 0,
      role: "activity",
      activity_category: "run",
      start_offset_ms: 0,
      end_offset_ms: 12_095,
      summary: completedSegmentSummarySchema.parse({
        version: 1,
        timing: { timingCoverage: "complete", activeMs: 12_095, movingMs: 12_095 },
        normalizedPowerResult: calculateCyclingNormalizedPower({ samples: [] }),
      }),
      summary_version: 1,
      timing_coverage: "complete",
      active_ms: 12_095,
      moving_ms: 12_095,
      segment_revision: 1,
      parser_version: "e2e-comparison-duration-v1",
      materializer_version: "e2e-comparison-duration-v1",
    });
    await transaction
      .update(plannedSessions)
      .set({
        status: "completed",
        completed_activity_id: activityId,
        completion_state: "linked",
        completion_outcome: "full",
        linked_at: new Date(`${date}T17:00:12.095Z`),
        updated_at: new Date(`${date}T17:00:12.095Z`),
      })
      .where(
        and(
          eq(plannedSessions.id, sessionId),
          eq(plannedSessions.profile_id, athleteActor.profileId),
        ),
      );
  });

  const detailInput = encodeURIComponent(JSON.stringify({ 0: { json: { id: sessionId } } }));
  const requestStartedAt = new Date().toISOString();
  const detailResponse = await athleteActor.request.get(
    `/api/trpc/plannedSessions.getById?batch=1&input=${detailInput}`,
  );
  expect(detailResponse.status()).toBe(200);
  const responseText = await detailResponse.text();
  const parsedResponse = JSON.parse(responseText) as PlannedSessionDetailResponse;
  expect(parsedResponse[0]?.result?.data?.json).toMatchObject({
    id: sessionId,
    comparison: {
      planned: { durationSeconds: null },
      actual: {
        state: "observed",
        durationSeconds: 12.095,
        distanceMeters: 8200,
      },
    },
  });
  const rawResponsePath = testInfo.outputPath("planned-session-detail-response.json");
  await writeFile(rawResponsePath, responseText);
  await testInfo.attach("planned-session-detail-response", {
    contentType: "application/json",
    path: rawResponsePath,
  });
  const receiptPath = testInfo.outputPath("planned-session-detail-response.jsonl");
  await writeFile(
    receiptPath,
    `${JSON.stringify({
      eventId: sessionId,
      operation: "plannedSessions.getById",
      requestStartedAt,
      requestStartSequence: 1,
      requestUrl: detailResponse.url(),
    })}\n`,
  );
  await testInfo.attach("planned-session-detail-response.jsonl", {
    contentType: "application/x-ndjson",
    path: receiptPath,
  });
  const beforeRender = await readPersistedFixture({
    activityId,
    database: e2eDatabase,
    profileId: athleteActor.profileId,
    sessionId,
  });
  expect(beforeRender).toEqual({
    completedActivityId: activityId,
    elapsedMs: 12_095,
    sessionStatus: "completed",
  });
  await athletePage.goto(
    `/calendar/events/${sessionId}?resourceType=planned_session&month=${date.slice(0, 7)}&view=agenda`,
  );
  await waitForAppHydration(athletePage);

  await expect(athletePage.getByText("Planned duration", { exact: true })).toBeVisible();
  await expect(athletePage.getByText("Unknown", { exact: true })).toBeVisible();
  await expect(athletePage.getByText("Actual duration", { exact: true })).toBeVisible();
  await expect(athletePage.getByText("12 sec", { exact: true })).toBeVisible();
  await expect(athletePage.getByText("0 min", { exact: true })).toHaveCount(0);
  await captureSurface({ name: "comparison-duration-green", page: athletePage, testInfo });

  await athletePage.getByRole("link", { name: "View linked completed activity" }).click();
  await expect(athletePage).toHaveURL(`/activities/${activityId}`);
  await athletePage.goBack();
  await expect(athletePage).toHaveURL((url) => url.pathname === `/calendar/events/${sessionId}`);
  await athletePage.reload();
  await waitForAppHydration(athletePage);
  await expect(athletePage.getByText("12 sec", { exact: true })).toBeVisible();
  await athletePage.getByRole("link", { name: "Back to day" }).click();
  await expect(athletePage).toHaveURL(
    `/calendar/day/${date}?month=${date.slice(0, 7)}&view=agenda`,
  );
  await expect(
    readPersistedFixture({
      activityId,
      database: e2eDatabase,
      profileId: athleteActor.profileId,
      sessionId,
    }),
  ).resolves.toEqual(beforeRender);
  await e2eDatabase.typedTransaction(async (transaction) => {
    await transaction
      .delete(plannedSessions)
      .where(
        and(
          eq(plannedSessions.id, sessionId),
          eq(plannedSessions.profile_id, athleteActor.profileId),
        ),
      );
    await transaction
      .delete(activities)
      .where(and(eq(activities.id, activityId), eq(activities.profile_id, athleteActor.profileId)));
  });
});
