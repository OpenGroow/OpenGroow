import { v } from "convex/values";
import type { Id } from "./_generated/dataModel.js";
import { internalMutation, internalQuery, type QueryCtx } from "./_generated/server.js";
import { isSameContent } from "@opengroow/agent-templates/recipe-changes";
import { latestVersion, ownedRecipe } from "./production_recipe_reads.js";
import { appendVersion, requireCustom, versionContent } from "./production_recipes.js";
import { recipeName } from "./production_recipe_rules.js";
import { technicalRecipeV } from "./schema.js";
import { appendRecord } from "./recipe_validation.js";
import { isProductionTarget, pinnedStartingRecipe } from "./starting_recipe.js";

// Modify with AI (ADR-104, #399): a Recipe Proposal of a Modify is saved on the recipe it modifies, in one transaction.
// `recipe_generation_node.saveModification` validates the edited content locally first, then calls `insertModification`.

const DELETED = "The recipe to modify was deleted since the generation started";

/** The Run of a Modify proposal not saved yet, with its Starting Recipe pin; throws otherwise. */
async function requireOpenModification(ctx: QueryCtx, instanceId: string, runId: Id<"runs">) {
  const run = await ctx.db.get(runId);
  if (!run || run.instanceId !== instanceId || !("recipeGeneration" in run) || !run.recipeGeneration) throw new Error("Recipe Proposal not found");
  if (!run.recipeProposal || typeof run.recipeProposal !== "object" || !("proposal" in run.recipeProposal)) throw new Error("This generation holds no Recipe Proposal");
  const pin = run.recipeGeneration.startingRecipe;
  if (pin.use !== "modify") throw new Error("This Recipe Proposal is not a modification: save it as a new recipe");
  if (run.recipeId) throw new Error("This Recipe Proposal was already saved");
  return { run, pin };
}

/** What saving a modification validates against: the recipe's target and the content of the pinned version. */
export const modificationTarget = internalQuery({
  args: { instanceId: v.string(), proposalRunId: v.id("runs") },
  handler: async (ctx, args) => {
    const { pin } = await requireOpenModification(ctx, args.instanceId, args.proposalRunId);
    const starting = await pinnedStartingRecipe(ctx, pin);
    if (!starting) throw new Error(DELETED);
    const { recipe, version } = starting;
    return {
      instanceId: recipe.instanceId,
      templateId: recipe.templateId,
      missionType: recipe.missionType,
      production: await isProductionTarget(ctx, recipe),
      pinned: versionContent(version),
    };
  },
});

/**
 * Saves a Modify proposal in one transaction (ADR-104): refused unless the recipe's latest version, name and
 * description are still the pinned ones; then writes the name and description when they changed, appends a Version
 * (with its `accepted` record when validated) only when the content changed, and ties the Run to the recipe.
 * Returns the new version number, or null when only the name or the description changed.
 */
export const insertModification = internalMutation({
  args: {
    instanceId: v.string(),
    proposalRunId: v.id("runs"),
    name: v.string(),
    description: v.string(),
    technicalRecipe: v.optional(technicalRecipeV),
    instructions: v.string(),
    constraints: v.array(v.string()),
    /** The validation fingerprint of a changed Technical Recipe, for a Mission type produced through an MCP. */
    fingerprint: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<number | null> => {
    // The calling action has checked ownership (`authorize`).
    const { run, pin } = await requireOpenModification(ctx, args.instanceId, args.proposalRunId);
    const recipe = await ownedRecipe(ctx, args.instanceId, pin.recipeId);
    if (!recipe) throw new Error(DELETED);
    requireCustom(recipe, "edited");
    const latest = await latestVersion(ctx, recipe._id);
    if (!latest || latest._id !== pin.versionId || recipe.name !== pin.name || recipe.description !== pin.description) {
      throw new Error("The recipe changed since the generation started: it has a newer version, name or description. Start a new modification from its current state.");
    }
    const name = recipeName(args.name);
    const description = args.description.trim();
    if (name !== recipe.name || description !== recipe.description) await ctx.db.patch(recipe._id, { name, description });
    const content = versionContent(args);
    let version: number | null = null;
    if (!isSameContent(latest, content)) {
      version = await appendVersion(ctx, recipe, content);
      if (args.fingerprint !== undefined) await appendRecord(ctx, recipe, { version, status: "accepted", fingerprint: args.fingerprint });
    }
    await ctx.db.patch(run._id, { recipeId: recipe._id });
    return version;
  },
});
