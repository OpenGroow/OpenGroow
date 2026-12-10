import { v } from "convex/values";
import { query, type QueryCtx } from "./_generated/server.js";
import type { Id } from "./_generated/dataModel.js";
import { readOwnerId } from "./instance_ownership.js";
import { isSuggestionRun, latestCompletedSuggestion, MAX_FAMILY_SUGGESTION_TRIES } from "./family_suggestion.js";
import { IN_FLIGHT_STATUSES } from "./recipe_generation_shared.js";

// What the Unclassified Sources page shows of the Family Suggestion (ADR-103): a suggestion running, and the proposal
// waiting for the user's review. Both can be there at once: a newer suggestion replaces the waiting proposal only
// once it completes.

export type FamilySuggestionStatus = {
  running: { runId: Id<"runs">; sourceCount: number } | null;
  waiting: { runId: Id<"runs">; sourceCount: number; completedAt: number } | null;
};

/** The Instance's Family Suggestion try in flight, or null. One bounded read per try number and status. */
async function suggestionInFlight(ctx: QueryCtx, instanceId: string) {
  for (let tryCount = 1; tryCount <= MAX_FAMILY_SUGGESTION_TRIES; tryCount++) {
    for (const status of IN_FLIGHT_STATUSES) {
      const run = await ctx.db
        .query("runs")
        .withIndex("by_instance_suggestion_try_status_completed", (q) => q.eq("instanceId", instanceId).eq("familySuggestion.tryCount", tryCount).eq("status", status))
        .first();
      if (isSuggestionRun(run)) return run;
    }
  }
  return null;
}

/** The Project's Family Suggestion state, or null for a user who does not own it. */
export const get = query({
  args: { instanceId: v.string() },
  handler: async (ctx, args): Promise<FamilySuggestionStatus | null> => {
    if ((await readOwnerId(ctx, args.instanceId)) === null) return null;
    const inFlight = await suggestionInFlight(ctx, args.instanceId);
    const latest = await latestCompletedSuggestion(ctx, args.instanceId);
    const waiting = latest && !("reviewedAt" in latest && latest.reviewedAt !== undefined) ? latest : null;
    return {
      running: inFlight ? { runId: inFlight._id, sourceCount: inFlight.familySuggestion.sourceIds.length } : null,
      waiting: waiting ? { runId: waiting._id, sourceCount: waiting.familySuggestion.sourceIds.length, completedAt: waiting.completedAt ?? waiting.updatedAt } : null,
    };
  },
});
