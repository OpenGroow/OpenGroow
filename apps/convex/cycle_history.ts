import type { QueryCtx } from "./_generated/server.js";
import type { Doc } from "./_generated/dataModel.js";

/**
 * Cycle history is protected (ADR-108): the deletions that would destroy it are refused, each with a reason the
 * dashboard shows as is (thrown as a `ConvexError`).
 */

/** Why a Mission cannot be deleted, or null: a Mission of a Strategic Cycle is never deleted. */
export async function missionDeletionRefusal(ctx: QueryCtx, mission: Doc<"missions">): Promise<string | null> {
  if (mission.strategicCycleId === undefined) return null;
  const cycle = await ctx.db.get(mission.strategicCycleId);
  // How to redo it instead; nothing of a cancelled cycle restarts.
  const restart = cycle && cycle.status !== "cancelled" ? " To produce it again, retry it from the Mission page." : "";
  return `This Mission belongs to Strategic Cycle${cycle ? ` #${cycle.number}` : ""}: its history is kept, so it cannot be deleted.${restart}`;
}

/**
 * Why an Agent cannot be deleted, or null. Deleting an Agent deletes its Missions and Runs: refused while it produced
 * a Mission of a Strategic Cycle, or a Run that a Content Plan or a Strategic Review references. It can be deactivated.
 */
export async function agentDeletionRefusal(ctx: QueryCtx, instanceId: string, templateId: string): Promise<string | null> {
  for await (const mission of ctx.db.query("missions").withIndex("by_instance_template", (q) => q.eq("instanceId", instanceId).eq("templateId", templateId))) {
    if (mission.strategicCycleId !== undefined) {
      return "This Agent produced Missions of a Strategic Cycle: its history is kept, so it cannot be deleted. Deactivate it instead.";
    }
  }
  // A Project has a few plans and Reviews per cycle: fewer rows than the Agent's Runs.
  const referencedRuns = [
    ctx.db.query("contentPlans").withIndex("by_instance_run", (q) => q.eq("instanceId", instanceId)),
    ctx.db.query("strategicReviews").withIndex("by_instance_run", (q) => q.eq("instanceId", instanceId)),
  ];
  for (const rows of referencedRuns) {
    for await (const row of rows) {
      if ((await ctx.db.get(row.runId))?.templateId === templateId) {
        return "This Agent's Runs produced a Content Plan or a Strategic Review: its history is kept, so it cannot be deleted. Deactivate it instead.";
      }
    }
  }
  return null;
}
