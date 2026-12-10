import { ConvexError, v } from "convex/values";
import { RUNTIME_WORKSPACE_FILE_DELETE_BATCH } from "@opengroow/protocol";
import { internalQuery, mutation, type MutationCtx } from "./_generated/server.js";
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
import { parseRecipeResult } from "./recipe_proposal.js";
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
 * Asks the Recipe Agent for a Recipe Proposal from a free idea and/or Sources (a Creative Family is only a shortcut
 * that selects several). Returns the Run, shown as the generation.
 */
export const generateRecipe = mutation({
  args: {
    instanceId: v.string(),
    idea: v.optional(v.string()),
    sourceIds: v.optional(v.array(v.id("sources"))),
    familyIds: v.optional(v.array(v.id("creativeFamilies"))),
    instructions: v.optional(v.string()),
    // ADR-092: change an existing recipe. `idea` is then the change request; the result is its next Version, never a change to a Version.
    baseRecipeId: v.optional(v.id("productionRecipes")),
  },
  handler: async (ctx, args): Promise<{ runId: Id<"runs"> }> => {
    const ownerId = await ownerIdFor(ctx, args.instanceId);
    const instructions = args.instructions?.trim();
    if (instructions && instructions.length > MAX_INSTRUCTIONS_LENGTH) {
      throw new Error(`The additional instructions are limited to ${MAX_INSTRUCTIONS_LENGTH} characters.`);
    }
    const idea = args.idea?.trim() || undefined;
    const sourceIds = await resolveSources(ctx, args.instanceId, ownerId, args.sourceIds ?? [], args.familyIds ?? []);
    if (args.baseRecipeId) {
      const base = await ownedRecipe(ctx, args.instanceId, args.baseRecipeId);
      if (!base) throw new Error("Production Recipe not found");
      if (base.bundledId !== undefined) throw new Error("A Bundled Recipe cannot be changed: it comes from its Template. Duplicate it to get a Custom Recipe you can change.");
      if (!idea) throw new Error("Describe the change you want to make to this recipe.");
      if (!(await latestVersion(ctx, base._id))) throw new Error("This Production Recipe has no version to change");
    } else if (!idea && sourceIds.length === 0) throw new Error("A Recipe Generation needs a free idea or at least one Source that is ready.");
    const agent = await recipeAgent(ctx, args.instanceId);
    await assertNewRunAllowed(ctx, args.instanceId, agent.templateId);
    if (await runInFlight(ctx, args.instanceId, agent.templateId)) throw refuse({ code: "agent_busy", message: "Agent busy: it is working on another Run, try again when it is done." });
    const now = Date.now();
    const input = { idea, sourceIds, instructions, ...(args.baseRecipeId ? { baseRecipeId: args.baseRecipeId } : {}) };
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
    recipeGeneration: buildGenerationPin({ idea: pin.idea, sourceIds: pin.sourceIds ?? [], instructions: pin.instructions, baseRecipeId: pin.baseRecipeId },{ tryCount: pin.tryCount + 1, generationId: pin.generationId ?? run._id, feedback: reasons.join("\n") }),
  });
  await ctx.db.patch(runId, { sessionKey: `mega-run-${runId}` });
}

/** What makes a proposal unacceptable beyond its shape: its target and the Sources it cites. */
async function proposalProblems(ctx: MutationCtx, run: Doc<"runs">, given: readonly Id<"sources">[], proposal: { templateId: string; missionType: string; sourceIds: string[]; technicalRecipe?: unknown; baseRecipeId?: string }): Promise<string[]> {
  const problems: string[] = [];
  let targetValid = true;
  try {
    await requireValidTarget(ctx, run.instanceId, proposal.templateId, proposal.missionType);
  } catch (error) {
    targetValid = false;
    problems.push(`target: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (targetValid) {
    // ADR-092: a Mission type produced through an MCP takes a complete Technical Recipe, and only such a type does.
    const template = await getTemplateRegistry(ctx).resolve(run.instanceId, proposal.templateId);
    const production = template ? productionOf(template.manifest, proposal.missionType) : undefined;
    if (production && proposal.technicalRecipe === undefined) problems.push("technicalRecipe: required for this Mission type: write the complete Technical Recipe, valid against the effective input schema of the production tool (list_mission_types).");
    if (!production && proposal.technicalRecipe !== undefined) problems.push("technicalRecipe: this Mission type is not produced through a production server and takes no Technical Recipe.");
  }
  const pinnedBase = "recipeGeneration" in run ? run.recipeGeneration?.baseRecipeId : undefined;
  if (pinnedBase) {
    const base = await ctx.db.get(pinnedBase);
    if (base && (base.templateId !== proposal.templateId || base.missionType !== proposal.missionType)) {
      problems.push(`target: a change of "${base.name}" keeps its target (${base.templateId}, ${base.missionType}).`);
    }
  } else if (proposal.baseRecipeId !== undefined) {
    problems.push("baseRecipeId: this generation changes no existing recipe, leave it out.");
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
  return problems;
}

/**
 * The result file of a Recipe Generation Run (an envelope): validated as a whole, then stored on the Run as
 * `{ proposal }` or `{ no_opportunity }`. An invalid result fails the Run, stores nothing and, within the tries budget,
 * starts a new Run with the reasons. A Run already settled is left as it is.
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
  const parsed = envelope === undefined ? ({ ok: false, errors: ["The Run returned no Recipe Generation result."] as string[] } as const) : parseRecipeResult(envelope);
  const errors: string[] = parsed.ok && parsed.kind === "proposal"
    ? await proposalProblems(ctx, run, run.recipeGeneration.sourceIds ?? [], parsed.proposal)
    : parsed.ok ? [] : parsed.errors;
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
  const recipeProposal = parsed.kind === "proposal"
    ? { proposal: { ...parsed.proposal, ...(run.recipeGeneration.baseRecipeId ? { baseRecipeId: run.recipeGeneration.baseRecipeId } : {}) } }
    : { no_opportunity: { reason: parsed.reason, ...(parsed.details ? { details: parsed.details } : {}) } };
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
      runFile: buildRecipeGenerationRunFile({ idea: run.recipeGeneration.idea, sourceCount: run.recipeGeneration.sourceIds?.length ?? 0, instructions: run.recipeGeneration.instructions, feedback: run.recipeGeneration.feedback, ...(run.recipeGeneration.baseRecipeId ? { baseRecipeId: run.recipeGeneration.baseRecipeId } : {}) }),
    };
  },
});
