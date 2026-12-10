import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel.js";
import { mutation, type MutationCtx } from "./_generated/server.js";
import { familyAssignmentV, newFamilyV, type ClassificationProposal } from "./classification_proposal.js";
import { isActiveFamily } from "./creative_families.js";
import { cleanFamilyName, familySlug, normalizeFamilyName } from "./family_slug.js";
import { awaitsReview, isProposalRun, isSuggestionRun, pendingReviews } from "./family_suggestion.js";
import { ownerIdsFor } from "./instance_ownership.js";
import { isReadableSource } from "./recipe_generation_shared.js";

// Applying a Classification Proposal (ADR-103): the user's review of the waiting proposal, written in one transaction.
// A newer "no suggestion" result does not replace that proposal: it is marked as reviewed on its own.
// What became invalid since the Run is skipped and counted; a malformed review or a colliding new family is refused as a
// whole. "Mark as reviewed" is the same call with an empty review.

const reviewV = v.object({
  // The kept assignments, and the new families redirected to an existing family.
  assignments: v.array(familyAssignmentV),
  // The kept new families, with their name and description as the user edited them.
  newFamilies: v.array(newFamilyV),
});

/**
 * The most families of the Instance read to refuse a new family's name already used (a curated list stays far below).
 * The slug, which is what must stay unique, is always checked through its index, whatever the number of families.
 */
const NAME_CHECK_FAMILY_CAP = 1000;

/** The field of a kept new family the user must change: `newFamilies[index].field`. */
export type NewFamilyFieldError = { code: "invalid_new_family"; index: number; field: "name" | "description"; message: string };

const fieldError = (index: number, field: NewFamilyFieldError["field"], message: string) =>
  new ConvexError<NewFamilyFieldError>({ code: "invalid_new_family", index, field, message });

export type ApplyClassificationResult = {
  /** New families created. */
  created: number;
  /** Sources put in a family. */
  classified: number;
  /** Checked Sources left unclassified because they changed since the Run, and target families no longer active. */
  skipped: { sources: number; families: number };
};

/** What the stored proposal cites: its Sources (only they may be reviewed) and its existing families. */
function proposalCitations(run: Doc<"runs">) {
  const stored: ClassificationProposal | undefined = "classificationProposal" in run ? run.classificationProposal : undefined;
  const proposal = stored?.kind === "proposal" ? stored : { assignments: [], newFamilies: [] };
  return {
    sourceIds: new Set<string>([...proposal.assignments.map((a) => a.sourceId), ...proposal.newFamilies.flatMap((f) => f.sourceIds)]),
    familyIds: new Set<Id<"creativeFamilies">>(proposal.assignments.map((a) => a.familyId)),
  };
}

/** True for a Source the review may still classify: of the Instance, readable and unclassified. */
const isClassifiable = (source: Doc<"sources"> | null, instanceId: string, ownerIds: ReadonlySet<string>): source is Doc<"sources"> =>
  source !== null && source.instanceId === instanceId && ownerIds.has(source.ownerId) && isReadableSource(source) && source.creativeFamilyId === undefined;

type KeptNewFamily = { index: number; name: string; description: string; sourceIds: Id<"sources">[] };

/** Refuses a kept new family whose name is empty or matches a family of the Instance (archived included, as the
 * Library's manual creation does) or another kept new family. Returns the cleaned fields and slug. */
async function checkedNewFamilies(ctx: MutationCtx, instanceId: string, kept: KeptNewFamily[]) {
  const byName = new Map<string, Doc<"creativeFamilies">>();
  if (kept.length > 0) {
    for (const family of await ctx.db.query("creativeFamilies").withIndex("by_instance", (q) => q.eq("instanceId", instanceId)).take(NAME_CHECK_FAMILY_CAP)) {
      byName.set(normalizeFamilyName(family.name), family);
    }
  }
  const taken = new Map<string, number>();
  const checked = [];
  for (const { index, name: rawName, description: rawDescription, sourceIds } of kept) {
    const name = cleanFamilyName(rawName);
    const description = rawDescription.trim();
    const slug = familySlug(name);
    if (slug === "") throw fieldError(index, "name", "The name must contain letters or digits.");
    const clash =
      (await ctx.db.query("creativeFamilies").withIndex("by_instance_slug", (q) => q.eq("instanceId", instanceId).eq("slug", slug)).first()) ??
      byName.get(normalizeFamilyName(name));
    if (clash) {
      throw fieldError(index, "name", isActiveFamily(clash)
        ? `A Creative Family "${clash.name}" already exists: rename this one, or merge it into that family.`
        : `An archived Creative Family "${clash.name}" already uses this name: choose another name.`);
    }
    const other = taken.get(slug);
    if (other !== undefined) throw fieldError(index, "name", `Another new family you keep has the same name (new family ${other + 1}): rename one, or merge them.`);
    taken.set(slug, index);
    if (description === "") throw fieldError(index, "description", "A Creative Family needs a description of its mechanic.");
    checked.push({ name, description, slug, sourceIds });
  }
  return checked;
}

/**
 * Applies the user's review of the waiting Classification Proposal of a Family Suggestion Run, at most once: creates
 * the kept new families that still keep a Source, assigns the checked Sources still classifiable, and marks the batch
 * reviewed. Refused unless the Run holds the waiting proposal, for a malformed review, and for a colliding new family.
 * A pending "no suggestion" Run is only marked as reviewed (an empty review): that writes its own batch and Run only,
 * and leaves an older waiting proposal applicable.
 */
export const applyClassification = mutation({
  args: { runId: v.id("runs"), review: reviewV },
  handler: async (ctx, { runId, review }): Promise<ApplyClassificationResult> => {
    const run = await ctx.db.get(runId);
    if (!isSuggestionRun(run)) throw new Error("Family Suggestion not found");
    const ownerIds = await ownerIdsFor(ctx, run.instanceId);
    if (!ownerIds) throw new Error("Forbidden");
    if (!awaitsReview(run)) throw new Error("This Classification Proposal has already been applied.");
    const pending = await pendingReviews(ctx, run.instanceId);
    const waiting = isProposalRun(run) ? pending.proposal : pending.noSuggestion;
    if (run.status !== "completed" || waiting?._id !== run._id) throw new Error("This Classification Proposal is no longer the waiting one: a newer Family Suggestion replaced it.");
    if (!isProposalRun(run) && (review.assignments.length > 0 || review.newFamilies.length > 0)) {
      throw new Error("This Family Suggestion found no suggestion: it can only be marked as reviewed, with an empty review.");
    }

    // Well formed: every Source one the proposal assigned or put in a new family, cited once; every family of the
    // Instance or of the proposal.
    const citations = proposalCitations(run);
    const cited = new Set<string>();
    for (const sourceId of [...review.assignments.map((a) => a.sourceId), ...review.newFamilies.flatMap((f) => f.sourceIds)]) {
      if (!citations.sourceIds.has(sourceId)) throw new Error(`Source ${sourceId} is not in this Classification Proposal.`);
      if (cited.has(sourceId)) throw new Error(`Source ${sourceId} is cited more than once: keep it in one family only.`);
      cited.add(sourceId);
    }
    const targets = new Map<Id<"creativeFamilies">, Doc<"creativeFamilies"> | null>();
    for (const familyId of new Set(review.assignments.map((a) => a.familyId))) {
      const family = await ctx.db.get(familyId);
      if (family && family.instanceId !== run.instanceId) throw new Error(`Creative Family ${familyId} is not a family of this Project.`);
      if (!family && !citations.familyIds.has(familyId)) throw new Error(`Creative Family ${familyId} is not a family of this Project.`);
      targets.set(familyId, family);
    }

    const sources = new Map<string, Doc<"sources"> | null>();
    for (const sourceId of run.familySuggestion.sourceIds) sources.set(sourceId, await ctx.db.get(sourceId));
    const classifiable = (sourceId: Id<"sources">) => isClassifiable(sources.get(sourceId) ?? null, run.instanceId, ownerIds);

    // Skipped first: what changed since the Run is counted, and only a new family still keeping a valid Source is
    // checked, then created; every check runs before anything is written.
    let skippedSources = 0;
    const assignments = review.assignments.filter(({ sourceId, familyId }) => {
      const family = targets.get(familyId);
      const keep = Boolean(family && isActiveFamily(family)) && classifiable(sourceId);
      if (!keep) skippedSources++;
      return keep;
    });
    const kept: KeptNewFamily[] = [];
    review.newFamilies.forEach((family, index) => {
      const sourceIds = family.sourceIds.filter(classifiable);
      skippedSources += family.sourceIds.length - sourceIds.length;
      if (sourceIds.length > 0) kept.push({ ...family, index, sourceIds });
    });
    const newFamilies = await checkedNewFamilies(ctx, run.instanceId, kept);

    for (const { sourceId, familyId } of assignments) await ctx.db.patch(sourceId, { creativeFamilyId: familyId });
    let classified = assignments.length;
    for (const family of newFamilies) {
      const newId = await ctx.db.insert("creativeFamilies", { instanceId: run.instanceId, slug: family.slug, name: family.name, description: family.description, status: "active" });
      for (const sourceId of family.sourceIds) await ctx.db.patch(sourceId, { creativeFamilyId: newId });
      classified += family.sourceIds.length;
    }

    // The whole batch is reviewed, unchecked Sources included, so the next suggestion starts with others.
    const now = Date.now();
    for (const [sourceId, source] of sources) {
      if (source) await ctx.db.patch(sourceId as Id<"sources">, { lastClassificationReviewedAt: now });
    }
    await ctx.db.patch(run._id, { reviewedAt: now, updatedAt: now });
    const skippedFamilies = [...targets.values()].filter((family) => !family || !isActiveFamily(family)).length;
    return { created: newFamilies.length, classified, skipped: { sources: skippedSources, families: skippedFamilies } };
  },
});
