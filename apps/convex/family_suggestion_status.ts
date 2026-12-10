import { v } from "convex/values";
import { query, type QueryCtx } from "./_generated/server.js";
import type { Doc, Id } from "./_generated/dataModel.js";
import { readOwnerId } from "./instance_ownership.js";
import { isSuggestionRun, latestCompletedSuggestion, MAX_FAMILY_SUGGESTION_TRIES } from "./family_suggestion.js";
import { IN_FLIGHT_STATUSES } from "./recipe_generation_shared.js";
import { FAMILY_LIST_CAP, isActiveFamily } from "./creative_families.js";
import { sourceListItem, type SourceListItem } from "./source_exploration.js";

// What the dashboard shows of the Family Suggestion (ADR-103): on the Unclassified Sources page, a suggestion running
// and the proposal waiting for the user's review (both can be there at once: a newer suggestion replaces the waiting
// proposal only once it completes); on the review page, the waiting proposal itself.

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

/** The waiting Classification Proposal as the review page shows it. */
export type WaitingProposal = {
  runId: Id<"runs">;
  completedAt: number;
  rationale: string | null;
  /** Empty for a "no suggestion" result. */
  assignments: { sourceId: Id<"sources">; familyId: Id<"creativeFamilies"> }[];
  newFamilies: { name: string; description: string; sourceIds: Id<"sources">[] }[];
  /** The Sources the proposal cites that still exist, with their thumbnail. */
  sources: SourceListItem[];
  /** Sources of the batch the Agent left out of the proposal. */
  unproposedCount: number;
  /** The Project's active families: where a Source can be moved, or a new family merged. */
  families: { _id: Id<"creativeFamilies">; name: string; description: string }[];
};

/** The waiting Classification Proposal with its Sources and the active families; null when none waits or for a stranger. */
export const proposal = query({
  args: { instanceId: v.string() },
  handler: async (ctx, args): Promise<WaitingProposal | null> => {
    if ((await readOwnerId(ctx, args.instanceId)) === null) return null;
    const run = await latestCompletedSuggestion(ctx, args.instanceId);
    if (!run || ("reviewedAt" in run && run.reviewedAt !== undefined)) return null;
    const stored = "classificationProposal" in run ? run.classificationProposal : undefined;
    const assignments = stored?.kind === "proposal" ? stored.assignments : [];
    const newFamilies = stored?.kind === "proposal" ? stored.newFamilies : [];
    const cited = [...assignments.map((a) => a.sourceId), ...newFamilies.flatMap((f) => f.sourceIds)];
    const documents = await Promise.all(cited.map((id) => ctx.db.get(id)));
    const present = documents.filter((source): source is Doc<"sources"> => source !== null && source.instanceId === args.instanceId);
    const families = await ctx.db.query("creativeFamilies").withIndex("by_instance", (q) => q.eq("instanceId", args.instanceId)).take(FAMILY_LIST_CAP);
    return {
      runId: run._id,
      completedAt: run.completedAt ?? run.updatedAt,
      rationale: stored?.rationale ?? null,
      assignments,
      newFamilies,
      sources: await Promise.all(present.map((source) => sourceListItem(ctx, source))),
      unproposedCount: run.familySuggestion.sourceIds.length - new Set(cited).size,
      families: families.filter(isActiveFamily).map((family) => ({ _id: family._id, name: family.name, description: family.description })),
    };
  },
});
