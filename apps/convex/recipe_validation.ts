import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel.js";
import { internalMutation, internalQuery, query, type MutationCtx, type QueryCtx } from "./_generated/server.js";
import type { AgentTemplate } from "@opengroow/agent-templates";
import { ownerIdFor, readOwnerId } from "./instance_ownership.js";
import { ownedRecipe } from "./production_recipe_reads.js";
import { appendVersion, cleanContent } from "./production_recipes.js";
import { pauseUntilRecipeValidated, resumeAfterRecipeValidated, schedulesUsingRecipe } from "./schedule_recipes.js";
import { getTemplateRegistry } from "./template_registry.js";
import { productionOf, schemaVersionNumber, type ValidationStatus } from "./recipe_validation_reads.js";

// Validation of Recipe Versions by the production MCP (ADR-092, #238). The record is append-only and separate from
// the version, which is never patched. A version of a Mission type that declares `production` is usable when its
// latest record is `accepted`. No MCP call is made here: the Node actions of recipe_validation_node.ts call the MCP
// and hand the outcome to the mutations below.

const issuesV = v.optional(v.array(v.any()));

/** Appends a validation record. A record that is not `accepted` pauses the Schedules using the recipe. */
async function appendRecord(
  ctx: MutationCtx,
  recipe: Doc<"productionRecipes">,
  record: { version: number; status: ValidationStatus; schemaVersion: string; issues?: unknown[] | undefined },
) {
  await ctx.db.insert("recipeVersionValidations", {
    instanceId: recipe.instanceId,
    recipeId: recipe._id,
    version: record.version,
    status: record.status,
    schemaVersion: record.schemaVersion,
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

/**
 * A Run failed on a schema version mismatch: the snapshot's version is recorded as stale, which makes it unusable and
 * pauses its Schedules. The version itself is never patched.
 */
export const recordStaleFromRun = internalMutation({
  args: { recipeId: v.id("productionRecipes"), version: v.number(), schemaVersion: v.string() },
  handler: async (ctx, args) => {
    const recipe = await ctx.db.get(args.recipeId);
    if (!recipe) return null;
    await appendRecord(ctx, recipe, { version: args.version, status: "stale", schemaVersion: args.schemaVersion });
    return null;
  },
});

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
      bundled: recipe.bundledId !== undefined,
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
    technicalRecipe: v.record(v.string(), v.any()),
    schemaVersion: v.string(),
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
        ...(schemaVersionNumber(args.schemaVersion) === undefined ? {} : { schemaVersion: schemaVersionNumber(args.schemaVersion)! }),
        instructions: args.instructions,
        constraints: args.constraints,
      }),
    );
    await appendRecord(ctx, recipe, { version, status: "accepted", schemaVersion: args.schemaVersion });
    return version;
  },
});

/** Appends a validation record for an existing version (revalidation, Bundled Recipes). Never inserts a Version. */
export const recordValidation = internalMutation({
  args: {
    recipeId: v.id("productionRecipes"),
    version: v.number(),
    status: v.union(v.literal("accepted"), v.literal("rejected"), v.literal("stale")),
    schemaVersion: v.string(),
    issues: issuesV,
  },
  handler: async (ctx, args) => {
    const recipe = await ctx.db.get(args.recipeId);
    if (!recipe) return null;
    await appendRecord(ctx, recipe, args);
    return null;
  },
});

/** Stores the Recipe Schema last read from a production server: one row per (Project, Template, server). */
export const cacheSchema = internalMutation({
  args: { instanceId: v.string(), templateId: v.string(), server: v.string(), schemaVersion: v.string(), schema: v.any() },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("recipeSchemaCache")
      .withIndex("by_target", (q) => q.eq("instanceId", args.instanceId).eq("templateId", args.templateId).eq("server", args.server))
      .unique();
    const row = { ...args, fetchedAt: Date.now() };
    if (existing) await ctx.db.replace(existing._id, row);
    else await ctx.db.insert("recipeSchemaCache", row);
    return row.fetchedAt;
  },
});

/** The cached Recipe Schema of a Mission type's production server, or null. For reading only: it never validates. */
export const cachedSchema = query({
  args: { instanceId: v.string(), templateId: v.string(), missionType: v.string() },
  handler: async (ctx, args) => {
    if ((await readOwnerId(ctx, args.instanceId)) === null) return null;
    const template = await getTemplateRegistry(ctx).resolve(args.instanceId, args.templateId);
    const production = template ? productionOf(template.manifest, args.missionType) : undefined;
    if (!production) return null;
    const row = await ctx.db
      .query("recipeSchemaCache")
      .withIndex("by_target", (q) => q.eq("instanceId", args.instanceId).eq("templateId", args.templateId).eq("server", production.server))
      .unique();
    return row ? { schemaVersion: row.schemaVersion, schema: row.schema, fetchedAt: row.fetchedAt } : null;
  },
});
