import { v } from "convex/values";
import { internal } from "./_generated/api.js";
import type { Doc, Id } from "./_generated/dataModel.js";
import { internalMutation, internalQuery, query, type MutationCtx, type QueryCtx } from "./_generated/server.js";
import type { AgentTemplate } from "@opengroow/agent-templates";
import { ownerIdFor, readOwnerId } from "./instance_ownership.js";
import { ownedRecipe } from "./production_recipe_reads.js";
import { appendVersion, cleanContent, requireOpenProposal, requireValidTarget } from "./production_recipes.js";
import { pauseUntilRecipeValidated, resumeAfterRecipeValidated, schedulesUsingRecipe } from "./schedule_recipes.js";
import { getTemplateRegistry } from "./template_registry.js";
import { technicalRecipeV, validationIssuesV } from "./schema.js";
import { isNativeProduction, latestValidation, productionOf, type ValidationStatus } from "./recipe_validation_reads.js";

// Validation of Recipe Versions by the production MCP (ADR-092, #238). The record is append-only and separate from
// the version, which is never patched. A version of a Mission type that declares `production` is usable when its
// latest record is `accepted`. No MCP call is made here: the Node actions of recipe_validation_node.ts call the MCP
// and hand the outcome to the mutations below.

/** Appends a validation record. A record that is not `accepted` pauses the Schedules using the recipe. */
export async function appendRecord(
  ctx: MutationCtx,
  recipe: Doc<"productionRecipes">,
  record: { version: number; status: ValidationStatus; schemaVersion?: string | undefined; fingerprint?: string | undefined; issues?: unknown[] | undefined },
) {
  await ctx.db.insert("recipeVersionValidations", {
    instanceId: recipe.instanceId,
    recipeId: recipe._id,
    version: record.version,
    status: record.status,
    ...(record.schemaVersion === undefined ? {} : { schemaVersion: record.schemaVersion }),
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
      readOnly: recipe.bundledId !== undefined || recipe.provided !== undefined,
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
    // A version 3 Recipe carries the Recipe Schema version, a version 4 one the fingerprint of the Effective Tool Schema.
    schemaVersion: v.optional(v.string()),
    fingerprint: v.optional(v.string()),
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
        schemaVersion: args.schemaVersion,
        instructions: args.instructions,
        constraints: args.constraints,
      }),
    );
    await appendRecord(ctx, recipe, { version, status: "accepted", schemaVersion: args.schemaVersion, fingerprint: args.fingerprint });
    return version;
  },
});

/** Appends a validation record for an existing version (revalidation, Bundled and Provided Recipes). Never inserts a Version. */
export const recordValidation = internalMutation({
  args: {
    recipeId: v.id("productionRecipes"),
    version: v.number(),
    status: v.union(v.literal("accepted"), v.literal("rejected"), v.literal("stale")),
    schemaVersion: v.optional(v.string()),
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

/** Recipes handled per transaction when a changed Recipe Schema invalidates their validations. */
const INVALIDATION_PAGE = 20;

/**
 * The recipes of the Project, written for the production server whose Recipe Schema changed, lose their `accepted`
 * validation: a `stale` record is appended to each version that was accepted (never a patch of the version), which makes it
 * unusable and pauses its Schedules until it is validated again. Bounded: one page of recipes per Mission type here, the
 * rest by `invalidateRecipesPage` continuations. Idempotent: a version already stale (or rejected) gets no record.
 */
async function invalidateForRevisionChange(ctx: MutationCtx, instanceId: string, templateId: string, server: string, schemaVersion: string) {
  const template = await getTemplateRegistry(ctx).resolve(instanceId, templateId);
  if (!template) return;
  const missionTypes = (template.manifest.missionTypes ?? []).filter((type) => type.production?.server === server).map((type) => type.type);
  for (const missionType of missionTypes) {
    const args = { instanceId, templateId, missionType, schemaVersion };
    const page = await invalidatePage(ctx, args, null);
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.recipe_validation.invalidateRecipesPage, { ...args, cursor: page.continueCursor });
  }
}

async function invalidatePage(
  ctx: MutationCtx,
  args: { instanceId: string; templateId: string; missionType: string; schemaVersion?: string | undefined; fingerprint?: string | undefined },
  cursor: string | null,
) {
  const page = await ctx.db
    .query("productionRecipes")
    .withIndex("by_instance_target", (q) => q.eq("instanceId", args.instanceId).eq("templateId", args.templateId).eq("missionType", args.missionType))
    .paginate({ numItems: INVALIDATION_PAGE, cursor });
  for (const recipe of page.page) {
    for await (const { version } of ctx.db.query("productionRecipeVersions").withIndex("by_recipe_version", (q) => q.eq("recipeId", recipe._id))) {
      const latest = await latestValidation(ctx, recipe._id, version);
      if (latest?.status !== "accepted") continue;
      // A version 4 verdict that already holds the new fingerprint (an unchanged schema stored again) stays accepted.
      if (args.fingerprint !== undefined && latest.fingerprint === args.fingerprint) continue;
      await appendRecord(ctx, recipe, { version, status: "stale", schemaVersion: args.schemaVersion, fingerprint: args.fingerprint });
    }
  }
  return { isDone: page.isDone, continueCursor: page.continueCursor };
}

/**
 * A discovery changed the Effective Tool Schema of a produce tool (version 4, ADR-094, #282): the Recipes written for the
 * Mission types of that Template that produce through it lose their `accepted` verdict, exactly as for a changed Recipe
 * Schema revision: a `stale` record carrying the new fingerprint, which makes the version unusable and pauses its
 * Schedules until it is validated again. Idempotent. Nothing here calls an MCP.
 */
export async function invalidateForToolSchemaChange(ctx: MutationCtx, target: { instanceId: string; templateId: string; server: string; tool: string }, fingerprint: string) {
  const template = await getTemplateRegistry(ctx).resolve(target.instanceId, target.templateId);
  if (!template || !isNativeProduction(template.manifest)) return;
  const missionTypes = (template.manifest.missionTypes ?? [])
    .filter((type) => type.production?.server === target.server && type.production.produceTool === target.tool)
    .map((type) => type.type);
  for (const missionType of missionTypes) {
    const args = { instanceId: target.instanceId, templateId: target.templateId, missionType, fingerprint };
    const page = await invalidatePage(ctx, args, null);
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.recipe_validation.invalidateRecipesPage, { ...args, cursor: page.continueCursor });
  }
}

/** The next page of `invalidateForRevisionChange`: scheduled by it while recipes remain. */
export const invalidateRecipesPage = internalMutation({
  args: { instanceId: v.string(), templateId: v.string(), missionType: v.string(), schemaVersion: v.optional(v.string()), fingerprint: v.optional(v.string()), cursor: v.string() },
  handler: async (ctx, { cursor, ...args }): Promise<null> => {
    const page = await invalidatePage(ctx, args, cursor);
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.recipe_validation.invalidateRecipesPage, { ...args, cursor: page.continueCursor });
    return null;
  },
});

/** Stores the Recipe Schema last read from a production server: one row per (Project, Template, server). */
export const cacheSchema = internalMutation({
  args: { instanceId: v.string(), templateId: v.string(), server: v.string(), schemaVersion: v.string(), revision: v.string(), schema: v.any() },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("recipeSchemaCache")
      .withIndex("by_target", (q) => q.eq("instanceId", args.instanceId).eq("templateId", args.templateId).eq("server", args.server))
      .unique();
    const row = { ...args, fetchedAt: Date.now() };
    if (existing) await ctx.db.replace(existing._id, row);
    else await ctx.db.insert("recipeSchemaCache", row);
    // A changed revision means the schema changed (also through the Project configuration or a nested Provider): the
    // recipes written for the former one are no longer known to be valid. A first read, or a cache written before
    // revisions existed, invalidates nothing.
    if (existing?.revision !== undefined && existing.revision !== args.revision) {
      await invalidateForRevisionChange(ctx, args.instanceId, args.templateId, args.server, args.schemaVersion);
    }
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
    return row ? { schemaVersion: row.schemaVersion, ...(row.revision !== undefined ? { revision: row.revision } : {}), schema: row.schema, fetchedAt: row.fetchedAt } : null;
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

/** The production Mission types of the Project's active Agents, one per production server (to warm the Recipe Schema cache). */
export async function projectProductionTargets(ctx: QueryCtx, instanceId: string) {
  const agents = await ctx.db
    .query("projectAgents")
    .withIndex("by_instance_status", (q) => q.eq("instanceId", instanceId).eq("status", "active"))
    .take(50);
  const registry = getTemplateRegistry(ctx);
  const targets: { instanceId: string; templateId: string; missionType: string }[] = [];
  const seen = new Set<string>();
  for (const agent of agents) {
    const template = await registry.resolve(instanceId, agent.templateId);
    // A version 4 Template has no Recipe Schema to warm: its schemas are discovered (ADR-094) and no proprietary tool is called.
    if (template && isNativeProduction(template.manifest)) continue;
    for (const type of template?.manifest.missionTypes ?? []) {
      if (!type.production) continue;
      const key = `${agent.templateId}\n${type.production.server}`;
      if (seen.has(key)) continue;
      seen.add(key);
      targets.push({ instanceId, templateId: agent.templateId, missionType: type.type });
    }
  }
  return targets;
}

export const productionTargets = internalQuery({
  args: { instanceId: v.string() },
  handler: (ctx, args) => projectProductionTargets(ctx, args.instanceId),
});

/**
 * Creates a Recipe from a Recipe Proposal whose Technical Recipe the production server accepted: the recipe, its version 1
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
    schemaVersion: v.optional(v.string()),
    fingerprint: v.optional(v.string()),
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
        schemaVersion: args.schemaVersion,
        instructions: args.instructions,
        constraints: args.constraints,
      }),
    );
    await appendRecord(ctx, recipe, { version, status: "accepted", schemaVersion: args.schemaVersion, fingerprint: args.fingerprint });
    await ctx.db.patch(proposalRun._id, { recipeId });
    return { recipeId, version };
  },
});
