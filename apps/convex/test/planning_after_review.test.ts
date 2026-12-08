import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import {
  completeReview, contentPlanningRuns, DAY, draftPlan, HOUR, INSTANCE, jobOf, MONDAY, NEXT_MONDAY, owner, reject, runningRun,
  scheduledReview, setUpLoop, startPlanning, t, tearDownLoop, turnOff, turnOn,
} from "./helpers/planning_cycle.helpers";

// Issue #360: with automation on, a scheduled and persisted Strategic Review starts Content Planning (ADR-099).

beforeEach(setUpLoop);
afterEach(tearDownLoop);

describe("a scheduled, persisted Review", () => {
  it("starts one planning Run, and replaying its completion starts none", async () => {
    const reviewRunId = await scheduledReview();
    await completeReview(reviewRunId);
    await startPlanning();
    expect(await contentPlanningRuns()).toHaveLength(1);

    await expect(completeReview(reviewRunId)).rejects.toThrow(/illegal transition/);
    await startPlanning();
    expect(await contentPlanningRuns()).toHaveLength(1);
  });
});

const otherRun = ({ _id: jobId, ownerId, templateId }: Doc<"jobs">) => ({
  jobId, ownerId, templateId, instanceId: INSTANCE, agentName: "a", sessionKey: "other", status: "completed" as const, createdAt: Date.now(), updatedAt: Date.now(),
});
const runCount = async () => (await contentPlanningRuns()).length;
/** One whole cycle: the scheduled Review of `at`, persisted, then the planning tick. */
async function cycle(at: number = MONDAY): Promise<void> {
  await completeReview(await scheduledReview(at));
  await startPlanning();
}
/** A draft Content Plan, from a Run Now made before the first Review. */
async function pendingDraft() {
  await runPlanningNow();
  return draftPlan();
}
async function runPlanningNow(): Promise<void> {
  await owner().mutation(api.jobs.runNow, { jobId: (await jobOf("content_planning"))._id });
  await t.mutation(internal.content_planning_jobs.tick, {});
}

describe("what starts planning", () => {
  it("does so when the memory is unchanged", async () => {
    await cycle(MONDAY);
    await reject((await draftPlan())._id);

    await cycle(NEXT_MONDAY);
    expect(await runCount()).toBe(2);
  });

  it("is not a Run Now Review", async () => {
    await owner().mutation(api.jobs.runNow, { jobId: (await jobOf("strategic_review"))._id });
    await t.mutation(internal.strategic_review_jobs.tick, {});
    await completeReview(await runningRun("strategic_review"));
    await startPlanning();
    expect(await runCount()).toBe(0);
  });

  it("is not a failed Run", async () => {
    await t.mutation(internal.runs.markFailed, { runId: await scheduledReview(), code: "agent_error", message: "boom" });
    await startPlanning();
    expect(await runCount()).toBe(0);
  });

  it("is not a memory conflict", async () => {
    const runId = await scheduledReview();
    // Another Review lands while this Run, pinned without a base, is analyzing.
    const other = otherRun(await jobOf("strategic_review"));
    await t.run(async (ctx) =>
      ctx.db.insert("strategicReviews", {
        ownerId: "owner-cycle", instanceId: INSTANCE, runId: await ctx.db.insert("runs", other),
        periodStart: 1, periodEnd: 2, report: "r", consolidatedMemory: "other", references: { recipeIds: [], publicationIds: [] }, memoryChanged: true, createdAt: Date.now(),
      }),
    );
    await completeReview(runId);
    expect((await t.run((ctx) => ctx.db.get(runId)))!.errorMessage).toContain("memory_conflict");
    await startPlanning();
    expect(await runCount()).toBe(0);
  });

  it("is a retry of a scheduled Run", async () => {
    const runId = await scheduledReview();
    await t.mutation(internal.runs.markCompleted, { runId, result: { status: "success", summary: "no result file" } });
    await completeReview(await runningRun("strategic_review"));
    await startPlanning();
    expect(await runCount()).toBe(1);
  });

  it("is not the planning recurrence, which moves on without a Run", async () => {
    vi.setSystemTime(MONDAY);
    await t.mutation(internal.content_planning_jobs.tick, {});
    expect(await runCount()).toBe(0);
    expect(await jobOf("content_planning")).toMatchObject({ nextRunAt: NEXT_MONDAY });
  });

  it("still allows Run Now, which plans the cycle", async () => {
    await completeReview(await scheduledReview());
    await runPlanningNow();
    await reject((await draftPlan())._id);
    await startPlanning();
    expect(await runCount()).toBe(1);
  });

  it("is told by the Jobs list", async () => {
    const listed = async () => (await owner().query(api.jobs.listByInstance, { instanceId: INSTANCE })).map((job) => [job.type, job.afterStrategicReview]);
    expect(await listed()).toEqual([["strategic_review", false], ["content_planning", true]]);
    await turnOff();
    expect(await listed()).toEqual([["strategic_review", false], ["content_planning", false]]);
  });
});

describe("a pending trigger", () => {
  it("is stored, so it survives a restart, and waits for the draft to be decided", async () => {
    const plan = await pendingDraft();
    await cycle();
    vi.setSystemTime(MONDAY + 3 * DAY);
    await startPlanning();
    expect(await runCount()).toBe(1);
    expect(await jobOf("content_planning")).toMatchObject({ lastOutcome: "succeeded" });

    await reject(plan._id);
    await startPlanning();
    await startPlanning();
    expect(await runCount()).toBe(2);
  });

  it("waits while a Standalone Run holds the Agent", async () => {
    const { templateId, ownerId } = await jobOf("content_planning");
    await completeReview(await scheduledReview());
    const standalone = await t.run((ctx) =>
      ctx.db.insert("runs", {
        ownerId, instanceId: INSTANCE, templateId, agentName: "a", sessionKey: "s", status: "running",
        recipeGeneration: { tryCount: 1 }, createdAt: Date.now(), updatedAt: Date.now(),
      }),
    );
    await startPlanning();
    expect(await runCount()).toBe(0);

    await t.run((ctx) => ctx.db.patch(standalone, { status: "completed" }));
    await startPlanning();
    expect(await runCount()).toBe(1);
  });

  it("waits while the planning Job is paused", async () => {
    const { _id: jobId } = await jobOf("content_planning");
    await owner().mutation(api.jobs.pause, { jobId });
    await cycle();
    expect(await runCount()).toBe(0);

    await owner().mutation(api.jobs.resume, { jobId });
    await startPlanning();
    expect(await runCount()).toBe(1);
  });

  it("is replaced by a newer one", async () => {
    const plan = await pendingDraft();
    await cycle(MONDAY);
    await cycle(NEXT_MONDAY);

    await reject(plan._id);
    await startPlanning();
    await reject((await draftPlan())._id);
    await startPlanning();
    expect(await runCount()).toBe(2);
  });

  it("expires at the next scheduled Review", async () => {
    const plan = await pendingDraft();
    await cycle();
    await reject(plan._id);
    vi.setSystemTime(NEXT_MONDAY);
    await t.mutation(internal.content_planning_jobs.tick, {});
    expect(await runCount()).toBe(1);
  });

  it("is consumed by a pass with nothing to run", async () => {
    const { _id: jobId } = await jobOf("content_planning");
    await owner().mutation(api.content_planning_jobs.setConfig, { jobId, planningDays: 7, productionTargets: [] });
    await cycle();
    await owner().mutation(api.content_planning_jobs.setConfig, { jobId, planningDays: 7, productionTargets: [{ contentType: "video", quantity: 1, publishTargets: ["blog:example"] }] });
    await startPlanning();
    expect(await runCount()).toBe(0);
  });
});

describe("turning automation off", () => {
  it("drops the pending trigger", async () => {
    const plan = await pendingDraft();
    await cycle();
    await turnOff();
    await reject(plan._id);
    await turnOn();
    await startPlanning();
    expect(await runCount()).toBe(1);
  });

  it("does not plan again a cycle planned on a Monday at 06:00, the date of both recurrences", async () => {
    await cycle();
    await reject((await draftPlan())._id);
    vi.setSystemTime(MONDAY + HOUR);
    await turnOff();
    await t.mutation(internal.content_planning_jobs.tick, {});
    expect(await runCount()).toBe(1);
    expect(await jobOf("content_planning")).toMatchObject({ nextRunAt: NEXT_MONDAY });
  });

  it("skips the occurrences before the next Review when the cycle was planned", async () => {
    const { _id: jobId } = await jobOf("content_planning");
    await owner().mutation(api.jobs.setFrequency, { jobId, frequency: { unit: "weekly", dayOfWeek: 3, hour: 6, minute: 0 }, timezone: "UTC" });
    await cycle();
    await turnOff();
    expect(await jobOf("content_planning")).toMatchObject({ nextRunAt: NEXT_MONDAY + 2 * DAY });
  });

  it("restores the next occurrence when the cycle was not planned", async () => {
    const { _id: jobId } = await jobOf("content_planning");
    await owner().mutation(api.jobs.setFrequency, { jobId, frequency: { unit: "weekly", dayOfWeek: 3, hour: 6, minute: 0 }, timezone: "UTC" });
    await pendingDraft();
    await cycle();
    await turnOff();
    expect(await jobOf("content_planning")).toMatchObject({ nextRunAt: MONDAY + 2 * DAY });
  });
});
