import { cycleEndAt, nextLocalMidnight } from "@opengroow/protocol/strategic-cycle";
import type { Doc, Id } from "./_generated/dataModel.js";
import type { MutationCtx, QueryCtx } from "./_generated/server.js";
import { strategicConfigurationFor } from "./marketing_loop_jobs.js";
import { projectTimezoneOf } from "./project_timezone.js";

// The records of the Strategic Cycles of a Project (ADR-108): reading the active cycle and the next iteration,
// opening a preparation with its Configuration snapshot, and the boundaries fixed at approval. No Convex function
// here: the lifecycle entry points are in strategic_cycles.ts, the approval in content_plan_decision.ts.

export type StrategicCycle = Doc<"strategicCycles">;

async function cycleWithStatus(ctx: QueryCtx, instanceId: string, status: StrategicCycle["status"]): Promise<StrategicCycle | null> {
  return await ctx.db.query("strategicCycles").withIndex("by_instance_status", (q) => q.eq("instanceId", instanceId).eq("status", status)).first();
}

export const activeCycleOf = (ctx: QueryCtx, instanceId: string) => cycleWithStatus(ctx, instanceId, "active");

/** The next iteration of the Project: the cycle being prepared, or the one approved to follow the active cycle. */
export async function nextIterationOf(ctx: QueryCtx, instanceId: string): Promise<StrategicCycle | null> {
  return (await cycleWithStatus(ctx, instanceId, "preparing")) ?? (await cycleWithStatus(ctx, instanceId, "scheduled"));
}

/** The draft Content Plan of a cycle, if any. */
export async function draftOfCycle(ctx: QueryCtx, cycleId: Id<"strategicCycles">): Promise<Doc<"contentPlans"> | null> {
  return await ctx.db.query("contentPlans").withIndex("by_cycle_status", (q) => q.eq("strategicCycleId", cycleId).eq("status", "draft")).first();
}

/** Opens the preparation of the Project's next cycle, numbered after its latest one, with the Configuration snapshot. */
export async function openPreparation(ctx: MutationCtx, instanceId: string, ownerId: string, now: number): Promise<StrategicCycle> {
  const latest = await ctx.db.query("strategicCycles").withIndex("by_instance_number", (q) => q.eq("instanceId", instanceId)).order("desc").first();
  const { cycleDurationDays, observationDays, productionTargets } = await strategicConfigurationFor(ctx, instanceId);
  const id = await ctx.db.insert("strategicCycles", {
    ownerId,
    instanceId,
    number: (latest?.number ?? 0) + 1,
    status: "preparing",
    configuration: { cycleDurationDays, observationDays, productionTargets, timezone: await projectTimezoneOf(ctx, instanceId) },
    createdAt: now,
  });
  return (await ctx.db.get(id))!;
}

/**
 * The status and boundaries a preparing cycle takes when its plan is approved at `now`: with an active cycle it is
 * `scheduled` from that cycle's end, otherwise `active` from the next local midnight. Either way it gets its whole
 * duration in local days; time spent before approval consumes nothing.
 */
export async function approvalBoundaries(
  ctx: QueryCtx,
  cycle: StrategicCycle,
  now: number,
): Promise<{ status: "active" | "scheduled"; startedAt: number; expectedEndAt: number }> {
  const { cycleDurationDays, timezone } = cycle.configuration;
  const active = await activeCycleOf(ctx, cycle.instanceId);
  const startedAt = active?.expectedEndAt ?? nextLocalMidnight(now, timezone);
  return { status: active ? "scheduled" : "active", startedAt, expectedEndAt: cycleEndAt(startedAt, cycleDurationDays, timezone) };
}
