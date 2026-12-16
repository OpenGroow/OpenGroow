import { internal } from "./_generated/api.js";
import type { Doc, Id } from "./_generated/dataModel.js";
import type { MutationCtx } from "./_generated/server.js";
import { CONTENT_PLANNING_JOB_TYPE, runtimeOf } from "./content_planning_shared.js";
import { chosenJobOf } from "./marketing_loop_jobs.js";
import type { StrategicCycle } from "./strategic_cycle_records.js";

// The workflow of a Strategic Cycle's preparation (ADR-108, issue #417): the Strategic Review runs first, pinned to the
// cycle, then Content Planning. A paused or absent Review is skipped; a failed one stops the automatic planning until
// the user retries it or plans without it. Each step is queued as a Run Now of its Job, whose tick starts the Run.
// No Convex function here: the entry points are in strategic_cycles.ts and in the two Jobs' result handlers.

/** The key of a Strategic Review Job's runtime naming the cycle its next Run prepares. */
export const PREPARES_CYCLE = "preparesCycleId";

/** Queues a Run Now of a Job, as the Jobs page does, with `runtime` added; its tick starts the Run. */
async function queueRun(ctx: MutationCtx, job: Doc<"jobs">, now: number, runtime: Record<string, unknown> = {}): Promise<void> {
  await ctx.db.patch(job._id, {
    nextRunAt: now,
    runNowAt: now,
    runtime: { ...runtimeOf(job), ...runtime, runNowRequestedAt: now, runNowRestorePaused: job.state === "paused" },
    updatedAt: now,
  });
  const tick = job.type === CONTENT_PLANNING_JOB_TYPE ? internal.content_planning_jobs.tick : internal.strategic_review_jobs.tick;
  await ctx.scheduler.runAfter(0, tick, {});
}

/**
 * Queues the Content Planning of the Project's preparing cycle; nothing when the Project has no planning Job, or when
 * it is paused: a paused Content Planning is a blocker The Engine shows, never a silent run (issue #430).
 */
export async function queuePlanning(ctx: MutationCtx, instanceId: string, now: number): Promise<void> {
  const job = await chosenJobOf(ctx, instanceId, CONTENT_PLANNING_JOB_TYPE);
  if (job?.state === "active") await queueRun(ctx, job, now);
}

/** Starts the Strategic Review of a preparing cycle: its Run will be pinned to the cycle. */
export async function queueReview(ctx: MutationCtx, job: Doc<"jobs">, cycleId: Id<"strategicCycles">, now: number): Promise<void> {
  await queueRun(ctx, job, now, { [PREPARES_CYCLE]: cycleId });
}

/** The chosen Strategic Review when it is active: a paused or absent one is skipped. */
export async function activeReviewJobOf(ctx: MutationCtx, instanceId: string): Promise<Doc<"jobs"> | null> {
  const job = await chosenJobOf(ctx, instanceId, "strategic_review");
  return job?.state === "active" ? job : null;
}

/** Runs the first step of a new preparation: the Review when one is active, else Content Planning at once. */
export async function startPreparation(ctx: MutationCtx, cycle: StrategicCycle, now: number): Promise<void> {
  const review = await activeReviewJobOf(ctx, cycle.instanceId);
  if (review) {
    await ctx.db.patch(cycle._id, { review: { status: "running" } });
    await queueReview(ctx, review, cycle._id, now);
    return;
  }
  await ctx.db.patch(cycle._id, { review: { status: "skipped" } });
  await queuePlanning(ctx, cycle.instanceId, now);
}

/** The cycle still waits for its Review: anything else (cancelled, approved, already settled) continues nothing. */
async function awaitingReview(ctx: MutationCtx, cycleId: Id<"strategicCycles">): Promise<StrategicCycle | null> {
  const cycle = await ctx.db.get(cycleId);
  return cycle?.status === "preparing" && cycle.review?.status === "running" ? cycle : null;
}

/** The Review of the preparation succeeded: Content Planning follows. */
export async function reviewSucceeded(ctx: MutationCtx, cycleId: Id<"strategicCycles">): Promise<void> {
  const cycle = await awaitingReview(ctx, cycleId);
  if (!cycle) return;
  await ctx.db.patch(cycle._id, { review: { ...cycle.review!, status: "succeeded", error: undefined } });
  await queuePlanning(ctx, cycle.instanceId, Date.now());
}

/** The Review of the preparation failed for good: nothing is planned automatically. */
export async function reviewFailed(ctx: MutationCtx, cycleId: Id<"strategicCycles">, error: string): Promise<void> {
  const cycle = await awaitingReview(ctx, cycleId);
  if (cycle) await ctx.db.patch(cycle._id, { review: { ...cycle.review!, status: "failed", error } });
}
