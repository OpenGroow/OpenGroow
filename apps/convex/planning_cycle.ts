import type { Doc, Id } from "./_generated/dataModel.js";
import type { MutationCtx, QueryCtx } from "./_generated/server.js";
import { chosenJobOf, ensureLoopRecord, loopRecordOf } from "./marketing_loop_jobs.js";
import { computeNextRunAt, frequencyOf } from "./schedules/frequency.js";

// The planning cycle of a Project (ADR-099). A scheduled and persisted Strategic Review leaves a pending trigger on the
// Marketing Loop record, which the planning tick consumes. While the chosen Review Job is active it replaces the
// recurrence of Content Planning, so a Project is never planned twice.

/** Records the cycle of a Review its recurrence started; a newer one replaces it. */
export async function recordPlanningCycle(ctx: MutationCtx, instanceId: string, reviewId: Id<"strategicReviews">): Promise<void> {
  const record = await ensureLoopRecord(ctx, instanceId);
  const now = Date.now();
  await ctx.db.patch(record._id, { planningCycle: { reviewId, recordedAt: now, pending: true }, updatedAt: now });
}

/** A Content Planning Run started, or the trigger's pass found nothing to run. */
export async function consumePlanningTrigger(ctx: MutationCtx, instanceId: string): Promise<void> {
  const record = await loopRecordOf(ctx, instanceId);
  if (!record?.planningCycle?.pending) return;
  await ctx.db.patch(record._id, { planningCycle: { ...record.planningCycle, pending: false }, updatedAt: Date.now() });
}

/** The first scheduled date of the chosen Strategic Review after the cycle was recorded: where the cycle ends. */
async function cycleEndOf(ctx: QueryCtx, record: Doc<"marketingLoops">): Promise<number | undefined> {
  const review = await chosenJobOf(ctx, record.instanceId, "strategic_review");
  if (!review || !record.planningCycle) return undefined;
  return computeNextRunAt(frequencyOf(review), review.timezone, record.planningCycle.recordedAt);
}

/** Whether a Review is still to be planned: the trigger is pending and its cycle has not ended. */
export async function isTriggerLive(ctx: QueryCtx, record: Doc<"marketingLoops">, now: number): Promise<boolean> {
  if (!record.planningCycle?.pending) return false;
  const end = await cycleEndOf(ctx, record);
  return end === undefined || now < end;
}

/** Whether the Project has a trigger to act on; an expired one is dropped. */
export async function takePendingTrigger(ctx: MutationCtx, record: Doc<"marketingLoops">, now: number): Promise<boolean> {
  if (!record.planningCycle?.pending) return false;
  if (await isTriggerLive(ctx, record, now)) return true;
  await ctx.db.patch(record._id, { planningCycle: undefined, updatedAt: now });
  return false;
}

/** Whether this planning Job's recurrence is not read: it is the chosen one, and a Strategic Review leads to it. */
export async function followsStrategicReview(ctx: QueryCtx, job: Doc<"jobs">): Promise<boolean> {
  if ((await chosenJobOf(ctx, job.instanceId, "strategic_review"))?.state !== "active") return false;
  return (await chosenJobOf(ctx, job.instanceId, "content_planning"))?._id === job._id;
}
