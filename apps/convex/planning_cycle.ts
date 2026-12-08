import type { Doc, Id } from "./_generated/dataModel.js";
import type { MutationCtx, QueryCtx } from "./_generated/server.js";
import { chosenJobOf, loopRecordOf } from "./marketing_loop_jobs.js";
import { computeNextRunAt, frequencyOf } from "./schedules/frequency.js";

// The planning cycle of a Project (ADR-099). With automation on, a scheduled and persisted Strategic Review replaces
// the Content Planning recurrence: it leaves a pending trigger on the Marketing Loop record, which the planning tick
// consumes. A consumed cycle stays recorded, so that turning automation off does not plan it twice.

/** Records the cycle of a Review its recurrence started; a newer one replaces it. Nothing while automation is off. */
export async function recordPlanningCycle(ctx: MutationCtx, instanceId: string, reviewId: Id<"strategicReviews">): Promise<void> {
  const record = await loopRecordOf(ctx, instanceId);
  if (!record?.automation) return;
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

/** Whether this planning Job's recurrence is not read: it is the chosen one of an automated Project. */
export async function followsStrategicReview(ctx: QueryCtx, job: Doc<"jobs">): Promise<boolean> {
  if (!(await loopRecordOf(ctx, job.instanceId))?.automation) return false;
  return (await chosenJobOf(ctx, job.instanceId, "content_planning"))?._id === job._id;
}

/**
 * Gives the chosen planning Job its recurrence back and drops a pending trigger. When the current cycle was already
 * planned, the next planning date is the first occurrence at or after the next scheduled Review.
 */
export async function restorePlanningRecurrence(ctx: MutationCtx, record: Doc<"marketingLoops">): Promise<void> {
  const now = Date.now();
  const planning = await chosenJobOf(ctx, record.instanceId, "content_planning");
  const cycle = record.planningCycle;
  if (planning) {
    const end = cycle && !cycle.pending ? await cycleEndOf(ctx, record) : undefined;
    // One millisecond earlier, so that an occurrence at the very date of the Review counts.
    const from = end !== undefined && end > now ? end - 1 : now;
    await ctx.db.patch(planning._id, { nextRunAt: computeNextRunAt(frequencyOf(planning), planning.timezone, from), updatedAt: now });
  }
  if (cycle?.pending) await ctx.db.patch(record._id, { planningCycle: undefined, updatedAt: now });
}
