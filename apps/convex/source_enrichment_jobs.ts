import { openClawAgentSlug } from "@opengroow/agent-templates";
import type { AgentTemplate } from "@opengroow/agent-templates";
import { RUNTIME_WORKSPACE_FILE_DELETE_BATCH } from "@opengroow/protocol";
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel.js";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server.js";
import { enqueueCommand } from "./commands.js";
import {
  activeEnrichmentAgent,
  NO_ENRICHMENT_AGENT,
  SOURCE_ENRICHMENT_JOB_TYPE,
  type EnrichmentAgent,
} from "./enrichment_agent.js";
import { syncJobsWithAgentStatus } from "./jobs.js";
import { skipJobOnOutdatedTemplate } from "./jobs_outdated.js";
import type { RunResult } from "./run_result.js";
import { computeNextRunAt, frequencyOf } from "./schedules/frequency.js";
import { declaredEnrichment, resolveSource, templateHasEnrichment } from "./source_enrichment.js";
import { buildEnrichmentRunFile } from "./source_jobs/enrichment_run_file.js";
import { jobResultFilePath, jobRunFilePath } from "./source_jobs/job_files.js";
import { analysisEntrySchema, validateSourceWrite } from "./source_schema.js";
import { hasUsableMarketing } from "./source_scoring.js";
import { getTemplateRegistry } from "./template_registry.js";
import { newRunBlock } from "./template_runnable.js";

// The `source_enrichment` Job (ADR-095): one publication per Run, chaining until none is waiting. An attempt is a
// handoff of the analysis to an external job, then a second execution that writes its output onto the Source.

/** The first attempt and three retries, then the Source is `failed`. */
export const MAX_ENRICHMENT_ATTEMPTS = 4;

/** How far back the files of a chain of executions are deleted once the Job goes idle. */
const CLEANUP_CHAIN_LIMIT = 200;

const IN_FLIGHT_RUN_STATUSES: ReadonlySet<Doc<"runs">["status"]> = new Set(["pending", "dispatching", "running", "awaiting_job"]);

type EnrichmentRuntime = {
  inFlightRunId?: Id<"runs">;
  inFlightSourceId?: Id<"sources">;
  runNowRequestedAt?: number;
  runNowRestorePaused?: boolean;
};

/** What an execution leaves for the one that follows it. */
type Handoff = { sourceRef?: Id<"sources">; output?: Record<string, unknown> };

function runtimeOf(job: Doc<"jobs">): EnrichmentRuntime {
  return (job.runtime ?? {}) as EnrichmentRuntime;
}

function canAnalyse(template: AgentTemplate, sourceId: string): boolean {
  return templateHasEnrichment(template, sourceId);
}

/**
 * Whether a Source is a publication the Enrichment Agent completes: a shared type
 * (ADR-095), unless its writer still hands off the analysis itself.
 */
export async function isEnrichable(ctx: QueryCtx, source: Doc<"sources">): Promise<boolean> {
  const resolved = await resolveSource(ctx, source.instanceId, source.templateId, source.sourceId);
  if (!resolved?.shared) return false;
  const writer = await getTemplateRegistry(ctx).resolve(source.instanceId, source.templateId);
  return !templateHasEnrichment(writer, source.sourceId);
}

/**
 * The Project's Enrichment Agent able to analyse this publication type now, or a
 * refusal shown to the user as is.
 */
export async function requireEnrichmentAgent(
  ctx: QueryCtx,
  instanceId: string,
  type: { sourceId: string; label: string },
): Promise<EnrichmentAgent> {
  const active = await activeEnrichmentAgent(ctx, instanceId);
  if (!active) throw new ConvexError(NO_ENRICHMENT_AGENT);
  const block = await newRunBlock(ctx, instanceId, active.agent.templateId);
  if (block) throw new ConvexError(block);
  if (!canAnalyse(active.template, type.sourceId)) {
    throw new ConvexError(`The Enrichment Agent (${active.template.manifest.name}) cannot analyse ${type.label} publications.`);
  }
  return active;
}

async function findJob(ctx: MutationCtx, agent: Doc<"projectAgents">): Promise<Doc<"jobs"> | null> {
  return await ctx.db
    .query("jobs")
    .withIndex("by_instance_type_template", (q) =>
      q.eq("instanceId", agent.instanceId).eq("type", SOURCE_ENRICHMENT_JOB_TYPE).eq("templateId", agent.templateId),
    )
    .unique();
}

async function nextWaiting(ctx: MutationCtx, instanceId: string, template: AgentTemplate): Promise<Doc<"sources"> | null> {
  for await (const source of ctx.db
    .query("sources")
    .withIndex("by_instance_status_capturedAt", (q) => q.eq("instanceId", instanceId).eq("status", "processing"))) {
    if (canAnalyse(template, source.sourceId) && (await isEnrichable(ctx, source))) return source;
  }
  return null;
}

async function insertRun(
  ctx: MutationCtx,
  job: Doc<"jobs">,
  agent: Doc<"projectAgents">,
  sourceId: Id<"sources">,
  resumedFromRunId?: Id<"runs">,
): Promise<void> {
  const now = Date.now();
  const runId = await ctx.db.insert("runs", {
    jobId: job._id,
    ownerId: job.ownerId,
    instanceId: job.instanceId,
    templateId: job.templateId,
    agentName: agent.openclawAgentName ?? openClawAgentSlug(job.templateId),
    sessionKey: "",
    status: "pending",
    createdAt: now,
    updatedAt: now,
    ...(resumedFromRunId ? { resumedFromRunId } : {}),
  });
  await ctx.db.patch(runId, { sessionKey: `mega-run-${runId}` });
  const current = (await ctx.db.get(job._id))!;
  await ctx.db.patch(job._id, {
    latestRunId: runId,
    lastRunAt: now,
    runtime: { ...runtimeOf(current), inFlightRunId: runId, inFlightSourceId: sourceId },
    updatedAt: now,
  });
}

async function hasRunInFlight(ctx: MutationCtx, job: Doc<"jobs">): Promise<boolean> {
  const runId = runtimeOf(job).inFlightRunId;
  const run = runId ? await ctx.db.get(runId) : null;
  return run !== null && IN_FLIGHT_RUN_STATUSES.has(run.status);
}

/**
 * Starts the Job at once on the waiting publications, as a manual submission and
 * a retry do, even when its daily recurrence is paused. A Run in flight is left
 * alone: it chains to them.
 */
export async function startEnrichment(ctx: MutationCtx, { agent, template }: EnrichmentAgent): Promise<void> {
  let job = await findJob(ctx, agent);
  if (!job) {
    await syncJobsWithAgentStatus(ctx, agent);
    job = await findJob(ctx, agent);
  }
  if (!job || (await hasRunInFlight(ctx, job))) return;
  const source = await nextWaiting(ctx, job.instanceId, template);
  if (source) await insertRun(ctx, job, agent, source._id);
}

/** Deletes the run file and the result files of the executions chained up to `lastRunId`. */
async function cleanupFiles(ctx: MutationCtx, job: Doc<"jobs">, lastRunId: Id<"runs">): Promise<void> {
  const agent = await ctx.db
    .query("projectAgents")
    .withIndex("by_instance_template", (q) => q.eq("instanceId", job.instanceId).eq("templateId", job.templateId))
    .unique();
  if (!agent?.workspaceKey) return;
  const filePaths = [jobRunFilePath(job._id)];
  let runId: Id<"runs"> | undefined = lastRunId;
  while (runId && filePaths.length <= CLEANUP_CHAIN_LIMIT) {
    filePaths.push(jobResultFilePath(job._id, runId));
    runId = (await ctx.db.get(runId))?.resumedFromRunId;
  }
  await enqueueCommand(ctx, {
    instanceId: job.instanceId,
    type: RUNTIME_WORKSPACE_FILE_DELETE_BATCH,
    payload: { workspaceKey: agent.workspaceKey, filePaths },
  });
}

async function goIdle(ctx: MutationCtx, jobId: Id<"jobs">, lastRunId: Id<"runs">, error?: string): Promise<void> {
  const job = (await ctx.db.get(jobId))!;
  await ctx.db.patch(jobId, {
    runtime: { ...runtimeOf(job), inFlightRunId: undefined, inFlightSourceId: undefined },
    lastOutcome: error === undefined ? "succeeded" : "failed",
    lastError: error,
    updatedAt: Date.now(),
  });
  await cleanupFiles(ctx, job, lastRunId);
}

/** The Job's Enrichment Agent when it may start a new Run (ADR-091), or why not. */
async function runnableAgentOf(ctx: MutationCtx, job: Doc<"jobs">): Promise<EnrichmentAgent | { error: string }> {
  const active = await activeEnrichmentAgent(ctx, job.instanceId);
  if (!active || active.agent.templateId !== job.templateId) return { error: "Agent is not active" };
  const block = await newRunBlock(ctx, job.instanceId, job.templateId);
  return block ? { error: block } : active;
}

/** One execution is over: chain to the next waiting publication, else go idle with its outcome. */
async function advance(ctx: MutationCtx, job: Doc<"jobs">, runId: Id<"runs">, error?: string): Promise<void> {
  const active = await runnableAgentOf(ctx, job);
  if ("error" in active) {
    await goIdle(ctx, job._id, runId, error ?? active.error);
    return;
  }
  const next = await nextWaiting(ctx, job.instanceId, active.template);
  if (!next) {
    await goIdle(ctx, job._id, runId, error);
    return;
  }
  await ctx.db.patch(job._id, { lastOutcome: error === undefined ? "succeeded" : "failed", lastError: error });
  await insertRun(ctx, job, active.agent, next._id, runId);
}

/** Counts one failed attempt on a Source; past the retries it is `failed` with this reason. */
async function failAttempt(ctx: MutationCtx, source: Doc<"sources">, reason: string): Promise<void> {
  const attempts = (source.enrichment?.attempts ?? 0) + 1;
  await ctx.db.patch(source._id, attempts < MAX_ENRICHMENT_ATTEMPTS
    ? { enrichment: { attempts, lastError: reason } }
    : { status: "failed", ingestionError: reason, enrichment: undefined });
}

/** The Job and pinned Source of an execution still in flight; null once the Job moved on. */
async function inFlight(ctx: MutationCtx, run: { _id: Id<"runs">; jobId?: unknown }) {
  const job = run.jobId ? await ctx.db.get(run.jobId as Id<"jobs">) : null;
  if (!job || job.type !== SOURCE_ENRICHMENT_JOB_TYPE || runtimeOf(job).inFlightRunId !== run._id) return null;
  const sourceId = runtimeOf(job).inFlightSourceId;
  const stored = sourceId ? await ctx.db.get(sourceId) : null;
  // Deleted or settled meanwhile: nothing left to write, the Job just goes on.
  return { job, source: stored?.status === "processing" ? stored : null };
}

/** The analysis output this execution was resumed with, if it writes `source`. */
async function analysisOutputOf(ctx: QueryCtx, run: Pick<Doc<"runs">, "resumedFromRunId">, sourceId: Id<"sources">) {
  const previous = run.resumedFromRunId ? await ctx.db.get(run.resumedFromRunId) : null;
  const handoff = previous?.intermediateResult as Handoff | undefined;
  return handoff?.sourceRef === sourceId ? handoff.output : undefined;
}

/** Merges nested objects; any other new value replaces the stored one. */
function merge(stored: unknown, added: unknown): unknown {
  const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);
  if (!isObject(stored) || !isObject(added)) return added;
  const out: Record<string, unknown> = { ...stored };
  for (const [key, value] of Object.entries(added)) out[key] = key in out ? merge(out[key], value) : value;
  return out;
}

/** Completes the Source with the Agent's entry, or says why it cannot. */
async function writeAnalysis(ctx: MutationCtx, source: Doc<"sources">, entries: unknown[]): Promise<string | null> {
  const parsed = analysisEntrySchema.safeParse(entries[0]);
  if (entries.length !== 1 || !parsed.success || parsed.data.id !== source._id) {
    const detail = parsed.success ? "" : `: ${parsed.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; ")}`;
    return `The result must hold exactly one entry for Source ${source._id}${detail}`;
  }
  const resolved = await resolveSource(ctx, source.instanceId, source.templateId, source.sourceId);
  if (!resolved) return `Source type "${source.sourceId}" is no longer declared`;
  const raw = parsed.data.raw ?? source.raw;
  const validation = validateSourceWrite(resolved.declaration, {
    templateId: source.templateId,
    sourceId: source.sourceId,
    common: {
      origin: source.origin,
      capturedAt: source.capturedAt,
      marketing: { ...source.marketing, ...parsed.data.marketing },
      ...(raw !== undefined ? { raw } : {}),
    },
    analysis: merge(source.analysis ?? {}, parsed.data.analysis ?? {}),
  });
  if (!validation.ok) return validation.errors.join("; ");
  const { common, analysis } = validation.value;
  if (!hasUsableMarketing(common.marketing)) return "marketing: must not be empty";
  await ctx.db.patch(source._id, {
    status: "ready",
    marketing: common.marketing,
    analysis,
    ...(common.raw !== undefined ? { raw: common.raw } : {}),
    enrichment: undefined,
    ingestionError: undefined,
    retryRequested: undefined,
  });
  return null;
}

/** An execution wrote its result file (called from `runs.markCompleted`). */
export async function completeEnrichmentRun(
  ctx: MutationCtx,
  run: Doc<"runs"> & { jobId?: unknown },
  result: RunResult,
  entries: unknown[],
): Promise<void> {
  const current = await inFlight(ctx, run);
  if (!current) return;
  const { job, source } = current;
  let error: string | undefined;
  if (source) {
    if (result.status === "failed") error = `${result.error.code}: ${result.error.message}`;
    else if (!(await analysisOutputOf(ctx, run, source._id))) error = "The Agent returned a result without handing off the analysis job";
    else error = (await writeAnalysis(ctx, source, entries)) ?? undefined;
    if (error !== undefined) await failAttempt(ctx, source, error);
  }
  await advance(ctx, job, run._id, error);
}

/** An execution failed: Agent session, dispatch, unreadable result or poll (called from `runs.markFailed`). */
export async function failEnrichmentRun(ctx: MutationCtx, run: { _id: Id<"runs">; jobId?: unknown }, error: string): Promise<void> {
  const current = await inFlight(ctx, run);
  if (!current) return;
  // A deactivated Agent is not an attempt at this publication.
  const active = await activeEnrichmentAgent(ctx, current.job.instanceId);
  if (current.source && active?.agent.templateId === current.job.templateId) await failAttempt(ctx, current.source, error);
  await advance(ctx, current.job, run._id, error);
}

/** The user stopped the execution: no attempt is counted and nothing is chained. */
export async function cancelEnrichmentRun(ctx: MutationCtx, run: { _id: Id<"runs">; jobId?: unknown }): Promise<void> {
  const current = await inFlight(ctx, run);
  if (current) await goIdle(ctx, current.job._id, run._id, "cancelled");
}

/** The Agent handed off the analysis (called from `runs.markAwaitingJob`): the reason it is refused, or null. */
export async function enrichmentHandoffProblem(
  ctx: MutationCtx,
  run: Doc<"runs"> & { jobId?: unknown },
  job: { serverName: string; jobType: string; sourceRef?: string },
): Promise<string | null> {
  const current = await inFlight(ctx, run);
  if (!current?.source) return "The Source is no longer processing";
  if (job.sourceRef !== current.source._id) return `The handoff must name Source ${current.source._id} in job.sourceRef`;
  if (await analysisOutputOf(ctx, run, current.source._id)) return "The analysis already ran: write its output instead of handing off again";
  const template = await getTemplateRegistry(ctx).resolve(run.instanceId, run.templateId);
  const contract = declaredEnrichment(template, current.source.sourceId)[job.jobType];
  if (!contract || contract.server !== job.serverName) {
    return `The Template declares no analysis "${job.jobType}" on server "${job.serverName}" for "${current.source.sourceId}"`;
  }
  return null;
}

/** The polled analysis job reached a terminal state. */
export const resumeAfterAnalysis = internalMutation({
  args: {
    runId: v.id("runs"),
    outcome: v.union(
      v.object({ kind: v.literal("completed"), output: v.record(v.string(), v.any()) }),
      v.object({
        kind: v.literal("failed"),
        sourceStatus: v.union(v.literal("failed"), v.literal("unavailable")),
        message: v.string(),
      }),
    ),
  },
  handler: async (ctx, args): Promise<null> => {
    const run = await ctx.db.get(args.runId);
    // A Stop or a timeout may have ended the Run since it was polled.
    if (!run || run.status !== "awaiting_job") return null;
    const current = await inFlight(ctx, run);
    if (!current) return null;
    const { job, source } = current;
    const { outcome } = args;
    const now = Date.now();
    await ctx.db.patch(run._id, {
      status: "resumed",
      completedAt: now,
      updatedAt: now,
      ...(source && outcome.kind === "completed" ? { intermediateResult: { sourceRef: source._id, output: outcome.output } } : {}),
    });
    if (!source) {
      await advance(ctx, job, run._id);
    } else if (outcome.kind === "completed") {
      const active = await runnableAgentOf(ctx, job);
      if ("error" in active) await goIdle(ctx, job._id, run._id, active.error);
      else await insertRun(ctx, job, active.agent, source._id, run._id);
    } else {
      // An unavailable publication stays so: retrying the same analysis cannot help.
      if (outcome.sourceStatus === "unavailable") {
        await ctx.db.patch(source._id, { status: "unavailable", ingestionError: outcome.message, enrichment: undefined });
      } else {
        await failAttempt(ctx, source, outcome.message);
      }
      await advance(ctx, job, run._id, outcome.message);
    }
    return null;
  },
});

/** The user's Retry of a failed publication: its attempts start over and the Job starts at once. */
export async function retryEnrichment(ctx: MutationCtx, source: Doc<"sources">): Promise<void> {
  const active = await requireEnrichmentAgent(ctx, source.instanceId, source);
  await ctx.db.patch(source._id, { status: "processing", ingestionError: undefined, enrichment: undefined, retryRequested: undefined });
  await startEnrichment(ctx, active);
}

/** Cron entry and Run Now: starts the due Jobs on their waiting publications. */
export const tick = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const [activeDue, manualDue] = await Promise.all([
      ctx.db
        .query("jobs")
        .withIndex("by_type_state_nextRun", (q) => q.eq("type", SOURCE_ENRICHMENT_JOB_TYPE).eq("state", "active").lte("nextRunAt", now))
        .take(100),
      ctx.db
        .query("jobs")
        .withIndex("by_type_runNowAt", (q) => q.eq("type", SOURCE_ENRICHMENT_JOB_TYPE).gte("runNowAt", 0).lte("runNowAt", now))
        .take(100),
    ]);
    for (const job of new Map([...activeDue, ...manualDue].map((row) => [row._id, row])).values()) {
      const manualRun = job.runNowAt !== undefined;
      if (job.state === "paused" && !manualRun) continue;
      if (await skipJobOnOutdatedTemplate(ctx, job, now)) continue;
      const nextRunAt = computeNextRunAt(frequencyOf(job), job.timezone, now);

      if (await hasRunInFlight(ctx, job)) {
        await ctx.db.patch(job._id, { lastOutcome: "skipped", nextRunAt, updatedAt: now });
        continue;
      }
      const active = await runnableAgentOf(ctx, job);
      const source = "error" in active ? null : await nextWaiting(ctx, job.instanceId, active.template);
      if (!("error" in active) && source) await insertRun(ctx, job, active.agent, source._id);

      const started = (await ctx.db.get(job._id))!;
      const { runNowRequestedAt: _requested, runNowRestorePaused, ...runtime } = runtimeOf(started);
      await ctx.db.patch(job._id, {
        runtime,
        runNowAt: undefined,
        ...(runNowRestorePaused ? { state: "paused" as const } : {}),
        ...(source ? {} : {
          lastRunAt: now,
          lastOutcome: "error" in active ? "failed" as const : "succeeded" as const,
          lastError: "error" in active ? active.error : undefined,
        }),
        nextRunAt,
        updatedAt: now,
      });
    }
  },
});

/** What the dispatcher needs to launch one execution. */
export const loadDispatchInputs = internalQuery({
  args: { runId: v.id("runs") },
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    const jobId = (run as { jobId?: Id<"jobs"> } | null)?.jobId;
    const job = jobId ? await ctx.db.get(jobId) : null;
    if (!run || !job || job.type !== SOURCE_ENRICHMENT_JOB_TYPE || runtimeOf(job).inFlightRunId !== run._id) return null;
    const sourceId = runtimeOf(job).inFlightSourceId;
    const source = sourceId ? await ctx.db.get(sourceId) : null;
    const active = await activeEnrichmentAgent(ctx, run.instanceId);
    if (!source || !active?.agent.workspaceKey || active.agent.templateId !== run.templateId) return null;
    const resolved = await resolveSource(ctx, source.instanceId, source.templateId, source.sourceId);
    const instructions = active.template.manifest.jobTypes?.find((row) => row.type === SOURCE_ENRICHMENT_JOB_TYPE)?.agentsMd;
    if (!resolved || !instructions) return null;
    return {
      run: { _id: run._id, agentName: run.agentName, sessionKey: run.sessionKey },
      workspaceKey: active.agent.workspaceKey,
      instanceId: run.instanceId,
      templateId: run.templateId,
      sourceId: source._id,
      runFile: buildEnrichmentRunFile({
        instructions,
        declaration: resolved.declaration,
        source: { id: source._id, origin: source.origin, marketing: source.marketing, analysis: source.analysis },
        contracts: declaredEnrichment(active.template, source.sourceId),
        output: await analysisOutputOf(ctx, run, source._id),
        previousError: source.enrichment?.lastError,
      }),
    };
  },
});

export const isSourceEnrichmentRun = internalQuery({
  args: { runId: v.id("runs") },
  handler: async (ctx, args) => {
    const jobId = ((await ctx.db.get(args.runId)) as { jobId?: Id<"jobs"> } | null)?.jobId;
    return jobId !== undefined && (await ctx.db.get(jobId))?.type === SOURCE_ENRICHMENT_JOB_TYPE;
  },
});

/** The Source an execution awaiting its analysis job is pinned to. */
export const pinnedSource = internalQuery({
  args: { runId: v.id("runs") },
  handler: async (ctx, args) => {
    const jobId = ((await ctx.db.get(args.runId)) as { jobId?: Id<"jobs"> } | null)?.jobId;
    const job = jobId ? await ctx.db.get(jobId) : null;
    const sourceId = job ? runtimeOf(job).inFlightSourceId : undefined;
    const source = sourceId ? await ctx.db.get(sourceId) : null;
    return source ? { sourceId: source.sourceId } : null;
  },
});
