import { ConvexError, v } from "convex/values";
import { RUNTIME_WORKSPACE_FILE_DELETE_BATCH } from "@opengroow/protocol";
import { internalQuery, mutation, type MutationCtx, type QueryCtx } from "./_generated/server.js";
import type { Doc, Id } from "./_generated/dataModel.js";
import { enqueueCommand } from "./commands.js";
import { ownerIdFor } from "./instance_ownership.js";
import { standaloneResultFilePath, standaloneRunFilePath } from "./source_jobs/job_files.js";
import { activeFamilies } from "./creative_families.js";
import { MAX_FAMILY_SUGGESTION_SOURCES } from "./family_suggestion_limits.js";
import { buildFamilySuggestionRunFile } from "./family_suggestion_run_file.js";
import { familyLookups, parseClassificationProposal, type ProposalFamily, type ProposalOutcome } from "./classification_proposal.js";
import { SOURCE_TEMPLATE_ID } from "./source_agent.js";
import { getTemplateRegistry } from "./template_registry.js";
import type { RunResult } from "./run_result.js";
import { assertNewRunAllowed, newRunBlock } from "./template_runnable.js";
import { isReadableSource, MAX_RECIPE_GENERATION_TRIES, runInFlight } from "./recipe_generation_shared.js";

// Family Suggestion (ADR-103): a Standalone Run of the Source Agent that returns one Classification Proposal for a
// batch of unclassified Sources. This module owns the start (the batch, the Agent, the per-Agent exclusion on the Source
// Agent's Runs), the settle and fail hooks of its Runs, their retry and their dispatch inputs. Nothing here creates a
// family or classifies a Source.

/** Tries of one suggestion: the first Run and its retries after a refused result (the Recipe Generation's budget). */
export const MAX_FAMILY_SUGGESTION_TRIES = MAX_RECIPE_GENERATION_TRIES;

/**
 * The most unclassified Sources the default batch reads, across both of its ranges, while it looks for eligible ones
 * (excluded or still processing ones are passed over). It keeps the start well inside a mutation's read limits; past
 * it, the batch is what was found.
 */
export const BATCH_SCAN_BUDGET = 2000;

type Pin = NonNullable<Extract<Doc<"runs">, { familySuggestion?: unknown }>["familySuggestion"]>;
type SuggestionRun = Doc<"runs"> & { familySuggestion: Pin };

export const isSuggestionRun = (run: Doc<"runs"> | null): run is SuggestionRun =>
  run !== null && "familySuggestion" in run && run.familySuggestion !== undefined;

/** A refusal of `suggestFamilies` the page tells apart by its code; `message` is the text to show. */
export type FamilySuggestionRefusal =
  | { code: "too_many_sources"; selected: number; max: number; message: string }
  | { code: "nothing_eligible"; message: string }
  | { code: "agent_busy"; message: string }
  | { code: "not_project_source"; sourceId: string; message: string }
  | { code: "no_source_agent"; message: string }
  | { code: "source_agent_outdated"; message: string };

const refuse = (refusal: FamilySuggestionRefusal) => new ConvexError(refusal);

/** The Internal MCP tools a Family Suggestion reads its batch with; the Source Agent's Template declares them from source@1.6.0. */
export const FAMILY_SUGGESTION_TOOLS = ["list_generation_sources", "get_source"] as const;

/** The Project's active Source Agent, refused when there is none or when its Template release lacks the tools. */
async function sourceAgent(ctx: MutationCtx, instanceId: string): Promise<Doc<"projectAgents">> {
  const agent = await ctx.db
    .query("projectAgents")
    .withIndex("by_instance_template", (q) => q.eq("instanceId", instanceId).eq("templateId", SOURCE_TEMPLATE_ID))
    .unique();
  if (!agent || agent.status !== "active" || agent.workspaceKey === undefined) {
    throw refuse({ code: "no_source_agent", message: "No active Source Agent in this Project: a Family Suggestion runs on it." });
  }
  const template = await getTemplateRegistry(ctx).resolve(instanceId, agent.templateId);
  const declared = new Set((template?.manifest.mcpServers ?? []).flatMap((server) => server.internal?.tools ?? []));
  if (!FAMILY_SUGGESTION_TOOLS.every((tool) => declared.has(tool))) {
    throw refuse({
      code: "source_agent_outdated",
      message: "The Source Agent's Template does not declare list_generation_sources and get_source: a Family Suggestion needs the source@1.6.0 release or later.",
    });
  }
  return agent;
}

/** True for a Source a Family Suggestion may classify: readable and not in a family yet. */
const isEligibleSource = (source: Doc<"sources">) => isReadableSource(source) && source.creativeFamilyId === undefined;

/** The default batch: unclassified eligible Sources never reviewed, newest first, then the ones reviewed longest ago. */
async function defaultBatch(ctx: MutationCtx, instanceId: string, ownerId: string): Promise<Id<"sources">[]> {
  const batch: Id<"sources">[] = [];
  const ranges = [
    ctx.db
      .query("sources")
      .withIndex("by_instance_owner_creativeFamily_reviewed_createdAt", (q) =>
        q.eq("instanceId", instanceId).eq("ownerId", ownerId).eq("creativeFamilyId", undefined).eq("lastClassificationReviewedAt", undefined),
      )
      .order("desc"),
    ctx.db
      .query("sources")
      .withIndex("by_instance_owner_creativeFamily_reviewed_createdAt", (q) =>
        q.eq("instanceId", instanceId).eq("ownerId", ownerId).eq("creativeFamilyId", undefined).gte("lastClassificationReviewedAt", 0),
      )
      .order("asc"),
  ];
  // Each range is read page by page as it is iterated; one budget covers both.
  let scanned = 0;
  for (const range of ranges) {
    for await (const source of range) {
      if (batch.length >= MAX_FAMILY_SUGGESTION_SOURCES || scanned >= BATCH_SCAN_BUDGET) return batch;
      scanned++;
      if (isEligibleSource(source)) batch.push(source._id);
    }
  }
  return batch;
}

/**
 * A selection: its raw length, duplicates included, is refused above the cap before anything is filtered; then only its
 * eligible Sources are kept.
 */
async function selectedBatch(ctx: MutationCtx, instanceId: string, ownerId: string, selected: Id<"sources">[]): Promise<{ sourceIds: Id<"sources">[]; leftOut: number }> {
  if (selected.length > MAX_FAMILY_SUGGESTION_SOURCES) {
    const message = `${selected.length} Sources are selected, a Family Suggestion reads at most ${MAX_FAMILY_SUGGESTION_SOURCES}: unselect some.`;
    throw refuse({ code: "too_many_sources", selected: selected.length, max: MAX_FAMILY_SUGGESTION_SOURCES, message });
  }
  const unique = [...new Set(selected)];
  const documents = await Promise.all(unique.map((id) => ctx.db.get(id)));
  const sourceIds: Id<"sources">[] = [];
  unique.forEach((id, i) => {
    const source = documents[i];
    if (!source || source.instanceId !== instanceId || source.ownerId !== ownerId) {
      throw refuse({ code: "not_project_source", sourceId: id, message: `Source ${id} is not a Source of this Project` });
    }
    if (isEligibleSource(source)) sourceIds.push(id);
  });
  return { sourceIds, leftOut: unique.length - sourceIds.length };
}

/**
 * Asks the Source Agent for a Classification Proposal of the selected Sources, or by default of up to 50 unclassified
 * ones. `leftOut` counts the selected Sources that are not eligible (still processing, excluded, already classified).
 */
export const suggestFamilies = mutation({
  args: { instanceId: v.string(), sourceIds: v.optional(v.array(v.id("sources"))) },
  handler: async (ctx, args): Promise<{ runId: Id<"runs">; sourceCount: number; leftOut: number }> => {
    const ownerId = await ownerIdFor(ctx, args.instanceId);
    const { sourceIds, leftOut } = args.sourceIds && args.sourceIds.length > 0
      ? await selectedBatch(ctx, args.instanceId, ownerId, args.sourceIds)
      : { sourceIds: await defaultBatch(ctx, args.instanceId, ownerId), leftOut: 0 };
    if (sourceIds.length === 0) throw refuse({ code: "nothing_eligible", message: "No unclassified Source is ready to classify: wait for the Sources being processed, or select others." });
    const agent = await sourceAgent(ctx, args.instanceId);
    await assertNewRunAllowed(ctx, args.instanceId, agent.templateId);
    if (await runInFlight(ctx, args.instanceId, agent.templateId)) throw refuse({ code: "agent_busy", message: "Agent busy: it is working on another Run, try again when it is done." });
    const now = Date.now();
    const runId = await ctx.db.insert("runs", {
      ownerId,
      instanceId: args.instanceId,
      templateId: agent.templateId,
      agentName: agent.openclawAgentName ?? agent.templateId,
      sessionKey: "",
      status: "pending",
      createdAt: now,
      updatedAt: now,
      familySuggestion: { sourceIds, tryCount: 1 },
    });
    await ctx.db.patch(runId, { sessionKey: `mega-run-${runId}`, familySuggestion: { sourceIds, tryCount: 1, generationId: runId } });
    return { runId, sourceCount: sourceIds.length, leftOut };
  },
});

/** The Project Agent a Family Suggestion Run runs on, or null. */
const runAgent = (ctx: Pick<QueryCtx, "db">, run: SuggestionRun) =>
  ctx.db
    .query("projectAgents")
    .withIndex("by_instance_template", (q) => q.eq("instanceId", run.instanceId).eq("templateId", run.templateId))
    .unique();

/** A suggestion has ended (its last try settled): deletes every try's run and result files, best effort. */
async function scheduleSuggestionFilesCleanup(ctx: MutationCtx, run: SuggestionRun): Promise<void> {
  const agent = await runAgent(ctx, run);
  if (!agent?.workspaceKey) return;
  const generationId = run.familySuggestion.generationId ?? run._id;
  const tries = await ctx.db.query("runs").withIndex("by_suggestion_generation", (q) => q.eq("familySuggestion.generationId", generationId)).take(MAX_FAMILY_SUGGESTION_TRIES + 1);
  const runIds = new Set<Id<"runs">>([run._id, ...tries.map((t) => t._id)]);
  await enqueueCommand(ctx, {
    instanceId: run.instanceId,
    type: RUNTIME_WORKSPACE_FILE_DELETE_BATCH,
    payload: { workspaceKey: agent.workspaceKey, filePaths: [...runIds].flatMap((id) => [standaloneRunFilePath(id), standaloneResultFilePath(id)]) },
  });
}

/**
 * A Family Suggestion Run failed or was cancelled (the caller already marked it). With `reasons` (a refused or
 * unreadable result) and tries left, the next try is inserted in the same mutation, so the Agent's lock is never
 * released between two tries. Otherwise the suggestion ends: the previous proposal, if any, stays waiting.
 */
export async function failFamilySuggestionRun(ctx: MutationCtx, run: Doc<"runs">, reasons?: string[]): Promise<void> {
  if (!isSuggestionRun(run)) return;
  const pin = run.familySuggestion;
  if (!reasons || pin.tryCount >= MAX_FAMILY_SUGGESTION_TRIES) {
    await scheduleSuggestionFilesCleanup(ctx, run);
    return;
  }
  const block = await newRunBlock(ctx, run.instanceId, run.templateId);
  if (block) {
    const settled = await ctx.db.get(run._id);
    await ctx.db.patch(run._id, { errorMessage: settled?.errorMessage ? `${settled.errorMessage} Not retried: ${block}` : block });
    await scheduleSuggestionFilesCleanup(ctx, run);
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
    familySuggestion: { sourceIds: pin.sourceIds, tryCount: pin.tryCount + 1, generationId: pin.generationId ?? run._id, feedback: reasons.join("\n") },
  });
  await ctx.db.patch(runId, { sessionKey: `mega-run-${runId}` });
}

/**
 * Validates the result file of a Family Suggestion Run against its pinned batch and the Instance's families the result
 * refers to, read now and directly: each cited family by id (so one archived since the start is refused), and the
 * family, archived included, holding the slug of each proposed new family. Returns the proposal to store, or the reasons.
 */
export async function validateClassificationResult(ctx: MutationCtx, run: SuggestionRun, envelope: unknown): Promise<ProposalOutcome> {
  const { familyIds, slugs } = familyLookups(envelope);
  const families: ProposalFamily[] = [];
  for (const raw of familyIds) {
    const id = ctx.db.normalizeId("creativeFamilies", raw);
    const family = id ? await ctx.db.get(id) : null;
    if (family && family.instanceId === run.instanceId) families.push(family);
  }
  for (const slug of slugs) {
    const family = await ctx.db.query("creativeFamilies").withIndex("by_instance_slug", (q) => q.eq("instanceId", run.instanceId).eq("slug", slug)).first();
    if (family) families.push(family);
  }
  return parseClassificationProposal(envelope, { batch: run.familySuggestion.sourceIds, families });
}

/**
 * The result file of a Family Suggestion Run: validated, then stored on the Run as its `classificationProposal`. A real
 * proposal becomes the waiting one; a "no suggestion" leaves the waiting proposal alone ({@link pendingReviews}). A refused result fails the Run and, within the tries budget, starts the next try with the
 * reasons. A Run already settled is left as it is.
 */
export async function settleFamilySuggestionRun(ctx: MutationCtx, run: Doc<"runs">, result: RunResult, envelope: unknown): Promise<void> {
  if (run.status === "completed" || run.status === "failed" || run.status === "cancelled") return;
  if (!isSuggestionRun(run)) return;
  const now = Date.now();
  const outcome = await validateClassificationResult(ctx, run, envelope);
  if (!outcome.ok) {
    await ctx.db.patch(run._id, { status: "failed", errorMessage: `invalid_result: ${outcome.errors.join(" ")}`, completedAt: now, updatedAt: now });
    await failFamilySuggestionRun(ctx, run, outcome.errors);
    return;
  }
  await ctx.db.patch(run._id, { status: "completed", result, classificationProposal: outcome.proposal, completedAt: now, updatedAt: now });
  await scheduleSuggestionFilesCleanup(ctx, run);
}

/** True for a completed Family Suggestion the user has neither applied nor marked as reviewed. */
export const awaitsReview = (run: SuggestionRun): boolean => !("reviewedAt" in run && run.reviewedAt !== undefined);

/**
 * The Instance's latest completed Family Suggestion, or null, whatever its result; {@link pendingReviews} tells what
 * waits for review. One bounded read per try number, since only one try of a suggestion completes.
 */
export async function latestCompletedSuggestion(ctx: Pick<QueryCtx, "db">, instanceId: string): Promise<SuggestionRun | null> {
  let latest: SuggestionRun | null = null;
  for (let tryCount = 1; tryCount <= MAX_FAMILY_SUGGESTION_TRIES; tryCount++) {
    const run = await ctx.db
      .query("runs")
      .withIndex("by_instance_suggestion_try_status_completed", (q) => q.eq("instanceId", instanceId).eq("familySuggestion.tryCount", tryCount).eq("status", "completed"))
      .order("desc")
      .first();
    if (isSuggestionRun(run) && (latest === null || (run.completedAt ?? 0) > (latest.completedAt ?? 0))) latest = run;
  }
  return latest;
}

/** True for a completed Family Suggestion whose result is a real proposal, not a "no suggestion". */
export const isProposalRun = (run: SuggestionRun): boolean => "classificationProposal" in run && run.classificationProposal?.kind === "proposal";

/** The Instance's latest completed Family Suggestion whose result is of `kind`, or null: one indexed read. */
const latestCompletedOfKind = async (ctx: Pick<QueryCtx, "db">, instanceId: string, kind: "proposal" | "no_suggestion"): Promise<SuggestionRun | null> => {
  const run = await ctx.db
    .query("runs")
    .withIndex("by_instance_proposal_kind_status_completed", (q) => q.eq("instanceId", instanceId).eq("classificationProposal.kind", kind).eq("status", "completed"))
    .order("desc")
    .first();
  return isSuggestionRun(run) ? run : null;
};

/**
 * What waits for the user's review on an Instance (ADR-103). `proposal`: the latest completed suggestion whose result is
 * a real proposal, while it {@link awaitsReview}; a newer real proposal replaces it, a newer "no suggestion" does not,
 * and an older one never comes back. `noSuggestion`: the latest completed "no suggestion" when it is newer than that
 * proposal and not reviewed; it is marked as reviewed on its own. Two indexed reads, whatever completed in between.
 */
export async function pendingReviews(ctx: Pick<QueryCtx, "db">, instanceId: string): Promise<{ proposal: SuggestionRun | null; noSuggestion: SuggestionRun | null }> {
  const latestProposal = await latestCompletedOfKind(ctx, instanceId, "proposal");
  const latestNone = await latestCompletedOfKind(ctx, instanceId, "no_suggestion");
  const noneIsLatest = (none: SuggestionRun) => latestProposal === null || (none.completedAt ?? 0) > (latestProposal.completedAt ?? 0);
  return {
    proposal: latestProposal && awaitsReview(latestProposal) ? latestProposal : null,
    noSuggestion: latestNone && noneIsLatest(latestNone) && awaitsReview(latestNone) ? latestNone : null,
  };
}

export const isFamilySuggestionRun = internalQuery({
  args: { runId: v.id("runs") },
  handler: async (ctx, args) => isSuggestionRun(await ctx.db.get(args.runId)),
});

/** What dispatching a Family Suggestion Run needs; the batch comes from the Run's pin, the families are read now. */
export const loadDispatchInputs = internalQuery({
  args: { runId: v.id("runs") },
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!isSuggestionRun(run)) return null;
    const agent = await runAgent(ctx, run);
    if (!agent?.workspaceKey) return null;
    return {
      run: { _id: run._id, agentName: run.agentName, sessionKey: run.sessionKey },
      workspaceKey: agent.workspaceKey,
      instanceId: run.instanceId,
      templateId: run.templateId,
      runFile: buildFamilySuggestionRunFile({
        sourceCount: run.familySuggestion.sourceIds.length,
        families: (await activeFamilies(ctx, run.instanceId)).map((family) => ({ id: family._id as string, name: family.name, description: family.description })),
        ...(run.familySuggestion.feedback ? { feedback: run.familySuggestion.feedback } : {}),
      }),
    };
  },
});
