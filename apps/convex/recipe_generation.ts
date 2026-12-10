import { ConvexError, v } from "convex/values";
import { RUNTIME_WORKSPACE_FILE_DELETE_BATCH } from "@opengroow/protocol";
import { internalQuery, mutation, type MutationCtx, type QueryCtx } from "./_generated/server.js";
import { applyTechnicalRecipeChanges, isSameRecipe } from "@opengroow/agent-templates/recipe-changes";
import type { Doc, Id } from "./_generated/dataModel.js";
import { enqueueCommand } from "./commands.js";
import { ownerIdFor } from "./instance_ownership.js";
import { standaloneResultFilePath, standaloneRunFilePath } from "./source_jobs/job_files.js";
import { isActiveFamily, requireOwnedFamily } from "./creative_families.js";
import { getTemplateRegistry } from "./template_registry.js";
import { RECIPE_TEMPLATE_ID } from "./recipe_agent.js";
import { requireValidTarget } from "./production_recipes.js";
import { latestVersion, ownedRecipe } from "./production_recipe_reads.js";
import { productionOf } from "./recipe_validation_reads.js";
import { buildRecipeGenerationRunFile } from "./recipe_generation_run_file.js";
import { parseRecipeResult, type ParsedProposal } from "./recipe_proposal.js";
import type { RunResult } from "./run_result.js";
import { assertNewRunAllowed, newRunBlock } from "./template_runnable.js";
import {
  MAX_GENERATION_SOURCES,
  isReadableSource,
  MAX_INSTRUCTIONS_LENGTH,
  buildGenerationPin,
  MAX_RECIPE_GENERATION_TRIES,
  RECIPE_GENERATION_TOOLS,
  runInFlight,
  type StartingRecipePin,
} from "./recipe_generation_shared.js";

// Recipe Generation (ADR-087, ADR-104): a Standalone Run of the Recipe Agent that returns at most one Recipe Proposal.
// This module owns the start (with its guards and the per-Agent exclusion), the validation of the result and the
// retry of a refused one. Nothing here creates a Recipe: that is `productionRecipes.create` with a `proposalRunId`.

const SOURCE_SCAN_LIMIT = 500;

/** A family's readable Sources, most recent first (bounded scan). */
async function readableFamilySources(ctx: MutationCtx, instanceId: string, ownerId: string, familyId: Id<"creativeFamilies">): Promise<Doc<"sources">[]> {
  const rows = await ctx.db
    .query("sources")
    .withIndex("by_instance_owner_creativeFamily_createdAt", (q) => q.eq("instanceId", instanceId).eq("ownerId", ownerId).eq("creativeFamilyId", familyId))
    .order("desc")
    .take(SOURCE_SCAN_LIMIT);
  return rows.filter(isReadableSource);
}

/**
 * What a generation reads, resolved once at its start: the Sources the user selected (all of them, or the start is
 * refused) then, up to the limit, the most recent readable Sources of the selected families.
 */
async function resolveSources(ctx: MutationCtx, instanceId: string, ownerId: string, selected: Id<"sources">[], familyIds: Id<"creativeFamilies">[]): Promise<Id<"sources">[]> {
  const explicit = [...new Set(selected)];
  if (explicit.length > MAX_GENERATION_SOURCES) {
    throw new Error(`${explicit.length} Sources are selected, a generation reads at most ${MAX_GENERATION_SOURCES}: unselect some.`);
  }
  const [documents, familySources] = await Promise.all([
    Promise.all(explicit.map((id) => ctx.db.get(id))),
    Promise.all(
      [...new Set(familyIds)].map(async (familyId) => {
        const family = await requireOwnedFamily(ctx, instanceId, familyId);
        if (!isActiveFamily(family)) throw new Error("This Creative Family is archived: its Sources cannot be selected.");
        return await readableFamilySources(ctx, instanceId, ownerId, familyId);
      }),
    ),
  ]);
  explicit.forEach((id, i) => {
    const source = documents[i];
    if (!source || source.instanceId !== instanceId || source.ownerId !== ownerId) throw new Error(`Source ${id} is not a Source of this Project`);
    if (!isReadableSource(source)) throw new Error(`Source ${id} is not ready or is excluded: an Agent cannot read it.`);
  });
  const fromFamilies = new Map<Id<"sources">, number>(familySources.flat().map((source) => [source._id, source.capturedAt]));
  const taken = new Set(explicit);
  const room = [...fromFamilies].filter(([id]) => !taken.has(id)).sort((a, b) => b[1] - a[1]).slice(0, MAX_GENERATION_SOURCES - explicit.length);
  return [...explicit, ...room.map(([id]) => id)];
}

/** A refusal of `generateRecipe` the dashboard tells apart by its code; `message` is the text to show. */
export type RecipeGenerationRefusal =
  | { code: "no_recipe_agent"; message: string }
  | { code: "recipe_agent_outdated"; message: string }
  | { code: "agent_busy"; message: string };

const refuse = (refusal: RecipeGenerationRefusal) => new ConvexError(refusal);

/**
 * The Project's active Recipe Agent, selected by its Template id (ADR-104): another Agent declaring the same tools is
 * never selected. Refused when there is none, or when its Template release lacks a generation tool.
 */
async function recipeAgent(ctx: MutationCtx, instanceId: string): Promise<Doc<"projectAgents">> {
  const agent = await ctx.db
    .query("projectAgents")
    .withIndex("by_instance_template", (q) => q.eq("instanceId", instanceId).eq("templateId", RECIPE_TEMPLATE_ID))
    .unique();
  if (!agent || agent.status !== "active" || agent.workspaceKey === undefined) {
    throw refuse({ code: "no_recipe_agent", message: "No active Recipe Agent in this Project: a Recipe Generation runs on it. Activate the Recipe Agent." });
  }
  const template = await getTemplateRegistry(ctx).resolve(instanceId, agent.templateId);
  const declared = new Set((template?.manifest.mcpServers ?? []).flatMap((server) => server.internal?.tools ?? []));
  const missing = RECIPE_GENERATION_TOOLS.filter((tool) => !declared.has(tool));
  if (missing.length > 0) {
    throw refuse({
      code: "recipe_agent_outdated",
      message: `The Recipe Agent's Template does not declare ${missing.join(", ")}: update the Recipe Agent to its latest release.`,
    });
  }
  return agent;
}

/**
 * The Starting Recipe of a new generation (ADR-104), pinned at its latest version: a recipe of the Project with a
 * version and a valid target. A recipe to modify must be a Custom Recipe, and the change request is required.
 */
async function startingRecipePin(
  ctx: MutationCtx,
  instanceId: string,
  args: { adaptFromRecipeId?: Id<"productionRecipes">; modifyRecipeId?: Id<"productionRecipes">; idea?: string; sourceCount: number; familyCount: number },
): Promise<StartingRecipePin> {
  if (args.adaptFromRecipeId && args.modifyRecipeId) throw new Error("A Recipe Generation starts from one Starting Recipe: adapt a recipe or modify one, not both.");
  const recipeId = args.adaptFromRecipeId ?? args.modifyRecipeId;
  if (!recipeId) throw new Error("A Recipe Generation starts from an existing recipe, its Starting Recipe: pick the recipe to adapt or to modify.");
  const use = args.modifyRecipeId ? ("modify" as const) : ("adapt" as const);
  const recipe = await ownedRecipe(ctx, instanceId, recipeId);
  if (!recipe) throw new Error("Production Recipe not found");
  if (use === "modify") {
    if (recipe.bundledId !== undefined) throw new Error("A Bundled Recipe cannot be changed: it comes from its Template. Adapt it or duplicate it to get a Custom Recipe you can change.");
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
  return {
    recipeId: recipe._id,
    versionId: version._id,
    version: version.version,
    use,
    ...(use === "modify" ? { name: recipe.name, description: recipe.description } : {}),
  };
}

/**
 * Asks the Recipe Agent for a Recipe Proposal from a Starting Recipe (ADR-104): Adapt (`adaptFromRecipeId`, a Bundled
 * or Custom Recipe, for a new Custom Recipe) or Modify (`modifyRecipeId`, a Custom Recipe, for its next version), with a
 * free idea and/or Sources (a Creative Family is only a shortcut that selects several). Returns the Run, shown as the
 * generation.
 */
export const generateRecipe = mutation({
  args: {
    instanceId: v.string(),
    idea: v.optional(v.string()),
    sourceIds: v.optional(v.array(v.id("sources"))),
    familyIds: v.optional(v.array(v.id("creativeFamilies"))),
    instructions: v.optional(v.string()),
    adaptFromRecipeId: v.optional(v.id("productionRecipes")),
    // `idea` is then the change request; the result is its next Version, never a change to a Version.
    modifyRecipeId: v.optional(v.id("productionRecipes")),
  },
  handler: async (ctx, args): Promise<{ runId: Id<"runs"> }> => {
    const ownerId = await ownerIdFor(ctx, args.instanceId);
    const instructions = args.instructions?.trim();
    if (instructions && instructions.length > MAX_INSTRUCTIONS_LENGTH) {
      throw new Error(`The additional instructions are limited to ${MAX_INSTRUCTIONS_LENGTH} characters.`);
    }
    const idea = args.idea?.trim() || undefined;
    if (!args.adaptFromRecipeId && !args.modifyRecipeId) {
      throw new Error("A Recipe Generation starts from an existing recipe, its Starting Recipe: pick the recipe to adapt or to modify.");
    }
    const sourceIds = await resolveSources(ctx, args.instanceId, ownerId, args.sourceIds ?? [], args.familyIds ?? []);
    const startingRecipe = await startingRecipePin(ctx, args.instanceId, {
      ...args,
      idea,
      sourceCount: sourceIds.length,
      familyCount: args.familyIds?.length ?? 0,
    });
    const agent = await recipeAgent(ctx, args.instanceId);
    await assertNewRunAllowed(ctx, args.instanceId, agent.templateId);
    if (await runInFlight(ctx, args.instanceId, agent.templateId)) throw refuse({ code: "agent_busy", message: "Agent busy: it is working on another Run, try again when it is done." });
    const now = Date.now();
    const input = { idea, sourceIds, instructions, startingRecipe };
    const runId = await ctx.db.insert("runs", {
      ownerId,
      instanceId: args.instanceId,
      templateId: agent.templateId,
      agentName: agent.openclawAgentName ?? agent.templateId,
      sessionKey: "",
      status: "pending",
      createdAt: now,
      updatedAt: now,
      recipeGeneration: buildGenerationPin(input, { tryCount: 1 }),
    });
    await ctx.db.patch(runId, { sessionKey: `mega-run-${runId}`, recipeGeneration: buildGenerationPin(input, { tryCount: 1, generationId: runId }) });
    return { runId };
  },
});

/**
 * A generation has ended (its last try settled, with no retry left): deletes the run file and the result file of every
 * try from the Agent's workspace, as a settled SourceJob does, through one background workspace command queued in the
 * settling transaction. The result is already on the Run by then. Missing files are fine; best effort.
 */
async function scheduleGenerationFilesCleanup(ctx: MutationCtx, run: Doc<"runs">): Promise<void> {
  if (!("recipeGeneration" in run) || !run.recipeGeneration) return;
  const agent = await ctx.db
    .query("projectAgents")
    .withIndex("by_instance_template", (q) => q.eq("instanceId", run.instanceId).eq("templateId", run.templateId))
    .unique();
  if (!agent?.workspaceKey) return;
  const generationId = run.recipeGeneration.generationId ?? run._id;
  const tries = await ctx.db.query("runs").withIndex("by_generation", (q) => q.eq("recipeGeneration.generationId", generationId)).take(MAX_RECIPE_GENERATION_TRIES + 1);
  const runIds = new Set<Id<"runs">>([run._id, ...tries.map((t) => t._id)]);
  await enqueueCommand(ctx, {
    instanceId: run.instanceId,
    type: RUNTIME_WORKSPACE_FILE_DELETE_BATCH,
    payload: { workspaceKey: agent.workspaceKey, filePaths: [...runIds].flatMap((id) => [standaloneRunFilePath(id), standaloneResultFilePath(id)]) },
  });
}

/**
 * A Recipe Generation Run failed or was cancelled (the caller already marked it failed or cancelled). When `reasons`
 * are given (a refused or unreadable result) and the budget allows, the next try is inserted here, in the same
 * mutation, so the Agent's lock is never released between two tries. Otherwise the generation ends, nothing was
 * created, and its workspace files are deleted.
 */
export async function failRecipeGenerationRun(ctx: MutationCtx, run: Doc<"runs">, reasons?: string[]): Promise<void> {
  if (!("recipeGeneration" in run) || !run.recipeGeneration) return;
  const pin = run.recipeGeneration;
  if (!reasons || pin.tryCount >= MAX_RECIPE_GENERATION_TRIES) {
    await scheduleGenerationFilesCleanup(ctx, run);
    return;
  }
  // ADR-091: the next try is a new Run, refused on an outdated Template; this try is the last one and says why.
  const block = await newRunBlock(ctx, run.instanceId, run.templateId);
  if (block) {
    const settled = await ctx.db.get(run._id);
    await ctx.db.patch(run._id, { errorMessage: settled?.errorMessage ? `${settled.errorMessage} Not retried: ${block}` : block });
    await scheduleGenerationFilesCleanup(ctx, run);
    return;
  }
  const now = Date.now();
  const runId = await ctx.db.insert("runs", {
    ownerId: run.ownerId,
    instanceId: run.instanceId,
    templateId: run.templateId,
    agentName: run.agentName,
    sessionKey: "",
    status: "pending",
    createdAt: now,
    updatedAt: now,
    resumedFromRunId: run._id,
    recipeGeneration: buildGenerationPin({ idea: pin.idea, sourceIds: pin.sourceIds ?? [], instructions: pin.instructions, startingRecipe: pin.startingRecipe }, { tryCount: pin.tryCount + 1, generationId: pin.generationId ?? run._id, feedback: reasons.join("\n") }),
  });
  await ctx.db.patch(runId, { sessionKey: `mega-run-${runId}` });
}

type StartingRecipe = { recipe: Doc<"productionRecipes">; version: Doc<"productionRecipeVersions"> };

/** The Starting Recipe at its pinned version, or null when the recipe or that version was deleted since the start. */
async function pinnedStartingRecipe(ctx: Pick<QueryCtx, "db">, pin: StartingRecipePin): Promise<StartingRecipe | null> {
  const [recipe, version] = await Promise.all([ctx.db.get(pin.recipeId), ctx.db.get(pin.versionId)]);
  return recipe && version ? { recipe, version } : null;
}

/** Whether the Starting Recipe's Mission type is produced through an MCP, so it takes a Technical Recipe (ADR-092). */
async function isProductionTarget(ctx: Pick<QueryCtx, "db">, instanceId: string, recipe: Doc<"productionRecipes">): Promise<boolean> {
  const template = await getTemplateRegistry(ctx as QueryCtx).resolve(instanceId, recipe.templateId);
  return template ? productionOf(template.manifest, recipe.missionType) !== undefined : false;
}

/**
 * The Technical Recipe of a proposal: the Agent's changes applied to the pinned version (ADR-104). A Mission type that
 * is not produced through an MCP takes no Technical Recipe, so no change either.
 */
function changedTechnicalRecipe(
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

/** What the validation action needs: the Starting Recipe's target and pinned Technical Recipe, or null once deleted. */
export const startingRecipeForValidation = internalQuery({
  args: { runId: v.id("runs") },
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run || !("recipeGeneration" in run) || !run.recipeGeneration) return null;
    const starting = await pinnedStartingRecipe(ctx, run.recipeGeneration.startingRecipe);
    if (!starting) return null;
    return {
      instanceId: run.instanceId,
      templateId: starting.recipe.templateId,
      missionType: starting.recipe.missionType,
      production: await isProductionTarget(ctx, run.instanceId, starting.recipe),
      technicalRecipe: starting.version.technicalRecipe ?? {},
    };
  },
});

/**
 * What makes a proposal unacceptable beyond its shape: the Starting Recipe's target, the changes, the Sources it
 * cites, and a result identical to the Starting Recipe. Returns the complete Technical Recipe when there is no problem.
 */
async function proposalProblems(
  ctx: MutationCtx,
  run: Doc<"runs">,
  given: readonly Id<"sources">[],
  starting: StartingRecipe,
  proposal: ParsedProposal,
): Promise<{ problems: string[]; technicalRecipe?: Record<string, unknown> }> {
  const problems: string[] = [];
  let technicalRecipe: Record<string, unknown> | undefined;
  try {
    await requireValidTarget(ctx, run.instanceId, starting.recipe.templateId, starting.recipe.missionType);
    const changed = changedTechnicalRecipe(await isProductionTarget(ctx, run.instanceId, starting.recipe), starting, proposal.technicalRecipeChanges);
    if (changed.ok) technicalRecipe = changed.technicalRecipe;
    else problems.push(...changed.problems);
  } catch (error) {
    problems.push(`target: ${error instanceof Error ? error.message : String(error)}`);
  }
  const cited = [...new Set(proposal.sourceIds)];
  const documents = await Promise.all(
    cited.map((raw) => {
      const id = ctx.db.normalizeId("sources", raw);
      return id ? ctx.db.get(id) : null;
    }),
  );
  const givenIds = new Set<string>(given);
  cited.forEach((raw, i) => {
    const source = documents[i];
    if (!source || source.instanceId !== run.instanceId || source.ownerId !== run.ownerId) problems.push(`sourceIds: ${raw} is not a Source of this Project`);
    else if (!givenIds.has(source._id)) problems.push(`sourceIds: ${raw} is not among the Sources of this generation`);
    else if (!isReadableSource(source)) problems.push(`sourceIds: ${raw} is not a ready, non-excluded Source`);
  });
  if (problems.length === 0) {
    const pin = "recipeGeneration" in run && run.recipeGeneration ? run.recipeGeneration.startingRecipe : undefined;
    const before = {
      name: pin?.name ?? starting.recipe.name,
      description: pin?.description ?? starting.recipe.description,
      technicalRecipe: starting.version.technicalRecipe,
      instructions: starting.version.instructions,
      constraints: starting.version.constraints,
    };
    if (isSameRecipe(before, { ...proposal, technicalRecipe })) {
      problems.push(
        "The proposal is identical to the Starting Recipe: change what the owner's intention needs (a Technical Recipe value, the name, the description, the instructions or the constraints), or return no opportunity.",
      );
    }
  }
  return { problems, ...(technicalRecipe ? { technicalRecipe } : {}) };
}

/**
 * The result file of a Recipe Generation Run (an envelope): validated as a whole, then stored on the Run as
 * `{ proposal }` (complete: the changes applied to the pinned version, the Starting Recipe's target and pin) or
 * `{ no_opportunity }`. An invalid result fails the Run, stores nothing and, within the tries budget, starts a new Run
 * with the reasons. A Starting Recipe deleted since the start fails the generation without retry. A Run already settled
 * is left as it is.
 */
export async function settleRecipeGenerationRun(
  ctx: MutationCtx,
  run: Doc<"runs">,
  result: RunResult,
  envelope: unknown,
  /** The result of local schema validation in the action that persists the proposal. */
  recipeValidation?: { issues?: string[]; unavailable?: string },
): Promise<void> {
  if (run.status === "completed" || run.status === "failed" || run.status === "cancelled") return;
  if (!("recipeGeneration" in run) || !run.recipeGeneration) return;
  const now = Date.now();
  const pin = run.recipeGeneration.startingRecipe;
  const starting = await pinnedStartingRecipe(ctx, pin);
  if (!starting) {
    // Not the Agent's fault: no retry, nothing stored.
    await ctx.db.patch(run._id, { status: "failed", errorMessage: "starting_recipe_deleted: The Starting Recipe was deleted during the generation: nothing can be proposed from it.", completedAt: now, updatedAt: now });
    await failRecipeGenerationRun(ctx, run);
    return;
  }
  const parsed = envelope === undefined ? ({ ok: false, errors: ["The Run returned no Recipe Generation result."] as string[] } as const) : parseRecipeResult(envelope);
  const checked = parsed.ok && parsed.kind === "proposal" ? await proposalProblems(ctx, run, run.recipeGeneration.sourceIds ?? [], starting, parsed.proposal) : undefined;
  const errors: string[] = checked ? checked.problems : parsed.ok ? [] : parsed.errors;
  if (recipeValidation?.unavailable && errors.length === 0) {
    // Not the Agent's fault: no retry, nothing stored.
    await ctx.db.patch(run._id, { status: "failed", errorMessage: `validation_unavailable: ${recipeValidation.unavailable}`, completedAt: now, updatedAt: now });
    await failRecipeGenerationRun(ctx, run);
    return;
  }
  if (recipeValidation?.issues?.length) errors.push(...recipeValidation.issues);
  if (!parsed.ok || errors.length > 0) {
    await ctx.db.patch(run._id, { status: "failed", errorMessage: `invalid_result: ${errors.join(" ")}`, completedAt: now, updatedAt: now });
    await failRecipeGenerationRun(ctx, run, errors);
    return;
  }
  let recipeProposal;
  if (parsed.kind === "proposal") {
    const { technicalRecipeChanges: _changes, ...editorial } = parsed.proposal;
    recipeProposal = {
      proposal: {
        ...editorial,
        templateId: starting.recipe.templateId,
        missionType: starting.recipe.missionType,
        ...(checked?.technicalRecipe ? { technicalRecipe: checked.technicalRecipe } : {}),
        ...(starting.version.prompt ? { prompt: starting.version.prompt } : {}),
        startingRecipe: pin,
      },
    };
  } else {
    recipeProposal = { no_opportunity: { reason: parsed.reason, ...(parsed.details ? { details: parsed.details } : {}) } };
  }
  await ctx.db.patch(run._id, { status: "completed", result, recipeProposal, completedAt: now, updatedAt: now });
  await scheduleGenerationFilesCleanup(ctx, run);
}

export const isRecipeGenerationRun = internalQuery({
  args: { runId: v.id("runs") },
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    return run !== null && "recipeGeneration" in run && run.recipeGeneration !== undefined;
  },
});

/** What dispatching a Recipe Generation Run needs; everything comes from the Run's pin. */
export const loadDispatchInputs = internalQuery({
  args: { runId: v.id("runs") },
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run || !("recipeGeneration" in run) || !run.recipeGeneration) return null;
    const agent = await ctx.db
      .query("projectAgents")
      .withIndex("by_instance_template", (q) => q.eq("instanceId", run.instanceId).eq("templateId", run.templateId))
      .unique();
    if (!agent?.workspaceKey) return null;
    return {
      run: { _id: run._id, agentName: run.agentName, sessionKey: run.sessionKey },
      workspaceKey: agent.workspaceKey,
      instanceId: run.instanceId,
      templateId: run.templateId,
      runFile: buildRecipeGenerationRunFile({
        idea: run.recipeGeneration.idea,
        sourceCount: run.recipeGeneration.sourceIds?.length ?? 0,
        instructions: run.recipeGeneration.instructions,
        feedback: run.recipeGeneration.feedback,
        startingRecipe: { recipeId: run.recipeGeneration.startingRecipe.recipeId, use: run.recipeGeneration.startingRecipe.use },
      }),
    };
  },
});
