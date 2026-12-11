import { ConvexError, v } from "convex/values";
import { usableTargets } from "@opengroow/protocol/strategic-configuration";
import { internal } from "./_generated/api.js";
import type { Doc, Id } from "./_generated/dataModel.js";
import { internalMutation, mutation, query, type MutationCtx } from "./_generated/server.js";
import { hasRunInFlight, planningOptionsOf } from "./content_planning_jobs.js";
import { CONTENT_PLANNING_JOB_TYPE, runtimeOf } from "./content_planning_shared.js";
import { ownerIdFor, ownerIdsFor } from "./instance_ownership.js";
import { chosenJobOf, strategicConfigurationFor } from "./marketing_loop_jobs.js";
import { contentsOf } from "./content_plan_review.js";
import { activeCycleOf, draftOfCycle, nextIterationOf, openPreparation, refreshSnapshot, userNoteOf, type StrategicCycle } from "./strategic_cycle_records.js";
import { assertNewRunAllowed } from "./template_runnable.js";

// The lifecycle of a Strategic Cycle (ADR-108, issue #416): "Prepare next cycle" opens a preparation and runs
// Content Planning for it; approval (content_plan_decision.ts) activates it; closure at its end is scheduled at
// approval, with a cron as safety net, and is idempotent. Deterministic backend logic: no Agent, no Job of its own.

/** How many due cycles one safety-net pass closes; the next pass takes the rest. */
const CLOSE_BATCH = 100;

/** Queues a Run Now of the Content Planning Job, as the Jobs page does; its tick plans the preparing cycle. */
async function queuePlanning(ctx: MutationCtx, job: Doc<"jobs">, now: number): Promise<void> {
  await ctx.db.patch(job._id, {
    nextRunAt: now,
    runNowAt: now,
    runtime: { ...runtimeOf(job), runNowRequestedAt: now, runNowRestorePaused: job.state === "paused" },
    updatedAt: now,
  });
  await ctx.scheduler.runAfter(0, internal.content_planning_jobs.tick, {});
}

/**
 * Prepare next cycle (also "Generate your first content plan"): opens the preparation of the Project's next cycle
 * and runs Content Planning for it. Idempotent while the preparation already has a draft or a Run in flight;
 * refused when the next cycle is already approved.
 */
export const prepare = mutation({
  args: { instanceId: v.string() },
  handler: async (ctx, { instanceId }): Promise<{ cycleId: Id<"strategicCycles">; number: number }> => {
    const ownerId = await ownerIdFor(ctx, instanceId);
    const job = await chosenJobOf(ctx, instanceId, CONTENT_PLANNING_JOB_TYPE);
    if (!job) throw new ConvexError("No Content Planning Job: activate an Agent that plans content (the Strategy Agent) first.");
    const next = await nextIterationOf(ctx, instanceId);
    if (next?.status === "scheduled") throw new ConvexError(`Cycle #${next.number} is already approved and starts when the active cycle ends.`);
    if (next && ((await draftOfCycle(ctx, next._id)) !== null || (await hasRunInFlight(ctx, job)))) return { cycleId: next._id, number: next.number };
    if (!next) {
      const { usable } = usableTargets((await strategicConfigurationFor(ctx, instanceId)).productionTargets, await planningOptionsOf(ctx, instanceId));
      if (usable.length === 0) throw new ConvexError("Set at least one production target in the strategic configuration before preparing a cycle.");
    }
    await assertNewRunAllowed(ctx, instanceId, job.templateId);
    const now = Date.now();
    // A preparation planned again (after a Reject) plans with the configuration as it is now (issue #418).
    if (next) await refreshSnapshot(ctx, next);
    const cycle = next ?? (await openPreparation(ctx, instanceId, ownerId, now));
    await queuePlanning(ctx, job, now);
    return { cycleId: cycle._id, number: cycle.number };
  },
});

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
    const job = await chosenJobOf(ctx, plan.instanceId, CONTENT_PLANNING_JOB_TYPE);
    if (!job) throw new ConvexError("No Content Planning Job: activate an Agent that plans content (the Strategy Agent) first.");
    await assertNewRunAllowed(ctx, plan.instanceId, job.templateId);

    const now = Date.now();
    for (const content of await contentsOf(ctx, plan._id)) {
      if (content.status === "proposed") await ctx.db.patch(content._id, { status: "rejected" });
    }
    await ctx.db.patch(plan._id, { status: "superseded", supersededAt: now, ...(userNote ? { userNote } : {}) });
    await refreshSnapshot(ctx, cycle);
    await queuePlanning(ctx, job, now);
    return { cycleId: cycle._id, number: cycle.number };
  },
});

/** Ends an active cycle whose end has come and starts the cycle scheduled after it. Stops nothing else. */
async function closeCycle(ctx: MutationCtx, cycle: StrategicCycle, now: number): Promise<void> {
  if (cycle.status !== "active" || cycle.expectedEndAt === undefined || now < cycle.expectedEndAt) return;
  await ctx.db.patch(cycle._id, { status: "closed", endedAt: cycle.expectedEndAt });
  const scheduled = await ctx.db
    .query("strategicCycles")
    .withIndex("by_instance_status", (q) => q.eq("instanceId", cycle.instanceId).eq("status", "scheduled"))
    .first();
  if (scheduled) await ctx.db.patch(scheduled._id, { status: "active" });
}

/** Scheduled at approval for the cycle's end. Idempotent: a cycle that is not active, or not yet due, is left as it is. */
export const close = internalMutation({
  args: { cycleId: v.id("strategicCycles") },
  handler: async (ctx, { cycleId }) => {
    const cycle = await ctx.db.get(cycleId);
    if (cycle) await closeCycle(ctx, cycle, Date.now());
  },
});

/** The safety net of closure (cron): every active cycle whose end has passed is closed. */
export const tick = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const due = await ctx.db
      .query("strategicCycles")
      .withIndex("by_status_expectedEndAt", (q) => q.eq("status", "active").lte("expectedEndAt", now))
      .take(CLOSE_BATCH);
    for (const cycle of due) await closeCycle(ctx, cycle, now);
  },
});

/** What The Engine shows of a cycle. */
function cycleView(cycle: StrategicCycle) {
  const { _id, number, status, configuration, createdAt, approvedAt, startedAt, expectedEndAt, endedAt } = cycle;
  return { _id, number, status, cycleDurationDays: configuration.cycleDurationDays, timezone: configuration.timezone, createdAt, approvedAt, startedAt, expectedEndAt, endedAt };
}

/** The active cycle and the next iteration of the Project, with whether the next one has a draft waiting. */
export const current = query({
  args: { instanceId: v.string() },
  handler: async (ctx, { instanceId }) => {
    if ((await ownerIdsFor(ctx, instanceId)) === null) return null;
    const [active, next] = await Promise.all([activeCycleOf(ctx, instanceId), nextIterationOf(ctx, instanceId)]);
    return {
      active: active ? cycleView(active) : null,
      next: next ? { ...cycleView(next), hasDraft: (await draftOfCycle(ctx, next._id)) !== null } : null,
    };
  },
});
