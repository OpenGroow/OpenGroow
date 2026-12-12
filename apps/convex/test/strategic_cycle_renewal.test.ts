/** @vitest-environment edge-runtime */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import {
  DAY,
  INSTANCE,
  approve,
  completeReview,
  contentPlanningRuns,
  cycles,
  draftPlan,
  jobOf,
  owner,
  pauseReview,
  prepareCycle,
  reviewRuns,
  runningRun,
  setUpLoop,
  t,
  tearDownLoop,
} from "./helpers/planning_cycle.helpers";
import { queuePlanningClaim } from "./helpers/planning_request.helpers";

// Renewal of Strategic Cycles without recurrences (ADR-108, issue #417): a preparation runs the Strategic Review then
// Content Planning, automatically at J−2 local of the active cycle or earlier by hand; a failed Review stops the
// automatic planning until the user retries it or plans without it.

const prepare = () => owner().mutation(api.strategic_cycles.prepare, { instanceId: INSTANCE });
/** The two strategy ticks, as their crons would run them. */
async function ticks(): Promise<void> {
  await t.mutation(internal.strategic_review_jobs.tick, {});
  await t.mutation(internal.content_planning_jobs.tick, {});
}
const failReview = async () =>
  t.mutation(internal.runs.markFailed, { runId: await runningRun("strategic_review"), code: "agent_error", message: "The Agent did not answer." });
const scheduledFunctions = (name: string) =>
  t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).filter((job) => job.name.includes(name) && job.state.kind === "pending"));

/** Cycle #1 approved and active (UTC, 7 days from 2030-03-05). */
async function activeCycle() {
  await prepareCycle();
  await approve((await draftPlan())._id);
  return (await cycles())[0]!;
}

beforeEach(setUpLoop);
afterEach(tearDownLoop);

describe("a preparation runs the Strategic Review, then Content Planning", () => {
  it("runs the Review pinned to the cycle first, and plans only once it succeeded", async () => {
    await prepare();
    await ticks();
    const [cycle] = await cycles();
    expect(cycle!.review).toMatchObject({ status: "running" });
    expect((await reviewRuns()).map((run) => run.strategicReview?.strategicCycleId)).toEqual([cycle!._id]);
    expect(await contentPlanningRuns()).toHaveLength(0);

    await completeReview(await runningRun("strategic_review"));
    await ticks();
    expect((await cycles())[0]!.review).toMatchObject({ status: "succeeded" });
    expect((await contentPlanningRuns()).map((run) => run.contentPlanning?.strategicCycleId)).toEqual([cycle!._id]);
  });

  it("records the Review on the cycle it prepared", async () => {
    await prepare();
    await ticks();
    await completeReview(await runningRun("strategic_review"));
    const [review] = await t.run((ctx) => ctx.db.query("strategicReviews").collect());
    expect(review!.strategicCycleId).toBe((await cycles())[0]!._id);
  });

  it("skips a paused Review and plans at once", async () => {
    await pauseReview();
    await prepare();
    await ticks();
    expect((await cycles())[0]!.review).toMatchObject({ status: "skipped" });
    expect(await reviewRuns()).toHaveLength(0);
    expect(await contentPlanningRuns()).toHaveLength(1);
  });
});

describe("a failed Review", () => {
  async function failedPreparation() {
    await prepare();
    await ticks();
    await failReview();
    await ticks();
    return (await cycles())[0]!;
  }

  it("stops the automatic planning and says why on the cycle", async () => {
    const cycle = await failedPreparation();
    expect(cycle).toMatchObject({ status: "preparing", review: { status: "failed", error: expect.stringContaining("The Agent did not answer.") } });
    expect(await contentPlanningRuns()).toHaveLength(0);
  });

  it("is never planned around: Prepare next cycle and a Run Now of Content Planning are refused", async () => {
    await failedPreparation();
    await expect(prepare()).rejects.toThrow(/Strategic Review of Cycle #1 failed: retry it or plan without it/);
    await expect(owner().mutation(api.jobs.runNow, { jobId: (await jobOf("content_planning"))._id })).rejects.toThrow(/Prepare the next cycle/);
    // A planning pass queued by other means still never plans around the failed Review.
    await queuePlanningClaim(t, INSTANCE);
    await ticks();
    expect(await contentPlanningRuns()).toHaveLength(0);
    expect(await jobOf("content_planning")).toMatchObject({ lastOutcome: "skipped", lastSummary: expect.stringContaining("failed") });
  });

  it("can be retried: the retry is recorded, and its success leads to Content Planning", async () => {
    const cycle = await failedPreparation();
    await owner().mutation(api.strategic_cycles.retryReview, { cycleId: cycle._id });
    await ticks();
    expect((await cycles())[0]!.review).toMatchObject({ status: "running", retries: 1 });
    const runs = await reviewRuns();
    expect(runs).toHaveLength(2);
    expect(runs[1]!.strategicReview?.strategicCycleId).toBe(cycle._id);

    await completeReview(await runningRun("strategic_review"));
    await ticks();
    expect((await cycles())[0]!.review).toMatchObject({ status: "succeeded", retries: 1 });
    expect(await contentPlanningRuns()).toHaveLength(1);
  });

  it("can be planned without, which is recorded on the cycle", async () => {
    const cycle = await failedPreparation();
    vi.setSystemTime(Date.now() + 60_000);
    await owner().mutation(api.strategic_cycles.planWithoutReview, { cycleId: cycle._id });
    await ticks();
    expect((await cycles())[0]).toMatchObject({ review: { status: "failed" }, plannedWithoutReviewAt: Date.now() });
    expect((await contentPlanningRuns()).map((run) => run.contentPlanning?.strategicCycleId)).toEqual([cycle._id]);
  });

  it("offers neither choice while the Review runs or once it succeeded", async () => {
    await prepare();
    await ticks();
    const { _id } = (await cycles())[0]!;
    await expect(owner().mutation(api.strategic_cycles.retryReview, { cycleId: _id })).rejects.toThrow(/did not fail/);
    await expect(owner().mutation(api.strategic_cycles.planWithoutReview, { cycleId: _id })).rejects.toThrow(/did not fail/);
  });

  it("is not another owner's to retry", async () => {
    const cycle = await failedPreparation();
    const stranger = t.withIdentity({ subject: "stranger", tokenIdentifier: "test|stranger" });
    await expect(stranger.mutation(api.strategic_cycles.retryReview, { cycleId: cycle._id })).rejects.toThrow();
  });

  it("fails the preparation's Review when the Agent is not active, without starting a Run", async () => {
    await prepare();
    await t.run(async (ctx) => {
      const agent = (await ctx.db.query("projectAgents").collect()).find((row) => row.templateId === "strategy-capable")!;
      await ctx.db.patch(agent._id, { status: "inactive" });
    });
    await ticks();
    expect((await cycles())[0]!.review).toMatchObject({ status: "failed", error: "The Agent is not active." });
    expect(await reviewRuns()).toHaveLength(0);
  });

  it("continues nothing when the Run completes for a cycle that is no longer preparing", async () => {
    await prepare();
    await ticks();
    const runId = await runningRun("strategic_review");
    await t.run(async (ctx) => ctx.db.patch((await ctx.db.query("strategicCycles").first())!._id, { status: "cancelled" }));
    await completeReview(runId);
    await ticks();
    expect(await contentPlanningRuns()).toHaveLength(0);
  });
});

describe("renewal at J−2", () => {
  it("is scheduled at approval for two local days before the cycle ends", async () => {
    const cycle = await activeCycle();
    expect(cycle.renewalAt).toBe(renewalOf(cycle));
    expect((await scheduledFunctions("strategic_cycles:renew")).map((job) => [job.scheduledTime, job.args])).toEqual([[renewalOf(cycle), [{ cycleId: cycle._id }]]]);
  });

  it("prepares the next cycle at J−2, and only then: its Review runs pinned to it", async () => {
    const cycle = await activeCycle();
    vi.setSystemTime(renewalOf(cycle) - 1);
    await t.mutation(internal.strategic_cycles.renew, { cycleId: cycle._id });
    await t.mutation(internal.strategic_cycles.tick, {});
    expect(await cycles()).toHaveLength(1);

    vi.setSystemTime(renewalOf(cycle));
    await t.mutation(internal.strategic_cycles.renew, { cycleId: cycle._id });
    await ticks();
    const [first, second] = await cycles();
    expect(first).toMatchObject({ status: "active" });
    expect(first!.renewalAt).toBeUndefined();
    expect(second).toMatchObject({ number: 2, status: "preparing", review: { status: "running" } });
    expect((await reviewRuns()).at(-1)!.strategicReview?.strategicCycleId).toBe(second!._id);
  });

  it("happens once: the scheduled call, the safety net and a repeat create one preparation", async () => {
    const cycle = await activeCycle();
    vi.setSystemTime(renewalOf(cycle) + 5 * 60_000);
    await t.mutation(internal.strategic_cycles.tick, {});
    await t.mutation(internal.strategic_cycles.renew, { cycleId: cycle._id });
    await t.mutation(internal.strategic_cycles.tick, {});
    expect((await cycles()).map((entry) => entry.status)).toEqual(["active", "preparing"]);
  });

  it("does not happen after an earlier preparation by hand, even when that cycle is cancelled", async () => {
    const cycle = await activeCycle();
    vi.setSystemTime(Date.now() + DAY);
    await prepareCycle();
    expect((await cycles())[0]!.renewalAt).toBeUndefined();
    await approve((await draftPlan())._id);
    const second = (await cycles())[1]!;
    await t.run((ctx) => ctx.db.patch(second._id, { status: "cancelled" }));

    vi.setSystemTime(renewalOf(cycle));
    await t.mutation(internal.strategic_cycles.renew, { cycleId: cycle._id });
    await t.mutation(internal.strategic_cycles.tick, {});
    expect(await cycles()).toHaveLength(2);
  });

  it("renews a cycle that was scheduled once it is active, at its own J−2", async () => {
    await activeCycle();
    vi.setSystemTime(renewalOf((await cycles())[0]!));
    await t.mutation(internal.strategic_cycles.tick, {});
    await prepareCycleAfterRenewal();
    await approve((await draftPlan())._id);
    const second = (await cycles())[1]!;
    expect(second).toMatchObject({ status: "scheduled", renewalAt: renewalOf(second) });

    vi.setSystemTime(renewalOf(second));
    await t.mutation(internal.strategic_cycles.tick, {});
    expect((await cycles()).map((entry) => entry.status)).toEqual(["closed", "active", "preparing"]);
  });
});

/** The Review a renewal started completes, and Content Planning runs. */
async function prepareCycleAfterRenewal(): Promise<void> {
  await t.mutation(internal.strategic_review_jobs.tick, {});
  await completeReview(await runningRun("strategic_review"));
  await t.mutation(internal.content_planning_jobs.tick, {});
}

describe("closure and activation", () => {
  it("starts the scheduled cycle exactly at the previous one's end: never two active cycles, idempotently", async () => {
    const first = await activeCycle();
    vi.setSystemTime(renewalOf(first));
    await t.mutation(internal.strategic_cycles.tick, {});
    await prepareCycleAfterRenewal();
    await approve((await draftPlan())._id);

    vi.setSystemTime(first.expectedEndAt!);
    await t.mutation(internal.strategic_cycles.close, { cycleId: first._id });
    await t.mutation(internal.strategic_cycles.tick, {});
    await t.mutation(internal.strategic_cycles.close, { cycleId: first._id });
    const [closed, active] = await cycles();
    expect(closed).toMatchObject({ status: "closed", endedAt: first.expectedEndAt });
    expect(active).toMatchObject({ status: "active", startedAt: first.expectedEndAt });
  });

  it("starts a plan approved after the previous end at the next local midnight, closing that cycle first", async () => {
    const first = await activeCycle();
    vi.setSystemTime(renewalOf(first));
    await t.mutation(internal.strategic_cycles.tick, {});
    await prepareCycleAfterRenewal();
    const plan = await draftPlan();
    // Approved after the end, before the closure has run.
    vi.setSystemTime(first.expectedEndAt! + DAY + 3_600_000);
    await approve(plan._id);
    const [closed, second] = await cycles();
    expect(closed).toMatchObject({ status: "closed", endedAt: first.expectedEndAt });
    expect(second).toMatchObject({ status: "active", startedAt: first.expectedEndAt! + 2 * DAY });
  });
});

function renewalOf(cycle: { expectedEndAt?: number }): number {
  return cycle.expectedEndAt! - 2 * DAY;
}

describe("no recurrence", () => {
  it("starts nothing when a strategy Job's old next run date passes", async () => {
    for (const type of ["strategic_review", "content_planning"] as const) {
      const { _id } = await jobOf(type);
      await t.run((ctx) => ctx.db.patch(_id, { state: "active", nextRunAt: Date.now() - 1 }));
    }
    await ticks();
    expect(await reviewRuns()).toHaveLength(0);
    expect(await contentPlanningRuns()).toHaveLength(0);
    expect(await cycles()).toHaveLength(0);
  });

  it("refuses a recurrence on the Strategic Review and on Content Planning", async () => {
    for (const type of ["strategic_review", "content_planning"] as const) {
      await expect(owner().mutation(api.jobs.setFrequency, { jobId: (await jobOf(type))._id, frequency: { unit: "daily", hour: 6, minute: 0 }, timezone: "UTC" })).rejects.toThrow(/no recurrence/);
    }
  });
});

describe("a standalone Review", () => {
  it("updates the Strategic Memory and prepares nothing", async () => {
    await owner().mutation(api.jobs.runNow, { jobId: (await jobOf("strategic_review"))._id });
    await ticks();
    await completeReview(await runningRun("strategic_review"), "Standalone memory");
    await ticks();
    const [review] = await t.run((ctx) => ctx.db.query("strategicReviews").collect());
    expect(review).toMatchObject({ consolidatedMemory: "Standalone memory" });
    expect(review!.strategicCycleId).toBeUndefined();
    expect(await cycles()).toHaveLength(0);
    expect(await contentPlanningRuns()).toHaveLength(0);
  });

  it("does not continue a preparation whose Review failed", async () => {
    await prepare();
    await ticks();
    await failReview();
    await owner().mutation(api.jobs.runNow, { jobId: (await jobOf("strategic_review"))._id });
    await ticks();
    await completeReview(await runningRun("strategic_review"));
    await ticks();
    expect((await cycles())[0]!.review).toMatchObject({ status: "failed" });
    expect(await contentPlanningRuns()).toHaveLength(0);
  });
});
