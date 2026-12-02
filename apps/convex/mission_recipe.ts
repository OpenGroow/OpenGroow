import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel.js";
import type { QueryCtx } from "./_generated/server.js";
import { isRecipeTarget } from "./production_recipe_rules.js";
import { latestVersion, ownedRecipe } from "./production_recipe_reads.js";
import { getTemplateRegistry } from "./template_registry.js";
import { isVersionUsable, latestValidation, productionOf } from "./recipe_validation_reads.js";

// The recipe argument of `missions.create` and the Recipe Snapshot it produces
// (issue #137, ADR-083). Every check runs before anything is written, so a
// refused creation leaves nothing behind.

export const recipeArgV = v.object({
  recipeId: v.id("productionRecipes"),
  /** Defaults to the recipe's latest version, pinned from then on. */
  version: v.optional(v.number()),
});

export type RecipeArg = {
  recipeId: Id<"productionRecipes">;
  version?: number;
};

export type RecipeSnapshot = NonNullable<Doc<"missions">["recipeSnapshot"]>;

type MissionRecipeArgs = {
  instanceId: string;
  templateId: string;
  type: string;
  /** The version the Mission is pinned to; undefined follows the current one. */
  pinnedVersion: string | undefined;
};

/**
 * The one Recipe Compatibility rule (ADR-091), shared by Mission creation, Schedules and Content Planning.
 * The recipe belongs to the Project, is written for this Template and Mission type, and the type is creative in
 * the pinned Template version. Read-only: never provisions, never picks a recipe. Returns the recipe row.
 */
export async function assertRecipeCompatible(
  ctx: QueryCtx,
  args: MissionRecipeArgs & { recipeId: Id<"productionRecipes">; version?: number | undefined },
): Promise<Doc<"productionRecipes">> {
  const recipe = await ownedRecipe(ctx, args.instanceId, args.recipeId);
  if (!recipe) throw new Error("Production Recipe not found");
  if (recipe.withdrawnAt !== undefined) {
    throw new Error("This Production Recipe was withdrawn: its production server no longer provides it. Pick another recipe, or duplicate it to get a Custom Recipe");
  }
  if (recipe.templateId !== args.templateId || recipe.missionType !== args.type) {
    throw new Error(`This Production Recipe is not written for Mission type "${args.type}" of ${args.templateId}`);
  }
  const template = await getTemplateRegistry(ctx).resolve(args.instanceId, args.templateId, args.pinnedVersion);
  if (!template || !isRecipeTarget(template.manifest, args.type)) {
    throw new Error(
      `Mission type "${args.type}" is not creative in the Template version this Mission is pinned to${args.pinnedVersion ? ` (${args.pinnedVersion})` : ""}: it takes no Production Recipe`,
    );
  }
  await assertVersionUsable(ctx, recipe, template.manifest, args.version);
  return recipe;
}

/**
 * For a Mission type that declares `production` (ADR-092), the version used (the latest by default) must have an
 * accepted validation record: a version the MCP did not accept is selected by no Mission, Schedule or Planned Content.
 */
async function assertVersionUsable(ctx: QueryCtx, recipe: Doc<"productionRecipes">, manifest: Parameters<typeof productionOf>[0], version: number | undefined) {
  if (!productionOf(manifest, recipe.missionType)) return;
  const number = version ?? (await latestVersion(ctx, recipe._id))?.version;
  if (number !== undefined && (await isVersionUsable(ctx, recipe._id, number))) return;
  throw new Error(
    `Version ${number ?? "?"} of this Production Recipe is not validated by the production server: it cannot be used until it is (save it again from the Recipe Editor, or validate it)`,
  );
}

/** Copies a version of a compatible recipe into a Recipe Snapshot. */
export async function buildRecipeSnapshot(ctx: QueryCtx, args: MissionRecipeArgs & { recipe: RecipeArg }): Promise<RecipeSnapshot> {
  const { recipe: arg } = args;
  const recipe = await assertRecipeCompatible(ctx, { ...args, recipeId: arg.recipeId, version: arg.version });
  const version =
    arg.version === undefined
      ? await latestVersion(ctx, recipe._id)
      : await ctx.db
          .query("productionRecipeVersions")
          .withIndex("by_recipe_version", (q) => q.eq("recipeId", recipe._id).eq("version", arg.version!))
          .unique();
  if (!version) throw new Error(`Production Recipe has no version ${arg.version ?? ""}`.trim());
  // Version 4 (ADR-094, #283): the Effective Tool Schema the version was validated against, pinned for the submission.
  const validated = await latestValidation(ctx, recipe._id, version.version);
  const fingerprint = validated?.status === "accepted" ? validated.fingerprint : undefined;

  return {
    recipeId: recipe._id,
    recipeName: recipe.name,
    version: version.version,
    ...(version.prompt === undefined ? {} : { prompt: version.prompt }),
    // A full copy (ADR-092), so the snapshot still reads when the recipe is deleted and a later Version changes nothing.
    ...(version.technicalRecipe === undefined ? {} : { technicalRecipe: structuredClone(version.technicalRecipe) }),
    ...(version.schemaVersion === undefined ? {} : { schemaVersion: version.schemaVersion }),
    ...(fingerprint === undefined ? {} : { fingerprint }),
    // A Provided Recipe whose catalogue gave no instructions (#254): its description is the Production Agent's context.
    instructions: version.instructions === "" && recipe.provided !== undefined ? recipe.description : version.instructions,
    constraints: version.constraints,
  };
}

/** Whether the Mission type is creative in the Template version pinned (absent: the one currently installed). */
export async function isCreativeMissionType(
  ctx: QueryCtx,
  instanceId: string,
  templateId: string,
  type: string,
  pinnedVersion?: string,
): Promise<boolean> {
  const template = await getTemplateRegistry(ctx).resolve(instanceId, templateId, pinnedVersion);
  return template !== null && template !== undefined && isRecipeTarget(template.manifest, type);
}

/**
 * The recipe side of a Mission creation: a creative Mission type (in the pinned Template version) requires an
 * explicit compatible recipe and gets its Recipe Snapshot; an operational one takes none. Refuses before anything
 * is written. Returns undefined for an operational Mission type.
 */
export async function resolveMissionRecipeSnapshot(
  ctx: QueryCtx,
  args: MissionRecipeArgs & { recipe: RecipeArg | undefined },
): Promise<RecipeSnapshot | undefined> {
  const creative = await isCreativeMissionType(ctx, args.instanceId, args.templateId, args.type, args.pinnedVersion);
  if (!args.recipe) {
    if (creative) {
      throw new Error(`Mission type "${args.type}" is creative: a Mission requires a Production Recipe (pick one compatible with it)`);
    }
    return undefined;
  }
  return await buildRecipeSnapshot(ctx, { ...args, recipe: args.recipe });
}
