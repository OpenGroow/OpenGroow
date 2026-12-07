import { openClawAgentSlug } from "@opengroow/agent-templates";
import { RUNTIME_WORKSPACE_FILE_DELETE_BATCH } from "@opengroow/protocol";
import type { Doc, Id } from "../_generated/dataModel.js";
import type { MutationCtx, QueryCtx } from "../_generated/server.js";
import { enqueueCommand } from "../commands.js";
import { activeEnrichmentAgent, SOURCE_ENRICHMENT_JOB_TYPE, type EnrichmentAgent } from "../enrichment_agent.js";
import { runParent } from "../run_parent.js";
import { jobResultFilePath, jobRunFilePath } from "../source_jobs/job_files.js";
import { newRunBlock } from "../template_runnable.js";
import { nextWaiting } from "./queue.js";

// The executions of the `source_enrichment` Job: each is pinned to one Source and chains to the next (ADR-095).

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

export function runtimeOf(job: Doc<"jobs">): EnrichmentRuntime {
  return (job.runtime ?? {}) as EnrichmentRuntime;
}

/** The `source_enrichment` Job a Run is an execution of, or null. */
export async function enrichmentJobOf(ctx: QueryCtx, run: Doc<"runs"> | null): Promise<Doc<"jobs"> | null> {
  const parent = run ? runParent(run) : null;
  const job = parent?.kind === "job" ? await ctx.db.get(parent.jobId) : null;
  return job?.type === SOURCE_ENRICHMENT_JOB_TYPE ? job : null;
}

/** The Source the Job's execution in flight is pinned to, unless it was deleted. */
export async function pinnedSourceOf(ctx: QueryCtx, job: Doc<"jobs">): Promise<Doc<"sources"> | null> {
  const sourceId = runtimeOf(job).inFlightSourceId;
  return sourceId ? await ctx.db.get(sourceId) : null;
}

/** The Job and pinned Source of an execution still in flight; null once the Job moved on. */
export async function inFlight(ctx: QueryCtx, run: Doc<"runs">) {
  const job = await enrichmentJobOf(ctx, run);
  if (!job || runtimeOf(job).inFlightRunId !== run._id) return null;
  const stored = await pinnedSourceOf(ctx, job);
  // Deleted or settled meanwhile: nothing left to write, the Job just goes on.
  return { job, source: stored?.status === "processing" ? stored : null };
}

/** The analysis output this execution was resumed with, if it writes `source`. */
export async function analysisOutputOf(ctx: QueryCtx, run: Pick<Doc<"runs">, "resumedFromRunId">, sourceId: Id<"sources">) {
  const previous = run.resumedFromRunId ? await ctx.db.get(run.resumedFromRunId) : null;
  const handoff = previous?.intermediateResult as Handoff | undefined;
  return handoff?.sourceRef === sourceId ? handoff.output : undefined;
}

export async function insertRun(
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

export async function hasRunInFlight(ctx: MutationCtx, job: Doc<"jobs">): Promise<boolean> {
  const runId = runtimeOf(job).inFlightRunId;
  const run = runId ? await ctx.db.get(runId) : null;
  return run !== null && IN_FLIGHT_RUN_STATUSES.has(run.status);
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

export async function goIdle(ctx: MutationCtx, jobId: Id<"jobs">, lastRunId: Id<"runs">, error?: string): Promise<void> {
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
export async function runnableAgentOf(ctx: MutationCtx, job: Doc<"jobs">): Promise<EnrichmentAgent | { error: string }> {
  const active = await activeEnrichmentAgent(ctx, job.instanceId);
  if (!active || active.agent.templateId !== job.templateId) return { error: "Agent is not active" };
  const block = await newRunBlock(ctx, job.instanceId, job.templateId);
  return block ? { error: block } : active;
}

/** One execution is over: chain to the next waiting publication, else go idle with its outcome. */
export async function advance(ctx: MutationCtx, job: Doc<"jobs">, runId: Id<"runs">, error?: string): Promise<void> {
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
