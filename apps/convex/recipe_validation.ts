import { v } from "convex/values";
import { internal } from "./_generated/api.js";
import type { Doc, Id } from "./_generated/dataModel.js";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server.js";
import { ownerIdFor } from "./instance_ownership.js";
import { latestVersion, ownedRecipe } from "./production_recipe_reads.js";
import { appendVersion, cleanContent, requireOpenProposal, requireValidTarget } from "./production_recipes.js";
import { pauseUntilRecipeValidated, resumeAfterRecipeValidated, schedulesUsingRecipe } from "./schedule_recipes.js";
import { getTemplateRegistry } from "./template_registry.js";
import { technicalRecipeV, validationIssuesV } from "./schema.js";
import { isNativeProduction, latestValidation, productionOf, type ValidationStatus } from "./recipe_validation_reads.js";

/** Appends a validation record. A record that is not `accepted` pauses the Schedules using the recipe. */
async function appendRecord(
  ctx: MutationCtx,
  recipe: Doc<"productionRecipes">,
  record: { version: number; status: ValidationStatus; fingerprint?: string | undefined; issues?: unknown[] | undefined },
) {
  await ctx.db.insert("recipeVersionValidations", {
    instanceId: recipe.instanceId,
    recipeId: recipe._id,
    version: record.version,
    status: record.status,
    ...(record.fingerprint === undefined ? {} : { fingerprint: record.fingerprint }),
    validatedAt: Date.now(),
    ...(record.issues === undefined ? {} : { issues: record.issues }),
  });
  const latest = await ctx.db
    .query("productionRecipeVersions")
    .withIndex("by_recipe_version", (q) => q.eq("recipeId", recipe._id))
    .order("desc")
    .first();
  if (latest?.version !== record.version) return;
  // The recipe stays on its Schedules: they resume by themselves when the latest version is accepted.
  for (const schedule of await schedulesUsingRecipe(ctx, recipe._id)) {
    if (record.status === "accepted") await resumeAfterRecipeValidated(ctx, schedule);
    else await pauseUntilRecipeValidated(ctx, schedule);
  }
}

/** The recipe and version a validation concerns, with the Template's production server for its Mission type. */
export const target = internalQuery({
  args: { recipeId: v.id("productionRecipes"), version: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const recipe = await ctx.db.get(args.recipeId);
    if (!recipe) return null;
    const version = args.version === undefined
      ? await ctx.db.query("productionRecipeVersions").withIndex("by_recipe_version", (q) => q.eq("recipeId", recipe._id)).order("desc").first()
      : await ctx.db.query("productionRecipeVersions").withIndex("by_recipe_version", (q) => q.eq("recipeId", recipe._id).eq("version", args.version!)).unique();
    return {
      instanceId: recipe.instanceId,
      templateId: recipe.templateId,
      missionType: recipe.missionType,
      readOnly: recipe.bundledId !== undefined,
      version: version ? { version: version.version, technicalRecipe: version.technicalRecipe } : null,
    };
  },
});

/** Ownership check for the public actions: the caller owns the Project (and the recipe, when given). */
export const authorize = internalQuery({
  args: { instanceId: v.string(), recipeId: v.optional(v.id("productionRecipes")) },
  handler: async (ctx, args) => {
    await ownerIdFor(ctx, args.instanceId);
    if (args.recipeId && !(await ownedRecipe(ctx, args.instanceId, args.recipeId))) throw new Error("Production Recipe not found");
    return null;
  },
});

/** Inserts the next Version of a Custom Recipe together with its `accepted` record: one transaction. */
export const insertValidatedVersion = internalMutation({
  args: {
    instanceId: v.string(),
    recipeId: v.id("productionRecipes"),
    technicalRecipe: technicalRecipeV,
    fingerprint: v.string(),
    instructions: v.string(),
    constraints: v.array(v.string()),
  },
  handler: async (ctx, args) => {
    const recipe = await ownedRecipe(ctx, args.instanceId, args.recipeId);
    if (!recipe) throw new Error("Production Recipe not found");
    if (recipe.bundledId !== undefined) throw new Error("A Bundled Recipe cannot be edited: it comes from its Template");
    const version = await appendVersion(
      ctx,
      recipe,
      cleanContent({
        technicalRecipe: args.technicalRecipe,
        instructions: args.instructions,
        constraints: args.constraints,
      }),
    );
    await appendRecord(ctx, recipe, { version, status: "accepted", fingerprint: args.fingerprint });
    return version;
  },
});

/** Appends a validation record for an existing version (revalidation, Bundled Recipes). Never inserts a Version. */
export const recordValidation = internalMutation({
  args: {
    recipeId: v.id("productionRecipes"),
    version: v.number(),
    status: v.union(v.literal("accepted"), v.literal("rejected"), v.literal("stale")),
    fingerprint: v.optional(v.string()),
    issues: validationIssuesV,
  },
  handler: async (ctx, args) => {
    const recipe = await ctx.db.get(args.recipeId);
    if (!recipe) return null;
    await appendRecord(ctx, recipe, args);
    return null;
  },
});

/** Recipes handled per transaction when a changed Effective Tool Schema invalidates their validations. */
const INVALIDATION_PAGE = 20;

async function invalidatePage(
  ctx: MutationCtx,
  args: { instanceId: string; templateId: string; missionType: string; fingerprint: string; firstDiscovery?: boolean },
  cursor: string | null,
) {
  const page = await ctx.db
    .query("productionRecipes")
    .withIndex("by_instance_target", (q) => q.eq("instanceId", args.instanceId).eq("templateId", args.templateId).eq("missionType", args.missionType))
    .paginate({ numItems: INVALIDATION_PAGE, cursor });
  for (const recipe of page.page) {
    if (args.firstDiscovery) {
      // An unchanged Bundled Recipe may have been provisioned before its native input schema became available.
      if (recipe.bundledId === undefined) continue;
      const latest = await latestVersion(ctx, recipe._id);
      if (!latest?.technicalRecipe) continue;
      const validation = await latestValidation(ctx, recipe._id, latest.version);
      if (validation?.status === "stale" && validation.fingerprint === undefined) {
        await ctx.scheduler.runAfter(0, internal.recipe_validation_node.validateVersion, { recipeId: recipe._id, version: latest.version });
      }
      continue;
    }
    for await (const { version } of ctx.db.query("productionRecipeVersions").withIndex("by_recipe_version", (q) => q.eq("recipeId", recipe._id))) {
      const latest = await latestValidation(ctx, recipe._id, version);
      if (latest?.status !== "accepted" || latest.fingerprint === args.fingerprint) continue;
      await appendRecord(ctx, recipe, { version, status: "stale", fingerprint: args.fingerprint });
    }
  }
  return { isDone: page.isDone, continueCursor: page.continueCursor };
}

/** Updates Recipe validation after a tool schema is discovered or changes. */
export async function updateRecipeValidationsForToolSchema(
  ctx: MutationCtx,
  target: { instanceId: string; templateId: string; server: string; tool: string },
  fingerprint: string,
  firstDiscovery: boolean,
) {
  const template = await getTemplateRegistry(ctx).resolve(target.instanceId, target.templateId);
  if (!template || !isNativeProduction(template.manifest)) return;
  const missionTypes = (template.manifest.missionTypes ?? [])
    .filter((type) => type.production?.server === target.server && type.production.produceTool === target.tool)
    .map((type) => type.type);
  for (const missionType of missionTypes) {
    const { instanceId, templateId } = target;
    const args = { instanceId, templateId, missionType, fingerprint, firstDiscovery };
    const page = await invalidatePage(ctx, args, null);
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.recipe_validation.invalidateRecipesPage, { ...args, cursor: page.continueCursor });
  }
}

/** Continues processing affected Recipes in bounded batches. */
export const invalidateRecipesPage = internalMutation({
  args: { instanceId: v.string(), templateId: v.string(), missionType: v.string(), fingerprint: v.string(), firstDiscovery: v.optional(v.boolean()), cursor: v.string() },
  handler: async (ctx, { cursor, ...args }): Promise<null> => {
    const page = await invalidatePage(ctx, args, cursor);
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.recipe_validation.invalidateRecipesPage, { ...args, cursor: page.continueCursor });
    return null;
  },
});

/** The Project of a Recipe Generation Run and whether a Mission type is produced through an MCP (to validate a proposal). */
export const generationTarget = internalQuery({
  args: { runId: v.id("runs"), templateId: v.string(), missionType: v.string() },
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run || !("recipeGeneration" in run)) return null;
    const template = await getTemplateRegistry(ctx).resolve(run.instanceId, args.templateId);
    return { instanceId: run.instanceId, production: template ? productionOf(template.manifest, args.missionType) !== undefined : false };
  },
});

/**
 * Creates a Recipe from a Recipe Proposal with a locally validated Technical Recipe: the recipe, its version 1
 * and the accepted record in one transaction, and the proposal's Run is tied to it, at most once.
 */
export const insertValidatedRecipe = internalMutation({
  args: {
    instanceId: v.string(),
    proposalRunId: v.id("runs"),
    templateId: v.string(),
    missionType: v.string(),
    name: v.string(),
    description: v.string(),
    technicalRecipe: technicalRecipeV,
    fingerprint: v.string(),
    instructions: v.string(),
    constraints: v.array(v.string()),
  },
  handler: async (ctx, args) => {
    // The calling action has checked ownership (`authorize`).
    const name = args.name.trim().replace(/\s+/g, " ");
    if (name === "") throw new Error("A Production Recipe needs a name");
    await requireValidTarget(ctx, args.instanceId, args.templateId, args.missionType);
    const proposalRun = await requireOpenProposal(ctx, args.instanceId, args.proposalRunId);
    const recipeId = await ctx.db.insert("productionRecipes", {
      instanceId: args.instanceId, templateId: args.templateId, missionType: args.missionType, name, description: args.description.trim(),
    });
    const recipe = (await ctx.db.get(recipeId))!;
    const version = await appendVersion(
      ctx,
      recipe,
      cleanContent({
        technicalRecipe: args.technicalRecipe,
        instructions: args.instructions,
        constraints: args.constraints,
      }),
    );
    await appendRecord(ctx, recipe, { version, status: "accepted", fingerprint: args.fingerprint });
    await ctx.db.patch(proposalRun._id, { recipeId });
    return { recipeId, version };
  },
});
