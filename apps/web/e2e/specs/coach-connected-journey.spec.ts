import type { Page, TestInfo } from "@playwright/test";
import {
  activities,
  activitySegments,
  athleteConsentPolicyVersions,
  athleteDataSharingConsents,
  coachingAssignments,
  coachingCompletionReviews,
  coachingEngagements,
  conversationParticipants,
  conversations,
  dailyTrainingLoad,
  messages,
  organizationMembershipRoleGrants,
  organizationMemberships,
  plannedSessions,
  profileAthleteState,
  profileGoals,
  profiles,
} from "@repo/db/schema";
import { asc, eq, inArray } from "drizzle-orm";
import { expect, test } from "../fixtures";
import { expectNoHorizontalOverflow } from "../pages";
import { seedOwnedActivityPlan } from "../seeds/activity-plans";
import type { E2EActorFactory } from "../support/actors";
import { waitForAppHydration } from "../support/hydration";

test.beforeEach(() => expect(process.env.E2E_DISPOSABLE_DATABASE).toBe("1"));

async function capture(page: Page, testInfo: TestInfo, name: string) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await expectNoHorizontalOverflow(page);
  const path = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ fullPage: true, path, scale: "css" });
  await testInfo.attach(name, { contentType: "image/png", path });
}

async function captureAtProjectViewport(page: Page, testInfo: TestInfo, name: string) {
  await capture(page, testInfo, `${name}-${testInfo.project.name.replaceAll(/[^a-z0-9]+/gi, "-")}`);
}

async function createRosterAthletes(actorFactory: E2EActorFactory) {
  return Promise.all(
    Array.from({ length: 22 }, (_, index) => {
      const ordinal = String(index + 1).padStart(2, "0");
      return actorFactory.create("athlete", {
        fullName: `Connected roster athlete ${ordinal}`,
        label: `connected roster athlete ${ordinal}`,
      });
    }),
  );
}

test("coach retains a paged roster context through an authorized athlete review and message", async ({
  athleteActor,
  athletePage,
  actorFactory,
  coachActor,
  e2eDatabase,
  e2eIdentity,
}, testInfo) => {
  test.setTimeout(120_000);
  await athletePage.goto("/organizations/new");
  await athletePage.getByLabel("Organization name", { exact: true }).fill("Connected journey");
  await athletePage
    .getByLabel("Organization URL name", { exact: true })
    .fill(`connected-journey-${e2eIdentity.uuid("organization")}`);
  await athletePage.getByRole("button", { name: "Create organization", exact: true }).click();
  await expect(athletePage).toHaveURL(/\/organizations\/[0-9a-f-]{36}\/dashboard$/i);
  const organizationId = new URL(athletePage.url()).pathname.split("/")[2];
  if (!organizationId) throw new Error("Missing organization identity");

  const assigned = [athleteActor, ...(await createRosterAthletes(actorFactory))];
  const unassigned = await actorFactory.create("athlete", {
    fullName: "Connected private sentinel",
    label: "connected private sentinel",
  });
  const ordered = await e2eDatabase.db
    .select({ profileId: profiles.id })
    .from(profiles)
    .where(
      inArray(
        profiles.id,
        assigned.map((athlete) => athlete.profileId),
      ),
    )
    .orderBy(asc(profiles.id));
  const selectedId = ordered[20]?.profileId;
  const staleId = ordered[21]?.profileId;
  const unsharedId = ordered[22]?.profileId;
  if (!selectedId || !staleId || !unsharedId) throw new Error("Expected second-page athletes");
  const selected = assigned.find((athlete) => athlete.profileId === selectedId);
  if (!selected) throw new Error("Missing selected athlete");
  if (!selected.username) throw new Error("Missing selected athlete username");
  const selectedName = "Connected selected athlete";
  const staleName = "Connected stale athlete";
  const unsharedName = "Connected unshared athlete";
  const engagementByAthlete = new Map(
    assigned.map((athlete, index) => [athlete.profileId, e2eIdentity.uuid(`engagement-${index}`)]),
  );
  const coachMembershipId = e2eIdentity.uuid("coach-membership");
  const plan = await seedOwnedActivityPlan(
    e2eDatabase,
    selected.profileId,
    e2eIdentity.suffix("connected-journey", 64),
  );
  const completedActivityId = e2eIdentity.uuid("completed-activity");
  const completedSessionId = e2eIdentity.uuid("completed-session");
  const completionOperationId = e2eIdentity.uuid("completion-operation").replaceAll("-", "");
  const goalTitle = e2eIdentity.name("Connected journey goal");
  const completionDate = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "UTC" });

  await e2eDatabase.typedTransaction(async (transaction) => {
    await Promise.all(
      assigned.map((athlete, index) =>
        transaction
          .update(profiles)
          .set({
            full_name:
              athlete.profileId === selectedId
                ? selectedName
                : athlete.profileId === staleId
                  ? staleName
                  : athlete.profileId === unsharedId
                    ? unsharedName
                    : `Connected roster athlete ${String(index).padStart(2, "0")}`,
            planning_timezone: "UTC",
          })
          .where(eq(profiles.id, athlete.profileId)),
      ),
    );
    await transaction.insert(organizationMemberships).values({
      id: coachMembershipId,
      organization_id: organizationId,
      profile_id: coachActor.profileId,
    });
    await transaction.insert(organizationMembershipRoleGrants).values({
      organization_id: organizationId,
      membership_id: coachMembershipId,
      role_key: "coach",
    });
    await transaction.insert(coachingEngagements).values(
      assigned.map((athlete) => ({
        id: engagementByAthlete.get(athlete.profileId) ?? "",
        organization_id: organizationId,
        athlete_profile_id: athlete.profileId,
      })),
    );
    await transaction.insert(coachingAssignments).values(
      assigned.map((athlete) => ({
        organization_id: organizationId,
        engagement_id: engagementByAthlete.get(athlete.profileId) ?? "",
        coach_membership_id: coachMembershipId,
        assignment_kind: "primary" as const,
      })),
    );
    for (const scope of ["metrics", "activities", "calendar", "goals"] as const) {
      const policyId = e2eIdentity.uuid(`policy-${scope}`);
      await transaction.insert(athleteConsentPolicyVersions).values({
        id: policyId,
        scope_key: scope,
        effective_from: new Date(Date.now() - 1_000),
        jurisdiction: "e2e",
        terms_text: "Disposable connected journey consent",
        content_digest: `sha256:${policyId}`,
      });
      await transaction.insert(athleteDataSharingConsents).values([
        {
          organization_id: organizationId,
          engagement_id: engagementByAthlete.get(selectedId) ?? "",
          athlete_profile_id: selectedId,
          scope_key: scope,
          policy_version_id: policyId,
          granted_by_profile_id: selectedId,
        },
        ...(scope === "metrics" || scope === "activities"
          ? [
              {
                organization_id: organizationId,
                engagement_id: engagementByAthlete.get(staleId) ?? "",
                athlete_profile_id: staleId,
                scope_key: scope,
                policy_version_id: policyId,
                granted_by_profile_id: staleId,
              },
            ]
          : []),
      ]);
    }
    await transaction.insert(profileAthleteState).values([
      {
        profile_id: selectedId,
        source_revision: 1,
        published_revision: 1,
        fitness: 61,
        fatigue: 24,
        evidence_confidence: 0.8,
        computed_at: new Date(),
      },
      {
        profile_id: staleId,
        source_revision: 2,
        published_revision: 1,
        fitness: 79,
        fatigue: 48,
        evidence_confidence: 0.8,
        computed_at: new Date(),
      },
    ]);
    await transaction.insert(dailyTrainingLoad).values([
      {
        profile_id: selectedId,
        planning_date: today,
        common_load: 17,
        fitness: 61,
        fatigue: 24,
        form: 37,
        coverage_status: "complete",
        contributing_activity_count: 1,
        omitted_activity_count: 0,
        source_revision: 1,
        calculation_version: "e2e-connected-journey-v1",
      },
      {
        profile_id: staleId,
        planning_date: today,
        common_load: 29,
        fitness: 79,
        fatigue: 48,
        form: 31,
        coverage_status: "partial",
        contributing_activity_count: 1,
        omitted_activity_count: 1,
        source_revision: 1,
        calculation_version: "e2e-connected-journey-v1",
      },
    ]);
    await transaction.insert(profileGoals).values({
      id: e2eIdentity.uuid("goal"),
      profile_id: selectedId,
      title: goalTitle,
      priority: 1,
      activity_category: "run",
      target_date: "2027-03-01",
      target_payload: {
        type: "event_performance",
        activity_category: "run",
        distance_m: 5_000,
        target_time_s: 1_500,
      },
      created_at: new Date(),
      updated_at: new Date(),
    });
    await transaction.insert(activities).values({
      id: completedActivityId,
      profile_id: selectedId,
      name: "Connected private completed activity",
      started_at: new Date(`${completionDate}T08:00:00.000Z`),
      finished_at: new Date(`${completionDate}T09:00:00.000Z`),
      elapsed_ms: 3_600_000,
      distance_meters: 10_000,
      parser_version: "e2e-connected-journey-v1",
      decoded_contract_version: "e2e-connected-journey-v1",
      materializer_version: "e2e-connected-journey-v1",
    });
    await transaction.insert(activitySegments).values({
      id: e2eIdentity.uuid("completed-segment"),
      activity_id: completedActivityId,
      profile_id: selectedId,
      ordinal: 0,
      role: "activity",
      activity_category: "run",
      start_offset_ms: 0,
      end_offset_ms: 3_600_000,
      summary: { version: 1, timing: { timingCoverage: "unavailable" } },
      summary_version: 1,
      timing_coverage: "unavailable",
      parser_version: "e2e-connected-journey-v1",
      materializer_version: "e2e-connected-journey-v1",
    });
    await transaction.insert(plannedSessions).values({
      id: completedSessionId,
      profile_id: selectedId,
      contract_version: "planned-session-v1",
      session_revision: 1,
      planning_date: completionDate,
      original_target_date: completionDate,
      source_kind: "direct",
      direct_operation_id: completionOperationId,
      idempotency_key: `direct:${completionOperationId}`,
      activity_plan_id: plan.activityPlanId,
      status: "completed",
      completed_activity_id: completedActivityId,
      completion_state: "linked",
      completion_outcome: "full",
      linked_at: new Date(`${completionDate}T10:00:00.000Z`),
    });
  });

  const page = await coachActor.createPage(`/organizations/${organizationId}/athletes`);
  await page.setViewportSize(
    testInfo.project.name === "Mobile Chrome 390x844"
      ? { width: 390, height: 844 }
      : { width: 1440, height: 1000 },
  );
  const roster = page.getByRole("list", { name: "Assigned athletes" });
  await page.getByRole("searchbox", { name: "Search assigned athletes" }).fill("Connected");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(roster.getByRole("link")).toHaveCount(20);
  const cursor = ordered[19]?.profileId;
  if (!cursor) throw new Error("Missing page-one cursor");
  await page.getByRole("link", { name: "Next page of athletes", exact: true }).click();
  const rosterPath = `/organizations/${organizationId}/athletes`;
  await expect.poll(() => new URL(page.url()).pathname).toBe(rosterPath);
  await expect.poll(() => new URL(page.url()).searchParams.get("q")).toBe("Connected");
  await expect.poll(() => new URL(page.url()).searchParams.get("cursor")).toBe(cursor);
  await expect.poll(() => [...new URL(page.url()).searchParams.keys()].length).toBe(2);
  await expect(roster).toContainText(selectedName);
  await expect(roster).toContainText(staleName);
  await expect(roster).toContainText(unsharedName);
  const selectedCard = roster.getByRole("link").filter({ hasText: selectedName });
  const staleCard = roster.getByRole("link").filter({ hasText: staleName });
  const unsharedCard = roster.getByRole("link").filter({ hasText: unsharedName });
  await expect(selectedCard).toContainText("Fresh");
  await expect(selectedCard).toContainText("1 recorded days · fresh");
  await expect(selectedCard).toContainText(goalTitle);
  await expect(staleCard).toContainText("Stale");
  await expect(staleCard).toContainText("stale · partial coverage");
  await expect(unsharedCard.getByText("Unshared", { exact: true })).toHaveCount(3);
  await captureAtProjectViewport(page, testInfo, "connected-journey-roster");

  await roster.locator("a").filter({ hasText: selectedName }).click();
  await waitForAppHydration(page);
  await expect(page.getByText(selectedName, { exact: true })).toBeVisible();
  await page
    .locator("details")
    .filter({ hasText: "Training context and shared data" })
    .locator("summary")
    .click();
  await expect(page.getByRole("heading", { name: "Goals", exact: true })).toBeVisible();
  await expect(page.getByText(goalTitle, { exact: true })).toBeVisible();
  const completed = page.getByRole("list", { name: "Completed activities" });
  await expect(completed.getByRole("listitem")).toHaveCount(1);
  await expect(completed).toContainText(`Planned ${completionDate}`);
  await expect(completed).not.toContainText("Connected private completed activity");
  await captureAtProjectViewport(page, testInfo, "connected-journey-athlete");

  await completed.getByRole("button", { name: "Mark reviewed", exact: true }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Marked reviewed. The queue is up to date." }),
  ).toBeVisible();
  expect(
    await e2eDatabase.db
      .select({
        athleteId: coachingCompletionReviews.athlete_profile_id,
        engagementId: coachingCompletionReviews.engagement_id,
        sessionId: coachingCompletionReviews.session_id,
      })
      .from(coachingCompletionReviews)
      .where(eq(coachingCompletionReviews.session_id, completedSessionId)),
  ).toEqual([
    {
      athleteId: selectedId,
      engagementId: engagementByAthlete.get(selectedId),
      sessionId: completedSessionId,
    },
  ]);
  await captureAtProjectViewport(page, testInfo, "connected-journey-review");

  await page.getByRole("link", { name: "Message athlete" }).click();
  await expect(page.getByRole("heading", { name: "New message" })).toBeVisible();
  await page.getByRole("button", { name: "Start conversation", exact: true }).click();
  const conversation = page
    .getByText(`@${selected.username}`, { exact: true })
    .locator("..")
    .locator("..")
    .locator("..")
    .locator("..");
  const messageBody = e2eIdentity.name("Connected journey message");
  await page.getByPlaceholder("Type a message...").fill(messageBody);
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(conversation.getByText(messageBody, { exact: true })).toBeVisible();
  await captureAtProjectViewport(page, testInfo, "connected-journey-message");

  const persisted = await e2eDatabase.db
    .select({
      content: messages.content,
      conversationId: messages.conversation_id,
      senderId: messages.sender_id,
    })
    .from(messages)
    .where(eq(messages.content, messageBody));
  expect(persisted).toHaveLength(1);
  const [message] = persisted;
  if (!message) throw new Error("Missing persisted message");
  expect(message.senderId).toBe(coachActor.profileId);
  expect(
    await e2eDatabase.db
      .select({ id: conversations.id, isGroup: conversations.is_group })
      .from(conversations)
      .where(eq(conversations.id, message.conversationId)),
  ).toEqual([{ id: message.conversationId, isGroup: false }]);
  expect(
    (
      await e2eDatabase.db
        .select({ userId: conversationParticipants.user_id })
        .from(conversationParticipants)
        .where(eq(conversationParticipants.conversation_id, message.conversationId))
    )
      .map(({ userId }) => userId)
      .sort(),
  ).toEqual([coachActor.profileId, selectedId].sort());

  await page.reload();
  await waitForAppHydration(page);
  await expect(conversation.getByText(messageBody, { exact: true })).toHaveCount(1);
  await expect(page.getByRole("link", { name: "Return to athlete workspace" })).toBeVisible();
  await page.getByRole("link", { name: "Return to athlete workspace" }).click();
  await expect
    .poll(() => new URL(page.url()).pathname)
    .toBe(`/organizations/${organizationId}/athletes/${selectedId}`);
  await expect.poll(() => new URL(page.url()).searchParams.get("rosterSearch")).toBe("Connected");
  await expect.poll(() => new URL(page.url()).searchParams.get("rosterCursor")).toBe(cursor);
  await expect.poll(() => [...new URL(page.url()).searchParams.keys()].length).toBe(2);
  await expect(page.getByText(selectedName, { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "All assigned athletes", exact: true }).click();
  await expect.poll(() => new URL(page.url()).pathname).toBe(rosterPath);
  await expect.poll(() => new URL(page.url()).searchParams.get("q")).toBe("Connected");
  await expect.poll(() => new URL(page.url()).searchParams.get("cursor")).toBe(cursor);
  await expect.poll(() => [...new URL(page.url()).searchParams.keys()].length).toBe(2);
  await expect(roster).toContainText(selectedName);
  await expect(roster).toContainText(staleName);
  await expect(selectedCard).toContainText("Fresh");
  await expect(selectedCard).toContainText("1 recorded days · fresh");
  await expect(selectedCard).toContainText(goalTitle);
  await expect(selectedCard.getByText("Unshared", { exact: true })).toHaveCount(0);
  await expect(staleCard).toContainText("Stale");
  await expect(staleCard).toContainText("stale · partial coverage");
  await expect(staleCard.getByText("Unshared", { exact: true })).toHaveCount(1);
  await expect(unsharedCard.getByText("Unshared", { exact: true })).toHaveCount(3);
  await expect(page.getByText("Connected private sentinel", { exact: false })).toHaveCount(0);
  await expect(
    page.getByText(unassigned.username ?? "Connected private sentinel", { exact: false }),
  ).toHaveCount(0);
  await captureAtProjectViewport(page, testInfo, "connected-journey-return");
  await page.close();
});
