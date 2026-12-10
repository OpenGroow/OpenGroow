import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel.js";
import { mutation, type MutationCtx } from "./_generated/server.js";
import { isActiveFamily } from "./creative_families.js";
import { cleanFamilyName, familySlug, normalizeFamilyName } from "./family_slug.js";
import { isSuggestionRun, latestCompletedSuggestion } from "./family_suggestion.js";
import { ownerIdsFor } from "./instance_ownership.js";
import { isReadableSource } from "./recipe_generation_shared.js";

// Applying a Classification Proposal (ADR-103): the user's review of the waiting proposal, written in one transaction.
// What became invalid since the Run is skipped and counted; a malformed review or a colliding new family is refused as a
// whole. "Mark as reviewed" is the same call with an empty review.

const reviewV = v.object({
  // The kept assignments, and the new families redirected to an existing family.
  assignments: v.array(v.object({ sourceId: v.id("sources"), familyId: v.id("creativeFamilies") })),
  // The kept new families, with their name and description as the user edited them.
  newFamilies: v.array(v.object({ name: v.string(), description: v.string(), sourceIds: v.array(v.id("sources")) })),
});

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

/** The proposal's cited families: one deleted since the Run is skipped, not refused. */
function proposedFamilyIds(run: Doc<"runs">): Set<Id<"creativeFamilies">> {
  const proposal = "classificationProposal" in run ? run.classificationProposal : undefined;
  return new Set(proposal?.kind === "proposal" ? proposal.assignments.map((a) => a.familyId) : []);
}

/** True for a Source the review may still classify: of the Instance, readable and unclassified. */
const isClassifiable = (source: Doc<"sources"> | null, instanceId: string, ownerIds: ReadonlySet<string>): source is Doc<"sources"> =>
  source !== null && source.instanceId === instanceId && ownerIds.has(source.ownerId) && isReadableSource(source) && source.creativeFamilyId === undefined;

/** Refuses a kept new family whose name is empty or matches a family of the Instance (archived included, as the
 * Library's manual creation does) or another kept new family. Returns the cleaned fields and slug. */
async function checkedNewFamilies(ctx: MutationCtx, instanceId: string, kept: { index: number; name: string; description: string; sourceIds: Id<"sources">[] }[]) {
  const existing = new Map<string, Doc<"creativeFamilies">>();
  for await (const family of ctx.db.query("creativeFamilies").withIndex("by_instance", (q) => q.eq("instanceId", instanceId))) {
    existing.set(family.slug, family);
    existing.set(`name:${normalizeFamilyName(family.name)}`, family);
  }
  const taken = new Map<string, number>();
  return kept.map(({ index, name: rawName, description: rawDescription, sourceIds }) => {
    const name = cleanFamilyName(rawName);
    const description = rawDescription.trim();
    const slug = familySlug(name);
    if (slug === "") throw fieldError(index, "name", "The name must contain letters or digits.");
    const clash = existing.get(slug) ?? existing.get(`name:${normalizeFamilyName(name)}`);
    if (clash) {
      throw fieldError(index, "name", isActiveFamily(clash)
        ? `A Creative Family "${clash.name}" already exists: rename this one, or merge it into that family.`
        : `An archived Creative Family "${clash.name}" already uses this name: choose another name.`);
    }
    const other = taken.get(slug);
    if (other !== undefined) throw fieldError(index, "name", `Another new family you keep has the same name (new family ${other + 1}): rename one, or merge them.`);
    taken.set(slug, index);
    if (description === "") throw fieldError(index, "description", "A Creative Family needs a description of its mechanic.");
    return { name, description, slug, sourceIds };
  });
}

/**
 * Applies the user's review of the waiting Classification Proposal of a Family Suggestion Run, at most once: creates
 * the kept new families that still keep a Source, assigns the checked Sources still classifiable, and marks the batch
 * reviewed. Refused unless the Run holds the waiting proposal, for a malformed review, and for a colliding new family.
 */
export const applyClassification = mutation({
  args: { runId: v.id("runs"), review: reviewV },
  handler: async (ctx, { runId, review }): Promise<ApplyClassificationResult> => {
    const run = await ctx.db.get(runId);
    if (!isSuggestionRun(run)) throw new Error("Family Suggestion not found");
    const ownerIds = await ownerIdsFor(ctx, run.instanceId);
    if (!ownerIds) throw new Error("Forbidden");
    if ("reviewedAt" in run && run.reviewedAt !== undefined) throw new Error("This Classification Proposal has already been applied.");
    const waiting = await latestCompletedSuggestion(ctx, run.instanceId);
    if (run.status !== "completed" || waiting?._id !== run._id) throw new Error("This Classification Proposal is no longer the waiting one: a newer Family Suggestion replaced it.");

    // Well formed: every Source of the batch, cited once; every family of the Instance or of the proposal.
    const batch = new Set<string>(run.familySuggestion.sourceIds);
    const cited = new Set<string>();
    for (const sourceId of [...review.assignments.map((a) => a.sourceId), ...review.newFamilies.flatMap((f) => f.sourceIds)]) {
      if (!batch.has(sourceId)) throw new Error(`Source ${sourceId} is not in this Classification Proposal.`);
      if (cited.has(sourceId)) throw new Error(`Source ${sourceId} is cited more than once: keep it in one family only.`);
      cited.add(sourceId);
    }
    const proposedFamilies = proposedFamilyIds(run);
    const targets = new Map<Id<"creativeFamilies">, Doc<"creativeFamilies"> | null>();
    for (const familyId of new Set(review.assignments.map((a) => a.familyId))) {
      const family = await ctx.db.get(familyId);
      if (family && family.instanceId !== run.instanceId) throw new Error(`Creative Family ${familyId} is not a family of this Project.`);
      if (!family && !proposedFamilies.has(familyId)) throw new Error(`Creative Family ${familyId} is not a family of this Project.`);
      targets.set(familyId, family);
    }

    // Kept new families: only those the user left a Source in; their names are checked before anything is written.
    const kept = review.newFamilies.map((family, index) => ({ ...family, index })).filter((family) => family.sourceIds.length > 0);
    const newFamilies = await checkedNewFamilies(ctx, run.instanceId, kept);

    const sources = new Map<string, Doc<"sources"> | null>();
    for (const sourceId of run.familySuggestion.sourceIds) sources.set(sourceId, await ctx.db.get(sourceId));
    const classifiable = (sourceId: Id<"sources">) => isClassifiable(sources.get(sourceId) ?? null, run.instanceId, ownerIds);

    let classified = 0;
    let skippedSources = 0;
    for (const { sourceId, familyId } of review.assignments) {
      const family = targets.get(familyId);
      if (!family || !isActiveFamily(family) || !classifiable(sourceId)) {
        skippedSources++;
        continue;
      }
      await ctx.db.patch(sourceId, { creativeFamilyId: familyId });
      classified++;
    }
    let created = 0;
    for (const family of newFamilies) {
      const sourceIds = family.sourceIds.filter(classifiable);
      skippedSources += family.sourceIds.length - sourceIds.length;
      if (sourceIds.length === 0) continue;
      const newId = await ctx.db.insert("creativeFamilies", { instanceId: run.instanceId, slug: family.slug, name: family.name, description: family.description, status: "active" });
      created++;
      for (const sourceId of sourceIds) await ctx.db.patch(sourceId, { creativeFamilyId: newId });
      classified += sourceIds.length;
    }

    // The whole batch is reviewed, unchecked Sources included, so the next suggestion starts with others.
    const now = Date.now();
    for (const [sourceId, source] of sources) {
      if (source) await ctx.db.patch(sourceId as Id<"sources">, { lastClassificationReviewedAt: now });
    }
    await ctx.db.patch(run._id, { reviewedAt: now, updatedAt: now });
    const skippedFamilies = [...targets.values()].filter((family) => !family || !isActiveFamily(family)).length;
    return { created, classified, skipped: { sources: skippedSources, families: skippedFamilies } };
  },
});
