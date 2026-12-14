import { v } from "convex/values";
import { markBundledRecipeDeleted } from "./deleted_bundled_recipes.js";
import { internal } from "./_generated/api.js";
import type { Doc, Id } from "./_generated/dataModel.js";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server.js";
import { isTemplateVersionRunnable, type AgentTemplate } from "@opengroow/agent-templates";
import { outdatedTemplateMessage } from "./template_runnable.js";
import { ownerIdFor, readOwnerId } from "./instance_ownership.js";
import { isRecipeTarget, recipeName, validateRecipeTarget } from "./production_recipe_rules.js";
import { getTemplateRegistry } from "./template_registry.js";
import { pauseForUnavailableRecipe, schedulesUsingRecipe } from "./schedule_recipes.js";
import { latestVersion, ownedRecipe } from "./production_recipe_reads.js";
import { latestValidation, productionOf } from "./recipe_validation_reads.js";
import type { RecipeOrigin } from "./recipe_origin.js";
import { recipeImageReader } from "./template_image_store.js";

// Production Recipes (issue #137, ADR-088): a first-class entity of the Project, independent of any Creative
// Family. A recipe is an identity; each save appends an immutable Recipe Version. Every read and write resolves
// ownership through the Instance.

/** The most recipes listed for a Project, and versions listed for one recipe. */
export const RECIPE_LIST_CAP = 200;
export const VERSION_LIST_CAP = 200;

const contentArgs = {
  prompt: v.optional(v.string()),
  instructions: v.string(),
  constraints: v.array(v.string()),
};

/**
 * The content of one Recipe Version: Technical Recipe (ADR-092) and Creative Instructions. `prompt` is the
 * pre-version-3 verbatim prompt: read, kept on old versions, never written by a new one.
 */
export type RecipeContent = {
  prompt?: string;
  technicalRecipe?: Record<string, unknown>;
  instructions: string;
  constraints: string[];
};

/** Trims the Creative Instructions and drops blank constraint lines. The Technical Recipe is kept as it is. */
export function cleanContent(args: RecipeContent): RecipeContent {
  const prompt = args.prompt?.trim();
  return {
    ...(prompt ? { prompt } : {}),
    ...(args.technicalRecipe === undefined ? {} : { technicalRecipe: args.technicalRecipe }),
    instructions: args.instructions.trim(),
    constraints: args.constraints.map((c) => c.trim()).filter((c) => c !== ""),
  };
}

/** The cleaned content of a Recipe Version, or of a form giving one: its Technical Recipe (when any), instructions and constraints. */
export function versionContent(content: { technicalRecipe?: Record<string, unknown>; instructions: string; constraints: string[] }): RecipeContent {
  return cleanContent({
    ...(content.technicalRecipe === undefined ? {} : { technicalRecipe: content.technicalRecipe }),
    instructions: content.instructions,
    constraints: content.constraints,
  });
}

/**
 * The installed versions of a Template a recipe may target, newest first: the
 * staged one (offered, not applied yet), then the current one. A pilot can
 * write a recipe for a staged version before it is applied.
 */
async function installedVersions(ctx: QueryCtx, instanceId: string, templateId: string): Promise<AgentTemplate[]> {
  const registry = getTemplateRegistry(ctx);
  const staged = await ctx.db
    .query("installedTemplates")
    .withIndex("by_project_template_staged", (q) => q.eq("projectId", instanceId).eq("templateId", templateId).eq("staged", true))
    .take(10);
  const templates: AgentTemplate[] = [];
  for (const row of staged) {
    const template = await registry.resolve(instanceId, templateId, row.version);
    if (template) templates.push(template);
  }
  const current = await registry.resolve(instanceId, templateId);
  if (current) templates.push(current);
  return templates;
}

/**
 * Throws unless an installed version of the Template has this Mission type and it is creative there (ADR-091).
 * The one target rule, shared by Recipe creation and Recipe Generation.
 */
export async function requireValidTarget(ctx: QueryCtx, instanceId: string, templateId: string, missionType: string) {
  const versions = await installedVersions(ctx, instanceId, templateId);
  if (versions.length === 0) throw new Error(`Template "${templateId}" is not installed`);
  const runnable = versions.filter((template) => isTemplateVersionRunnable(template.manifest));
  if (runnable.length === 0) throw new Error(outdatedTemplateMessage(templateId));
  const template = runnable.find((t) => isRecipeTarget(t.manifest, missionType)) ?? runnable[runnable.length - 1]!;
  validateRecipeTarget(template.manifest, missionType);
}

export async function requireOwnedRecipe(ctx: QueryCtx, instanceId: string, recipeId: Id<"productionRecipes">) {
  const recipe = await ownedRecipe(ctx, instanceId, recipeId);
  if (!recipe) throw new Error("Production Recipe not found");
  return recipe;
}

export async function appendVersion(ctx: MutationCtx, recipe: Doc<"productionRecipes">, content: RecipeContent) {
  const latest = await latestVersion(ctx, recipe._id);
  const version = (latest?.version ?? 0) + 1;
  await ctx.db.insert("productionRecipeVersions", {
    instanceId: recipe.instanceId,
    recipeId: recipe._id,
    version,
    ...content,
    createdAt: Date.now(),
  });
  return version;
}

/** Why a Bundled Recipe cannot be changed in place, or null for a Custom Recipe (ADR-091). */
function bundledRefusal(recipe: Doc<"productionRecipes">, action: string): string | null {
  return recipe.bundledId === undefined
    ? null
    : `A Bundled Recipe cannot be ${action}: it comes from its Template. Duplicate it to get a Custom Recipe you can change`;
}

export function requireCustom(recipe: Doc<"productionRecipes">, action: string) {
  const refusal = bundledRefusal(recipe, action);
  if (refusal) throw new Error(refusal);
}

/** Where a recipe comes from. */
export const originOf = (recipe: Doc<"productionRecipes">): { origin: RecipeOrigin } => ({
  origin: recipe.bundledId === undefined ? "custom" : "bundled",
});

async function selectableOf(ctx: QueryCtx, recipe: Doc<"productionRecipes">, latest: Doc<"productionRecipeVersions"> | null, needsValidation: boolean) {
  if (!needsValidation) return true;
  return latest !== null && (await latestValidation(ctx, recipe._id, latest.version))?.status === "accepted";
}

function recipeView(recipe: Doc<"productionRecipes">) {
  return {
    ...originOf(recipe),
    _id: recipe._id,
    createdAt: recipe._creationTime,
    templateId: recipe.templateId,
    missionType: recipe.missionType,
    name: recipe.name,
    description: recipe.description,
  };
}

/** A version with its validation: the latest validation record, and whether it makes the version usable. */
async function versionWithValidation(ctx: QueryCtx, version: Doc<"productionRecipeVersions">) {
  const record = await latestValidation(ctx, version.recipeId, version.version);
  return {
    ...versionView(version),
    validation: record ? { status: record.status, fingerprint: record.fingerprint, validatedAt: record.validatedAt, issues: record.issues } : null,
    usable: record?.status === "accepted",
  };
}

function versionView(version: Doc<"productionRecipeVersions">) {
  return {
    version: version.version,
    prompt: version.prompt,
    technicalRecipe: version.technicalRecipe,
    instructions: version.instructions,
    constraints: version.constraints,
    createdAt: version.createdAt,
  };
}

/**
 * The Run holding an Adapt Recipe Proposal of this Project that has created no Recipe yet, or throws. The recipe saved
 * from it keeps the proposal's target, its Starting Recipe's (ADR-104).
 */
export async function requireOpenProposal(ctx: QueryCtx, instanceId: string, runId: Id<"runs">, target: { templateId: string; missionType: string }) {
  const run = await ctx.db.get(runId);
  if (!run || run.instanceId !== instanceId || !("recipeGeneration" in run) || !run.recipeGeneration) throw new Error("Recipe Proposal not found");
  if (!run.recipeProposal || typeof run.recipeProposal !== "object" || !("proposal" in run.recipeProposal)) throw new Error("This generation holds no Recipe Proposal");
  // ADR-104: a Modify proposal becomes the next version of the recipe it modifies (`recipe_generation_node.saveModification`).
  if (run.recipeGeneration.startingRecipe.use !== "adapt") throw new Error("This Recipe Proposal is a modification: save it on the recipe it modifies");
  if (run.recipeId) throw new Error("A Production Recipe was already created from this Recipe Proposal");
  const proposal = (run.recipeProposal as { proposal: { templateId?: string; missionType?: string } }).proposal;
  if (proposal.templateId !== target.templateId || proposal.missionType !== target.missionType) {
    throw new Error(`A recipe saved from this proposal keeps the target of its Starting Recipe (${proposal.templateId}, ${proposal.missionType}).`);
  }
  return run;
}

/**
 * Creates a recipe with its version 1 from an Adapt Recipe Proposal (ADR-087, ADR-104), tied to its Run at most once.
 * There is no creation by hand: a Custom Recipe comes from Duplicate or from a Recipe Proposal.
 */
export const create = mutation({
  args: {
    instanceId: v.string(),
    templateId: v.string(),
    missionType: v.string(),
    name: v.string(),
    description: v.string(),
    ...contentArgs,
    proposalRunId: v.id("runs"),
  },
  handler: async (ctx, args) => {
    await ownerIdFor(ctx, args.instanceId);
    const name = recipeName(args.name);
    const content = cleanContent(args);
    await requireValidTarget(ctx, args.instanceId, args.templateId, args.missionType);
    const proposalRun = await requireOpenProposal(ctx, args.instanceId, args.proposalRunId, args);
    const recipeId = await ctx.db.insert("productionRecipes", {
      instanceId: args.instanceId,
      templateId: args.templateId,
      missionType: args.missionType,
      name,
      description: args.description.trim(),
    });
    const recipe = (await ctx.db.get(recipeId))!;
    const version = await appendVersion(ctx, recipe, content);
    await ctx.db.patch(proposalRun._id, { recipeId });
    return { recipeId, version };
  },
});

/** Appends the next Recipe Version; earlier versions are never changed. */
export const saveVersion = mutation({
  args: { instanceId: v.string(), recipeId: v.id("productionRecipes"), ...contentArgs },
  handler: async (ctx, args) => {
    await ownerIdFor(ctx, args.instanceId);
    const recipe = await requireOwnedRecipe(ctx, args.instanceId, args.recipeId);
    requireCustom(recipe, "edited");
    // A Mission type produced through the MCP saves through the Recipe Editor's action, which validates first.
    const template = await getTemplateRegistry(ctx).resolve(args.instanceId, recipe.templateId);
    if (template && !isTemplateVersionRunnable(template.manifest)) throw new Error(outdatedTemplateMessage(recipe.templateId));
    if (template && productionOf(template.manifest, recipe.missionType)) {
      throw new Error("A recipe for a production Mission type is saved with local schema validation: use the Recipe Editor");
    }
    return await appendVersion(ctx, recipe, cleanContent(args));
  },
});

/** Changes the Mission type a recipe is written for. Existing Missions keep their snapshot. */
export const setTarget = mutation({
  args: { instanceId: v.string(), recipeId: v.id("productionRecipes"), templateId: v.string(), missionType: v.string() },
  handler: async (ctx, args) => {
    await ownerIdFor(ctx, args.instanceId);
    const recipe = await requireOwnedRecipe(ctx, args.instanceId, args.recipeId);
    requireCustom(recipe, "retargeted");
    await requireValidTarget(ctx, args.instanceId, args.templateId, args.missionType);
    await ctx.db.patch(args.recipeId, { templateId: args.templateId, missionType: args.missionType });
    // A Schedule using it has no compatible recipe any more when the target changed.
    for (const schedule of await schedulesUsingRecipe(ctx, args.recipeId)) {
      if (schedule.templateId !== args.templateId || schedule.type !== args.missionType) await pauseForUnavailableRecipe(ctx, schedule);
    }
    return null;
  },
});

/**
 * Copies the latest version of a recipe into a new, independent Custom Recipe for the same Recipe target. The copy
 * keeps no link to its source: editing either never changes the other.
 */
export const duplicate = mutation({
  args: { instanceId: v.string(), recipeId: v.id("productionRecipes"), name: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await ownerIdFor(ctx, args.instanceId);
    const source = await requireOwnedRecipe(ctx, args.instanceId, args.recipeId);
    const latest = await latestVersion(ctx, source._id);
    if (!latest) throw new Error("This Production Recipe has no version to duplicate");
    await requireValidTarget(ctx, args.instanceId, source.templateId, source.missionType);
    const name = recipeName(args.name ?? `${source.name} (copy)`);
    const recipeId = await ctx.db.insert("productionRecipes", {
      instanceId: args.instanceId,
      templateId: source.templateId,
      missionType: source.missionType,
      name,
      description: source.description,
    });
    const recipe = (await ctx.db.get(recipeId))!;
    const version = await appendVersion(ctx, recipe, cleanContent(latest));
    // The copy has the source's Technical Recipe but not its validation: an action validates it (no MCP call here).
    const template = await getTemplateRegistry(ctx).resolve(args.instanceId, source.templateId);
    if (latest.technicalRecipe !== undefined && template && productionOf(template.manifest, source.missionType)) {
      await ctx.scheduler.runAfter(0, internal.recipe_validation_node.validateVersion, { recipeId, version });
    }
    return { recipeId };
  },
});

const idArgs = { instanceId: v.string(), recipeId: v.id("productionRecipes") };

/**
 * The Planned Contents of a recipe that its deletion touches. `drafts`: the proposals of a draft plan, which hold only
 * the recipe id, so they go with it. `unstarted`: the approved contents whose production has not started, whatever
 * their date (a missed one is still started again by hand, and a cycle's end stops nothing); they are kept (cycle
 * history, ADR-108), can no longer run, and become Unmet targets of their cycle. A started content (ADR-100), a
 * rejected or cancelled one, is history and is untouched.
 */
async function plannedContentsOfRecipe(ctx: QueryCtx, recipeId: Id<"productionRecipes">) {
  const [drafts, approved] = await Promise.all([
    ctx.db.query("plannedContents").withIndex("by_recipe_status_publishAt", (q) => q.eq("recipeId", recipeId).eq("status", "proposed")).collect(),
    ctx.db.query("plannedContents").withIndex("by_recipe_status_publishAt", (q) => q.eq("recipeId", recipeId).eq("status", "approved")).collect(),
  ]);
  return { drafts, unstarted: approved.filter((content) => !content.production) };
}

/**
 * What deleting a recipe does, for the confirmation: the draft contents it deletes, the approved contents not started
 * yet that will no longer run, and the Schedules it pauses.
 */
export const deletionImpact = query({
  args: idArgs,
  handler: async (ctx, args) => {
    if ((await readOwnerId(ctx, args.instanceId)) === null) return null;
    if (!(await ownedRecipe(ctx, args.instanceId, args.recipeId))) return null;
    const schedules = (await schedulesUsingRecipe(ctx, args.recipeId)).map((s) => ({ scheduleId: s._id, type: s.type }));
    const { drafts, unstarted } = await plannedContentsOfRecipe(ctx, args.recipeId);
    return { draftContents: drafts.length, unstartedContents: unstarted.length, schedules };
  },
});

/**
 * Deletes a recipe, its versions and the proposals of draft plans using it, in one transaction. Approved Planned
 * Contents are kept (ADR-108): a started one has its Mission's Recipe Snapshot, an unstarted one is refused at
 * Production Start and becomes an Unmet target. Missions made with it keep their Recipe Snapshot: they run, retry and
 * resume from it, and their Publications stay attributed. The Recipe Proposal that created it stays marked as created
 * (it cannot create a second one).
 */
export const remove = mutation({
  args: idArgs,
  handler: async (ctx, a) => {
    await ownerIdFor(ctx, a.instanceId);
    const recipe = await requireOwnedRecipe(ctx, a.instanceId, a.recipeId);
    // Same transaction as the deletion: a deleted Bundled Recipe is never provisioned again (ADR-105).
    await markBundledRecipeDeleted(ctx, recipe);
    // The Schedules using it pause as "recipe unavailable" and cannot resume until a compatible recipe is set.
    for (const schedule of await schedulesUsingRecipe(ctx, a.recipeId)) await pauseForUnavailableRecipe(ctx, schedule);
    for (const content of (await plannedContentsOfRecipe(ctx, a.recipeId)).drafts) await ctx.db.delete(content._id);
    const versions = await ctx.db.query("productionRecipeVersions").withIndex("by_recipe_version", (q) => q.eq("recipeId", a.recipeId)).collect();
    for (const version of versions) await ctx.db.delete(version._id);
    await ctx.db.delete(a.recipeId);
    return null;
  },
});

/** The Project's recipes with their latest version number. */
export const list = query({
  args: { instanceId: v.string() },
  handler: async (ctx, args) => {
    if ((await readOwnerId(ctx, args.instanceId)) === null) return [];
    const recipes = await ctx.db
      .query("productionRecipes")
      .withIndex("by_instance_target", (q) => q.eq("instanceId", args.instanceId))
      .take(RECIPE_LIST_CAP);
    const imageOf = recipeImageReader(ctx, args.instanceId);
    return await Promise.all(
      recipes.map(async (recipe) => ({ ...recipeView(recipe), ...(await imageOf(recipe)), latestVersion: (await latestVersion(ctx, recipe._id))?.version ?? 0 })),
    );
  },
});

/**
 * The recipes written for one Mission type of one Template: what the Create
 * Mission form offers. Nothing is chosen automatically.
 */
export const listForMissionType = query({
  args: { instanceId: v.string(), templateId: v.string(), missionType: v.string() },
  handler: async (ctx, args) => {
    if ((await readOwnerId(ctx, args.instanceId)) === null) return [];
    const recipes = await ctx.db
      .query("productionRecipes")
      .withIndex("by_instance_target", (q) =>
        q.eq("instanceId", args.instanceId).eq("templateId", args.templateId).eq("missionType", args.missionType),
      )
      .take(RECIPE_LIST_CAP);
    const template = await getTemplateRegistry(ctx).resolve(args.instanceId, args.templateId);
    if (!template || !isTemplateVersionRunnable(template.manifest)) return [];
    const needsValidation = productionOf(template.manifest, args.missionType) !== undefined;
    const imageOf = recipeImageReader(ctx, args.instanceId);
    return await Promise.all(
      recipes.map(async (recipe) => {
        const latest = await latestVersion(ctx, recipe._id);
        return {
          ...originOf(recipe),
          ...(await imageOf(recipe)),
          _id: recipe._id,
          name: recipe.name,
          description: recipe.description,
          latestVersion: latest?.version ?? 0,
          selectable: await selectableOf(ctx, recipe, latest, needsValidation),
        };
      }),
    );
  },
});

/** One recipe with its latest version, or null for a stranger or another Instance's recipe. */
export const get = query({
  args: idArgs,
  handler: async (ctx, args) => {
    if ((await readOwnerId(ctx, args.instanceId)) === null) return null;
    const recipe = await ownedRecipe(ctx, args.instanceId, args.recipeId);
    if (!recipe) return null;
    const latest = await latestVersion(ctx, recipe._id);
    const template = await getTemplateRegistry(ctx).resolve(args.instanceId, recipe.templateId);
    const production = template ? productionOf(template.manifest, recipe.missionType) !== undefined : false;
    return {
      ...recipeView(recipe),
      ...(await recipeImageReader(ctx, args.instanceId)(recipe)),
      // Whether its Mission type is produced through the MCP: its versions then need an accepted validation record.
      production,
      selectable: !!template && isTemplateVersionRunnable(template.manifest) && await selectableOf(ctx, recipe, latest, production),
      latest: latest ? await versionWithValidation(ctx, latest) : null,
    };
  },
});

/**
 * The Technical Recipes a recipe can copy to complete its technical part (ADR-092, #245): the latest version of each
 * Bundled Recipe of the same Template and Mission type that has one. Nothing is converted automatically.
 */
export const listBundledTechnicalRecipes = query({
  args: idArgs,
  handler: async (ctx, args) => {
    if ((await readOwnerId(ctx, args.instanceId)) === null) return [];
    const recipe = await ownedRecipe(ctx, args.instanceId, args.recipeId);
    if (!recipe) return [];
    const siblings = await ctx.db
      .query("productionRecipes")
      .withIndex("by_instance_target", (q) =>
        q.eq("instanceId", args.instanceId).eq("templateId", recipe.templateId).eq("missionType", recipe.missionType),
      )
      .take(RECIPE_LIST_CAP);
    const sources = [];
    for (const sibling of siblings) {
      if (sibling.bundledId === undefined) continue;
      const latest = await latestVersion(ctx, sibling._id);
      if (!latest?.technicalRecipe) continue;
      sources.push({ recipeId: sibling._id, name: sibling.name, version: latest.version, technicalRecipe: latest.technicalRecipe });
    }
    return sources;
  },
});

/** Every version of a recipe, newest first. */
export const listVersions = query({
  args: idArgs,
  handler: async (ctx, args) => {
    if ((await readOwnerId(ctx, args.instanceId)) === null) return [];
    if (!(await ownedRecipe(ctx, args.instanceId, args.recipeId))) return [];
    const versions = await ctx.db
      .query("productionRecipeVersions")
      .withIndex("by_recipe_version", (q) => q.eq("recipeId", args.recipeId))
      .order("desc")
      .take(VERSION_LIST_CAP);
    return await Promise.all(versions.map((version) => versionWithValidation(ctx, version)));
  },
});

/**
 * The Mission types of the Project's installed Templates that declare the
 * creative: what a recipe can be written for.
 */
export const listTargets = query({
  args: { instanceId: v.string() },
  handler: async (ctx, args) => {
    if ((await readOwnerId(ctx, args.instanceId)) === null) return [];
    const current = await ctx.db
      .query("installedTemplates")
      .withIndex("by_project_current_template", (q) => q.eq("projectId", args.instanceId).eq("current", true))
      .take(100);
    const staged = await ctx.db
      .query("installedTemplates")
      .withIndex("by_project_staged", (q) => q.eq("projectId", args.instanceId).eq("staged", true))
      .take(100);
    const templateIds = [...new Set([...current, ...staged].map((row) => row.templateId))];
    const targets: Array<{ templateId: string; templateName: string; missionType: string; label: string }> = [];
    for (const templateId of templateIds) {
      const offered = new Set<string>();
      // Newest version first: a Mission type is offered once, from the newest version that is creative.
      for (const template of await installedVersions(ctx, args.instanceId, templateId)) {
        if (!isTemplateVersionRunnable(template.manifest)) continue;
        for (const type of template.manifest.missionTypes ?? []) {
          if (offered.has(type.type) || !isRecipeTarget(template.manifest, type.type)) continue;
          offered.add(type.type);
          targets.push({ templateId, templateName: template.manifest.name, missionType: type.type, label: type.label });
        }
      }
    }
    return targets;
  },
});
