import type { Id } from "../../_generated/dataModel";
import type { MutationCtx } from "../../_generated/server";
import type { StartingRecipePin } from "../../recipe_generation_shared";

// ADR-104: every Recipe Generation starts from a Starting Recipe pinned at its version. Tests that insert a generation
// Run directly, or start one, need such a recipe.

type Options = { templateId?: string; missionType?: string; use?: "adapt" | "modify"; technicalRecipe?: Record<string, unknown> };

/** A Custom Recipe with its version 1, written directly; returns its id. */
export async function insertCustomRecipe(ctx: MutationCtx, instanceId: string, options: Options = {}): Promise<Id<"productionRecipes">> {
  const recipeId = await ctx.db.insert("productionRecipes", {
    instanceId, templateId: options.templateId ?? "example/template", missionType: options.missionType ?? "make_post", name: "Starting recipe", description: "",
  });
  await ctx.db.insert("productionRecipeVersions", {
    instanceId, recipeId, version: 1, instructions: "Keep it calm.", constraints: [], createdAt: 1,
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
