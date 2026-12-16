import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server.js";
import { ownerIdFor } from "./instance_ownership.js";
import { ownedRecipe } from "./production_recipe_reads.js";
import { appendVersion, requireCustom, requireOpenProposal, requireOwnedRecipe, requireValidTarget, versionContent } from "./production_recipes.js";
import { recipeName } from "./production_recipe_rules.js";
import { technicalRecipeV } from "./schema.js";

// The reads and writes behind saving a Custom Recipe of a Mission type produced through an MCP. The check of its
// Technical Recipe against the tool schema runs first, in `recipe_save_node` (ADR-110); no verdict is stored.

/** Throws unless the caller owns the Project (and the recipe, when one is named). */
export const authorize = internalQuery({
  args: { instanceId: v.string(), recipeId: v.optional(v.id("productionRecipes")) },
  handler: async (ctx, args) => {
    await ownerIdFor(ctx, args.instanceId);
    if (args.recipeId && !(await ownedRecipe(ctx, args.instanceId, args.recipeId))) throw new Error("Production Recipe not found");
    return null;
  },
});

/** The Recipe target of a recipe, and whether its Template ships it. */
export const target = internalQuery({
  args: { recipeId: v.id("productionRecipes") },
  handler: async (ctx, args) => {
    const recipe = await ctx.db.get(args.recipeId);
    if (!recipe) return null;
    return {
      instanceId: recipe.instanceId,
      templateId: recipe.templateId,
      missionType: recipe.missionType,
      readOnly: recipe.bundledId !== undefined,
    };
  },
});

/** Inserts the next Recipe Version of a checked Technical Recipe. */
export const insertCheckedVersion = internalMutation({
  args: {
    instanceId: v.string(),
    recipeId: v.id("productionRecipes"),
    technicalRecipe: technicalRecipeV,
    instructions: v.string(),
    constraints: v.array(v.string()),
  },
  handler: async (ctx, args) => {
    const recipe = await requireOwnedRecipe(ctx, args.instanceId, args.recipeId);
    requireCustom(recipe, "edited");
    return await appendVersion(ctx, recipe, versionContent(args));
  },
});

/**
 * Creates a Recipe from a Recipe Proposal with a checked Technical Recipe: the recipe and its version 1 in one
 * transaction, and the proposal's Run is tied to it, at most once.
 */
export const insertCheckedRecipe = internalMutation({
  args: {
    instanceId: v.string(),
    proposalRunId: v.id("runs"),
    templateId: v.string(),
    missionType: v.string(),
    name: v.string(),
    description: v.string(),
    technicalRecipe: technicalRecipeV,
    instructions: v.string(),
    constraints: v.array(v.string()),
  },
  handler: async (ctx, args) => {
    // The calling action has checked ownership (`authorize`).
    const name = recipeName(args.name);
    await requireValidTarget(ctx, args.instanceId, args.templateId, args.missionType);
    const proposalRun = await requireOpenProposal(ctx, args.instanceId, args.proposalRunId, args);
    const recipeId = await ctx.db.insert("productionRecipes", {
      instanceId: args.instanceId, templateId: args.templateId, missionType: args.missionType, name, description: args.description.trim(),
    });
    const version = await appendVersion(ctx, (await ctx.db.get(recipeId))!, versionContent(args));
    await ctx.db.patch(proposalRun._id, { recipeId });
    return { recipeId, version };
  },
});
