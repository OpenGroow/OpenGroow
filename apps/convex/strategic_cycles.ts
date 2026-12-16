import { ConvexError, v } from "convex/values";
import { usableTargets } from "@opengroow/protocol/strategic-configuration";
import { internal } from "./_generated/api.js";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, query, type MutationCtx } from "./_generated/server.js";
import { hasRunInFlight, planningOptionsOf } from "./content_planning_jobs";
import { CONTENT_PLANNING_JOB_TYPE } from "./content_planning_shared";
import { ownerIdFor, ownerIdsFor } from "./instance_ownership";
import { chosenJobOf, strategicConfigurationFor } from "./marketing_loop_jobs";
import { contentsOf } from "./content_plan_review";
import { activateScheduledIfDue, activeCycleOf, closeCycle, checkingPlanOfCycle, draftOfCycle, openPlanOfCycle, nextIterationOf, openPreparation, refreshSnapshot, reviewBlock, userNoteOf, type StrategicCycle } from "./strategic_cycle_records";
import { assertNewRunAllowed } from "./template_runnable";
import { cycleExecutionOf, type CycleExecution } from "./late_publication";
import { cancelCycle, cancellationPreviewOf, type CancellationPreview } from "./cycle_cancellation";
import { activeReviewJobOf, queuePlanning, queueReview, startPreparation } from "./strategic_cycle_preparation";

// The lifecycle of a Strategic Cycle (ADR-108, issues #416, #417): "Prepare next cycle", or the renewal at J−2 local
// of the active cycle, opens a preparation that runs the Strategic Review then Content Planning
// (strategic_cycle_preparation.ts); approval (content_plan_decision.ts) activates or schedules it; renewal and closure
// are scheduled at approval, with a cron as safety net, and are idempotent. Deterministic backend logic: no Agent, no
// Job of its own.

/** How many due cycles one safety-net pass closes, or renews; the next pass takes the rest. */
const BATCH = 100;

/**
 * The chosen Content Planning Job of a Project, which must be able to run: a missing or paused one is a blocking cycle
 * start requirement, never a silent run (PRD strategic-cycles §2, issue #430).
 */
async function planningJobOf(ctx: MutationCtx, instanceId: string): Promise<Doc<"jobs">> {
  const job = await chosenJobOf(ctx, instanceId, CONTENT_PLANNING_JOB_TYPE);
  if (!job) throw new ConvexError("No Content Planning Job: activate an Agent that plans content (the Strategy Agent) first.");
  if (job.state === "paused") throw new ConvexError("Content Planning is paused: resume it on The Engine before planning.");
  return job;
}

/**
 * Prepare next cycle (also "Generate your first content plan"): opens the preparation of the Project's next cycle,
 * which runs the Strategic Review then Content Planning. On a preparation already open it plans again when nothing
 * is waiting. Idempotent while the Review runs or a draft or a Run is in flight; refused when the next cycle is
 * already approved, or when its Review failed and nothing was chosen.
 */
export const prepare = mutation({
  args: { instanceId: v.string() },
  handler: async (ctx, { instanceId }): Promise<{ cycleId: Id<"strategicCycles">; number: number }> => {
    const ownerId = await ownerIdFor(ctx, instanceId);
    const job = await planningJobOf(ctx, instanceId);
    const next = await nextIterationOf(ctx, instanceId);
    if (next?.status === "scheduled") throw new ConvexError(`Cycle #${next.number} is already approved and starts when the active cycle ends.`);
    const now = Date.now();
    if (next) {
      if (next.review?.status === "running" || (await openPlanOfCycle(ctx, next._id)) !== null || (await hasRunInFlight(ctx, job))) return { cycleId: next._id, number: next.number };
      const block = reviewBlock(next);
      if (block) throw new ConvexError(block);
      await assertNewRunAllowed(ctx, instanceId, job.templateId);
      // A preparation planned again (after a Reject) plans with the configuration as it is now (issue #418).
      await refreshSnapshot(ctx, next);
      await queuePlanning(ctx, instanceId, now);
      return { cycleId: next._id, number: next.number };
    }
    const { usable } = usableTargets((await strategicConfigurationFor(ctx, instanceId)).productionTargets, await planningOptionsOf(ctx, instanceId));
    if (usable.length === 0) throw new ConvexError("Set at least one production target in the strategic configuration before preparing a cycle.");
    await assertNewRunAllowed(ctx, instanceId, job.templateId);
    const cycle = await openPreparation(ctx, instanceId, ownerId, now);
    // Prepared earlier by hand: the active cycle's renewal is done.
    const active = await activeCycleOf(ctx, instanceId);
    if (active?.renewalAt !== undefined) await ctx.db.patch(active._id, { renewalAt: undefined });
    await startPreparation(ctx, cycle, now);
    return { cycleId: cycle._id, number: cycle.number };
  },
});

/** The preparing cycle of an owned Project whose Review failed: what Retry review and Plan without review act on. */
async function failedPreparation(ctx: MutationCtx, cycleId: Id<"strategicCycles">): Promise<StrategicCycle> {
  const cycle = await ctx.db.get(cycleId);
  if (!cycle) throw new ConvexError("This Strategic Cycle does not exist.");
  await ownerIdFor(ctx, cycle.instanceId);
  if (cycle.status !== "preparing") throw new ConvexError(`Cycle #${cycle.number} is no longer being prepared.`);
  if (cycle.review?.status !== "failed" || cycle.plannedWithoutReviewAt !== undefined) {
    throw new ConvexError(`The Strategic Review of Cycle #${cycle.number} did not fail: there is nothing to retry or plan around.`);
  }
  return cycle;
}

/**
 * Regenerate draft (replacing Content Planning's Run Now, issue #418): the draft is superseded, with an optional User
 * note for the next planning, the cycle's Configuration snapshot is taken again, and Content Planning plans the cycle.
 * A superseded draft never starts production.
 */
export const regenerate = mutation({
  args: { planId: v.id("contentPlans"), note: v.optional(v.string()) },
  handler: async (ctx, { planId, note }): Promise<{ cycleId: Id<"strategicCycles">; number: number }> => {
    const userNote = userNoteOf(note);
    const plan = await ctx.db.get(planId);
    if (!plan) throw new ConvexError("Content Plan not found.");
    await ownerIdFor(ctx, plan.instanceId);
    if (plan.status !== "draft") throw new ConvexError(`This Content Plan is already ${plan.status}; only a draft can be regenerated.`);
    const cycle = await ctx.db.get(plan.strategicCycleId);
    if (cycle?.status !== "preparing") throw new ConvexError(`Cycle #${cycle?.number ?? "?"} is no longer being prepared: this draft cannot be regenerated.`);
    const job = await planningJobOf(ctx, plan.instanceId);
    await assertNewRunAllowed(ctx, plan.instanceId, job.templateId);

    const now = Date.now();
    for (const content of await contentsOf(ctx, plan._id)) {
      if (content.status === "proposed") await ctx.db.patch(content._id, { status: "rejected" });
    }
    await ctx.db.patch(plan._id, { status: "superseded", supersededAt: now, ...(userNote ? { userNote } : {}) });
    await refreshSnapshot(ctx, cycle);
    await queuePlanning(ctx, plan.instanceId, now);
    return { cycleId: cycle._id, number: cycle.number };
  },
});

/** Retry review: runs the preparation's Strategic Review again; Content Planning follows its success. Recorded on the cycle. */
export const retryReview = mutation({
  args: { cycleId: v.id("strategicCycles") },
  handler: async (ctx, { cycleId }) => {
    const cycle = await failedPreparation(ctx, cycleId);
    const review = await activeReviewJobOf(ctx, cycle.instanceId);
    if (!review) throw new ConvexError("The Strategic Review is paused or missing: plan without it, or resume it first.");
    await assertNewRunAllowed(ctx, cycle.instanceId, review.templateId);
    await ctx.db.patch(cycle._id, { review: { status: "running", retries: (cycle.review?.retries ?? 0) + 1 } });
    await queueReview(ctx, review, cycle._id, Date.now());
  },
});

/** Plan without review: Content Planning runs for the preparation although its Review failed. Recorded on the cycle. */
export const planWithoutReview = mutation({
  args: { cycleId: v.id("strategicCycles") },
  handler: async (ctx, { cycleId }) => {
    const cycle = await failedPreparation(ctx, cycleId);
    const job = await planningJobOf(ctx, cycle.instanceId);
    await assertNewRunAllowed(ctx, cycle.instanceId, job.templateId);
    const now = Date.now();
    await ctx.db.patch(cycle._id, { plannedWithoutReviewAt: now });
    await queuePlanning(ctx, cycle.instanceId, now);
  },
});

/**
 * Renewal: at J−2 of an active cycle, opens the preparation of the next one, once. Nothing is opened when a next
 * iteration already exists or was prepared by hand; the renewal is then done all the same.
 */
async function renewCycle(ctx: MutationCtx, cycle: StrategicCycle, now: number): Promise<void> {
  if (cycle.status !== "active" || cycle.renewalAt === undefined || now < cycle.renewalAt) return;
  await ctx.db.patch(cycle._id, { renewalAt: undefined });
  if (await nextIterationOf(ctx, cycle.instanceId)) return;
  await startPreparation(ctx, await openPreparation(ctx, cycle.instanceId, cycle.ownerId, now), now);
}

/** Scheduled at approval for J−2 of the cycle's end. Idempotent: a cycle not active, not due or already renewed is left as it is. */
export const renew = internalMutation({
  args: { cycleId: v.id("strategicCycles") },
  handler: async (ctx, { cycleId }) => {
    const cycle = await ctx.db.get(cycleId);
    if (cycle) await renewCycle(ctx, cycle, Date.now());
  },
});

/** Scheduled at approval for the cycle's end. Idempotent: a cycle that is not active, or not yet due, is left as it is. */
export const close = internalMutation({
  args: { cycleId: v.id("strategicCycles") },
  handler: async (ctx, { cycleId }) => {
    const cycle = await ctx.db.get(cycleId);
    if (cycle) await closeCycle(ctx, cycle, Date.now());
  },
});

/**
 * The safety net of closure and renewal (cron): every active cycle whose end has passed is closed, which activates
 * the cycle scheduled after it, then every active cycle whose renewal is due is renewed.
 */
export const tick = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const ending = await ctx.db
      .query("strategicCycles")
      .withIndex("by_status_expectedEndAt", (q) => q.eq("status", "active").lte("expectedEndAt", now))
      .take(BATCH);
    for (const cycle of ending) await closeCycle(ctx, cycle, now);
    const renewing = await ctx.db
      .query("strategicCycles")
      .withIndex("by_status_renewalAt", (q) => q.eq("status", "active").gte("renewalAt", 0).lte("renewalAt", now))
      .take(BATCH);
    for (const cycle of renewing) await renewCycle(ctx, cycle, now);
    // A cycle scheduled after one that was cancelled starts by itself (a closing one activates its successor).
    const starting = await ctx.db
      .query("strategicCycles")
      .withIndex("by_status_startedAt", (q) => q.eq("status", "scheduled").lte("startedAt", now))
      .take(BATCH);
    for (const cycle of starting) await activateScheduledIfDue(ctx, cycle.instanceId, now);
  },
});

/**
 * Cancels an `active` or `scheduled` cycle (issue #422): the cycle and its plan, the contents not started, the cycle's
 * Missions (their live Run stopped) and their pending Publications, with an optional note for the next planning.
 * Idempotent. Cancelling the active cycle leaves a scheduled one untouched. Posts already scheduled at a Publisher are
 * not revoked.
 */
export const cancel = mutation({
  args: { cycleId: v.id("strategicCycles"), note: v.optional(v.string()) },
  handler: async (ctx, { cycleId, note }): Promise<{ alreadyCancelled: boolean }> => {
    const cycle = await ctx.db.get(cycleId);
    if (!cycle) throw new ConvexError("This Strategic Cycle does not exist.");
    await ownerIdFor(ctx, cycle.instanceId);
    const { alreadyCancelled, sessions } = await cancelCycle(ctx, cycle, userNoteOf(note), Date.now());
    // The runtime is told after the commit; the Runs are already cancelled here, so a result arriving late is ignored.
    if (sessions.length > 0) await ctx.scheduler.runAfter(0, internal.missions_node.stopSessions, { sessions });
    return { alreadyCancelled };
  },
});

/** What cancelling the cycle would stop, for the confirmation dialog; null for a cycle out of reach or that cannot be cancelled. */
export const cancellationPreview = query({
  args: { cycleId: v.id("strategicCycles") },
  handler: async (ctx, { cycleId }): Promise<CancellationPreview | null> => {
    const cycle = await ctx.db.get(cycleId);
    if (!cycle || (await ownerIdsFor(ctx, cycle.instanceId)) === null) return null;
    return await cancellationPreviewOf(ctx, cycle);
  },
});

/** What The Engine shows of a cycle. */
function cycleView(cycle: StrategicCycle) {
  const { _id, number, status, configuration, createdAt, approvedAt, startedAt, expectedEndAt, endedAt, review, plannedWithoutReviewAt } = cycle;
  return {
    _id, number, status, cycleDurationDays: configuration.cycleDurationDays, timezone: configuration.timezone, createdAt, approvedAt, startedAt, expectedEndAt, endedAt,
    review, plannedWithoutReviewAt,
  };
}

/** The active cycle and the next iteration of the Project, with whether the next one has a draft waiting or being checked. */
export const current = query({
  args: { instanceId: v.string() },
  handler: async (ctx, { instanceId }) => {
    if ((await ownerIdsFor(ctx, instanceId)) === null) return null;
    const [active, next] = await Promise.all([activeCycleOf(ctx, instanceId), nextIterationOf(ctx, instanceId)]);
    return {
      active: active ? cycleView(active) : null,
      next: next
        ? { ...cycleView(next), hasDraft: (await draftOfCycle(ctx, next._id)) !== null, checking: (await checkingPlanOfCycle(ctx, next._id)) !== null }
        : null,
    };
  },
});

/**
 * The execution of a cycle's approved plan (issue #423): its Planned Contents published, Late publications among
 * them (published after the cycle's end, still counted in it), those still to come, and the Unmet targets.
 */
export const execution = query({
  args: { cycleId: v.id("strategicCycles") },
  handler: async (ctx, { cycleId }): Promise<CycleExecution | null> => {
    const cycle = await ctx.db.get(cycleId);
    if (!cycle || (await ownerIdsFor(ctx, cycle.instanceId)) === null) return null;
    return await cycleExecutionOf(ctx, cycle, Date.now());
  },
});
