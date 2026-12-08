import { ConvexError, v } from "convex/values";
import type { Doc } from "./_generated/dataModel.js";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server.js";
import {
  activeEnrichmentAgent,
  NO_ENRICHMENT_AGENT,
  SOURCE_ENRICHMENT_JOB_TYPE,
  type EnrichmentAgent,
} from "./enrichment_agent.js";
import { syncJobsWithAgentStatus } from "./jobs.js";
import { skipJobOnOutdatedTemplate } from "./jobs_outdated.js";
import { computeNextRunAt, frequencyOf } from "./schedules/frequency.js";
import { declaredEnrichment, resolveSource, templateHasEnrichment } from "./source_enrichment.js";
import {
  analysisOutputOf,
  enrichmentJobOf,
  hasRunInFlight,
  insertRun,
  pinnedSourceOf,
  runnableAgentOf,
  runtimeOf,
} from "./source_enrichment_jobs/chain.js";
import { nextWaiting } from "./source_enrichment_jobs/queue.js";
import { settleAnalysis } from "./source_enrichment_jobs/run_outcomes.js";
import { buildEnrichmentRunFile } from "./source_jobs/enrichment_run_file.js";
import { newRunBlock } from "./template_runnable.js";

// The `source_enrichment` Job (ADR-095): one publication per Run, chaining until none is waiting. An attempt is a
// handoff of the analysis to an external job, then a second execution that writes its output onto the Source.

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
  if (!templateHasEnrichment(active.template, type.sourceId)) {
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
    if (run?.status === "awaiting_job") await settleAnalysis(ctx, run, args.outcome);
    return null;
  },
});

/** The user's Retry of a failed publication: its attempts start over and the Job starts at once. */
export async function retryEnrichment(ctx: MutationCtx, source: Doc<"sources">): Promise<void> {
  const active = await requireEnrichmentAgent(ctx, source.instanceId, source);
  await ctx.db.patch(source._id, { status: "processing", ingestionError: undefined, enrichment: undefined, retryRequested: undefined });
  await startEnrichment(ctx, active);
}

/** The patch that clears a Run Now request and puts a Job it was asked of while paused back to paused. */
function consumedRunNow(job: Doc<"jobs">) {
  const { runNowRequestedAt: _requested, runNowRestorePaused, ...runtime } = runtimeOf(job);
  return { runtime, runNowAt: undefined, ...(runNowRestorePaused ? { state: "paused" as const } : {}) };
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
        // The chain in flight answers a Run Now: the request is consumed, so it is not skipped again.
        await ctx.db.patch(job._id, { ...consumedRunNow(job), lastOutcome: "skipped", nextRunAt, updatedAt: now });
        continue;
      }
      const active = await runnableAgentOf(ctx, job);
      const source = "error" in active ? null : await nextWaiting(ctx, job.instanceId, active.template);
      if (!("error" in active) && source) await insertRun(ctx, job, active.agent, source._id);

      const started = (await ctx.db.get(job._id))!;
      await ctx.db.patch(job._id, {
        ...consumedRunNow(started),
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
    const job = await enrichmentJobOf(ctx, run);
    if (!run || !job || runtimeOf(job).inFlightRunId !== run._id) return null;
    const source = await pinnedSourceOf(ctx, job);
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
  handler: async (ctx, args) => (await enrichmentJobOf(ctx, await ctx.db.get(args.runId))) !== null,
});

/** The Source an execution awaiting its analysis job is pinned to. */
export const pinnedSource = internalQuery({
  args: { runId: v.id("runs") },
  handler: async (ctx, args) => {
    const job = await enrichmentJobOf(ctx, await ctx.db.get(args.runId));
    const source = job ? await pinnedSourceOf(ctx, job) : null;
    return source ? { sourceId: source.sourceId } : null;
  },
});
