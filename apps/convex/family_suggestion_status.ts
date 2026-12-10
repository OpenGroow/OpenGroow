import { v } from "convex/values";
import { query, type QueryCtx } from "./_generated/server.js";
import type { Doc, Id } from "./_generated/dataModel.js";
import { readOwnerId } from "./instance_ownership.js";
import { isSuggestionRun, MAX_FAMILY_SUGGESTION_TRIES, pendingReviews } from "./family_suggestion.js";
import { IN_FLIGHT_STATUSES } from "./recipe_generation_shared.js";
import { activeFamilies } from "./creative_families.js";
import type { FamilyAssignment, NewFamily } from "./classification_proposal.js";
import { sourceListItem, type SourceListItem } from "./source_exploration.js";

// What the dashboard shows of the Family Suggestion (ADR-103): on the Unclassified Sources page, a suggestion running
// and the proposal waiting for the user's review (both can be there at once: a newer suggestion replaces the waiting
// proposal only once it completes with a real proposal); on the review page, the waiting proposal itself. A newer
// "no suggestion" result leaves the waiting proposal in place and is shown beside it, to be marked as reviewed alone.

type ReviewItem = { runId: Id<"runs">; sourceCount: number; completedAt: number };

export type FamilySuggestionStatus = {
  running: { runId: Id<"runs">; sourceCount: number } | null;
  /** What the review page leads with: the waiting proposal, else a pending "no suggestion" result. */
  waiting: ReviewItem | null;
  /** A pending "no suggestion" result newer than the waiting proposal; null when none, or when it is `waiting` itself. */
  pendingNoSuggestion: ReviewItem | null;
};

/** The review page's main Run (the waiting proposal, else the pending "no suggestion") and the one shown beside it. */
async function reviewRuns(ctx: QueryCtx, instanceId: string) {
  const { proposal, noSuggestion } = await pendingReviews(ctx, instanceId);
  return proposal ? { main: proposal, beside: noSuggestion } : { main: noSuggestion, beside: null };
}

const reviewItem = (run: Doc<"runs"> & { familySuggestion: { sourceIds: Id<"sources">[] } }): ReviewItem => ({
  runId: run._id,
  sourceCount: run.familySuggestion.sourceIds.length,
  completedAt: run.completedAt ?? run.updatedAt,
});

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
    const { main, beside } = await reviewRuns(ctx, args.instanceId);
    return {
      running: inFlight ? { runId: inFlight._id, sourceCount: inFlight.familySuggestion.sourceIds.length } : null,
      waiting: main ? reviewItem(main) : null,
      pendingNoSuggestion: beside ? reviewItem(beside) : null,
    };
  },
});

/** The waiting Classification Proposal as the review page shows it. */
export type WaitingProposal = {
  runId: Id<"runs">;
  completedAt: number;
  rationale: string | null;
  /** Empty for a "no suggestion" result. */
  assignments: FamilyAssignment[];
  newFamilies: NewFamily[];
  /** The Sources the proposal cites that still exist, with their thumbnail. */
  sources: SourceListItem[];
  /** Sources of the batch the Agent left out of the proposal. */
  unproposedCount: number;
  /** The Project's active families: where a Source can be moved, or a new family merged. */
  families: { _id: Id<"creativeFamilies">; name: string; description: string }[];
  /** A "no suggestion" result newer than this proposal, marked as reviewed on its own; null when none. */
  pendingNoSuggestion: (ReviewItem & { rationale: string | null }) | null;
};

/** The waiting Classification Proposal (else a pending "no suggestion") with its Sources and the active families, and a
 * newer pending "no suggestion" beside it; null when nothing waits or for a stranger. */
export const proposal = query({
  args: { instanceId: v.string() },
  handler: async (ctx, args): Promise<WaitingProposal | null> => {
    if ((await readOwnerId(ctx, args.instanceId)) === null) return null;
    const { main: run, beside } = await reviewRuns(ctx, args.instanceId);
    if (!run) return null;
    const stored = "classificationProposal" in run ? run.classificationProposal : undefined;
    const assignments = stored?.kind === "proposal" ? stored.assignments : [];
    const newFamilies = stored?.kind === "proposal" ? stored.newFamilies : [];
    const cited = [...assignments.map((a) => a.sourceId), ...newFamilies.flatMap((f) => f.sourceIds)];
    const documents = await Promise.all(cited.map((id) => ctx.db.get(id)));
    const present = documents.filter((source): source is Doc<"sources"> => source !== null && source.instanceId === args.instanceId);
    const families = await activeFamilies(ctx, args.instanceId);
    return {
      runId: run._id,
      completedAt: run.completedAt ?? run.updatedAt,
      rationale: stored?.rationale ?? null,
      assignments,
      newFamilies,
      sources: await Promise.all(present.map((source) => sourceListItem(ctx, source))),
      unproposedCount: run.familySuggestion.sourceIds.length - new Set(cited).size,
      families: families.map((family) => ({ _id: family._id, name: family.name, description: family.description })),
      pendingNoSuggestion: beside ? { ...reviewItem(beside), rationale: ("classificationProposal" in beside ? beside.classificationProposal?.rationale : undefined) ?? null } : null,
    };
  },
});
