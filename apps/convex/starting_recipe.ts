import type { Doc, Id } from "./_generated/dataModel.js";
import type { QueryCtx } from "./_generated/server.js";
import { applyTechnicalRecipeChanges } from "@opengroow/agent-templates/recipe-changes";
import { getTemplateRegistry } from "./template_registry.js";
import { latestVersion } from "./production_recipe_reads.js";
import { requireCustom, requireOwnedRecipe, requireValidTarget, versionContent } from "./production_recipes.js";
import { productionOf } from "./recipe_validation_reads.js";
import type { StartingRecipePin } from "./recipe_generation_shared.js";

// The Starting Recipe of a Recipe Generation (ADR-104): pinned at the start (recipe, version, name and description), read
// back at that pin by the settling, the review and the save of a Modify, never at the recipe's latest state.

export type StartingRecipe = { recipe: Doc<"productionRecipes">; version: Doc<"productionRecipeVersions"> };

/**
 * The Starting Recipe of a new generation, pinned at its latest version with its current name and description: a
 * recipe of the Project with a version and a valid target. A recipe to modify must be a Custom Recipe, and the change
 * request is required.
 */
export async function startingRecipePin(
  ctx: QueryCtx,
  instanceId: string,
  args: { adaptFromRecipeId?: Id<"productionRecipes">; modifyRecipeId?: Id<"productionRecipes">; idea?: string; sourceCount: number; familyCount: number },
): Promise<StartingRecipePin> {
  if (args.adaptFromRecipeId && args.modifyRecipeId) throw new Error("A Recipe Generation starts from one Starting Recipe: adapt a recipe or modify one, not both.");
  const recipeId = args.adaptFromRecipeId ?? args.modifyRecipeId;
  if (!recipeId) throw new Error("A Recipe Generation starts from an existing recipe, its Starting Recipe: pick the recipe to adapt or to modify.");
  const use = args.modifyRecipeId ? ("modify" as const) : ("adapt" as const);
  const recipe = await requireOwnedRecipe(ctx, instanceId, recipeId);
  if (use === "modify") {
    requireCustom(recipe, "modified");
    if (!args.idea) throw new Error("Describe the change you want to make to this recipe.");
  } else if (!args.idea && args.sourceCount === 0) {
    // Any one of an idea, Sources or Creative Families is enough; families count by the ready Sources they give.
    throw new Error(
      args.familyCount > 0
        ? "The selected Creative Families have no Source that is ready: write an idea, or select a Source or another Creative Family."
        : "Adapting a recipe needs an idea, a Source or a Creative Family.",
    );
  }
  const version = await latestVersion(ctx, recipe._id);
  if (!version) throw new Error("This Production Recipe has no version to start from");
  await requireValidTarget(ctx, instanceId, recipe.templateId, recipe.missionType);
  return { recipeId: recipe._id, versionId: version._id, version: version.version, use, name: recipe.name, description: recipe.description };
}

/** The Starting Recipe at its pinned version, or null when the recipe or that version was deleted since the start. */
export async function pinnedStartingRecipe(ctx: Pick<QueryCtx, "db">, pin: StartingRecipePin): Promise<StartingRecipe | null> {
  const [recipe, version] = await Promise.all([ctx.db.get(pin.recipeId), ctx.db.get(pin.versionId)]);
  return recipe && version ? { recipe, version } : null;
}

/**
 * What a proposal is compared with: the Starting Recipe's pinned version, with the name and description pinned at the
 * start. Shared by the identical-proposal check and the review.
 */
export function startingRecipeCompared(pin: StartingRecipePin, version: Doc<"productionRecipeVersions">) {
  return { name: pin.name, description: pin.description, ...versionContent(version) };
}

/** Whether the recipe's Mission type is produced through an MCP, so it takes a Technical Recipe (ADR-092). */
export async function isProductionTarget(ctx: QueryCtx, recipe: Doc<"productionRecipes">): Promise<boolean> {
  const template = await getTemplateRegistry(ctx).resolve(recipe.instanceId, recipe.templateId);
  return template ? productionOf(template.manifest, recipe.missionType) !== undefined : false;
}

/**
 * The Technical Recipe of a proposal: the Agent's changes applied to the pinned version. A Mission type that is not
 * produced through an MCP takes no Technical Recipe, so no change either.
 */
export function changedTechnicalRecipe(
  production: boolean,
  starting: StartingRecipe,
  changes: Record<string, unknown>,
): { ok: true; technicalRecipe?: Record<string, unknown> } | { ok: false; problems: string[] } {
  if (!production) {
    return Object.keys(changes).length === 0
      ? { ok: true }
      : { ok: false, problems: ["technicalRecipeChanges: the Starting Recipe's Mission type is not produced through a production server and takes no Technical Recipe: leave it empty."] };
  }
  const applied = applyTechnicalRecipeChanges(starting.version.technicalRecipe ?? {}, changes);
  return applied.ok ? applied : { ok: false, problems: applied.problems.map((problem) => `technicalRecipeChanges ${problem}`) };
}
