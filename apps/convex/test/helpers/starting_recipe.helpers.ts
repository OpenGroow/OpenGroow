import type { Id } from "../../_generated/dataModel";
import type { MutationCtx } from "../../_generated/server";
import type { StartingRecipePin } from "../../recipe_generation_shared";

// ADR-104: every Recipe Generation starts from a Starting Recipe pinned at its version. Tests that insert a generation
// Run directly, or start one, need such a recipe.

type Content = { name?: string; description?: string; prompt?: string; instructions?: string; constraints?: string[]; technicalRecipe?: Record<string, unknown> };
type Options = Content & { templateId?: string; missionType?: string; use?: "adapt" | "modify" };

/**
 * A Custom Recipe with its version 1, written directly; returns its id. A Custom Recipe is only ever made by Duplicate
 * or from a Recipe Proposal: tests whose subject is not that creation write one with this.
 */
export async function insertCustomRecipe(ctx: MutationCtx, instanceId: string, options: Options = {}): Promise<Id<"productionRecipes">> {
  const recipeId = await ctx.db.insert("productionRecipes", {
    instanceId, templateId: options.templateId ?? "example/template", missionType: options.missionType ?? "make_post",
    name: options.name ?? "Starting recipe", description: options.description ?? "",
  });
  await ctx.db.insert("productionRecipeVersions", {
    instanceId, recipeId, version: 1, instructions: options.instructions ?? "Keep it calm.", constraints: options.constraints ?? [], createdAt: 1,
    ...(options.prompt ? { prompt: options.prompt } : {}),
    ...(options.technicalRecipe ? { technicalRecipe: options.technicalRecipe } : {}),
  });
  return recipeId;
}

/** The pin of an existing recipe at its latest version. */
export async function startingPinOf(ctx: MutationCtx, recipeId: Id<"productionRecipes">, use: "adapt" | "modify" = "adapt"): Promise<StartingRecipePin> {
  const recipe = (await ctx.db.get(recipeId))!;
  const version = (await ctx.db.query("productionRecipeVersions").withIndex("by_recipe_version", (q) => q.eq("recipeId", recipeId)).order("desc").first())!;
  return { recipeId, versionId: version._id, version: version.version, use, name: recipe.name, description: recipe.description };
}

/** The pin of a Starting Recipe written directly, for a generation Run inserted by a test. */
export async function insertStartingRecipe(ctx: MutationCtx, instanceId: string, options: Options = {}): Promise<StartingRecipePin> {
  return await startingPinOf(ctx, await insertCustomRecipe(ctx, instanceId, options), options.use);
}
