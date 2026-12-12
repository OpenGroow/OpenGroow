import type { Doc, Id } from "./_generated/dataModel.js";
import type { QueryCtx } from "./_generated/server.js";

// A read of the plan of a Strategic Cycle, in a module of its own: the readers of cycles (the Strategic Review's
// Cycle Report among them) must not import the cancellation, which reaches the Run functions and so the Jobs.

/** Publications read per Mission, one per Publish target: the one bound of every cycle reader, so none counts fewer than another. */
export const PUBLICATIONS_PER_MISSION = 100;

/** The plan an approved cycle carries out, cancelled or not. */
export async function executedPlanOf(ctx: QueryCtx, cycleId: Id<"strategicCycles">): Promise<Doc<"contentPlans"> | null> {
  const approved = await ctx.db.query("contentPlans").withIndex("by_cycle_status", (q) => q.eq("strategicCycleId", cycleId).eq("status", "approved")).first();
  return approved ?? (await ctx.db.query("contentPlans").withIndex("by_cycle_status", (q) => q.eq("strategicCycleId", cycleId).eq("status", "cancelled")).first());
}
