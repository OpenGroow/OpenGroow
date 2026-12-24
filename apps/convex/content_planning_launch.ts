import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server.js";
import { runtimeOf, type ContentPlanningPins, type Runtime } from "./content_planning_shared";

// How a Content Planning Run comes to be (ADR-086). How it ends is in content_planning_runs.

/** A planning Run and the Job it belongs to; each is null when gone. */
export async function planningRunAndJob(ctx: Pick<QueryCtx, "db">, runId: Id<"runs">): Promise<{ run: Doc<"runs"> | null; job: Doc<"jobs"> | null }> {
  const run = await ctx.db.get(runId);
  const jobId = (run as { jobId?: Id<"jobs"> } | null)?.jobId;
  return { run, job: jobId ? await ctx.db.get(jobId) : null };
}

/** Inserts a pending Run of the Job and makes it the Job's in-flight one, with `runtime` and the other `job` fields. */
export async function launchRun(
  ctx: MutationCtx,
  job: Doc<"jobs">,
  now: number,
  run: Pick<Doc<"runs">, "agentName" | "contentPlanning" | "resumedFromRunId">,
  runtime: Runtime,
  jobFields: Partial<Doc<"jobs">>,
): Promise<void> {
  const runId = await ctx.db.insert("runs", {
    jobId: job._id, ownerId: job.ownerId, instanceId: job.instanceId, templateId: job.templateId,
    sessionKey: "", status: "pending", createdAt: now, updatedAt: now,
    agentName: run.agentName,
    ...(run.resumedFromRunId ? { resumedFromRunId: run.resumedFromRunId } : {}),
    ...(run.contentPlanning ? { contentPlanning: run.contentPlanning } : {}),
  });
  await ctx.db.patch(runId, { sessionKey: `mega-run-${runId}` });
  await ctx.db.patch(job._id, { ...jobFields, latestRunId: runId, lastRunAt: now, runtime: { ...runtime, inFlightRunId: runId } });
}

/** The Run asking the Strategy Agent to replace the contents refused by the checks of its plan (ADR-111). */
export async function startReplacementRun(ctx: MutationCtx, job: Doc<"jobs">, agentName: string, pins: ContentPlanningPins): Promise<void> {
  const now = Date.now();
  await launchRun(ctx, job, now, { agentName, contentPlanning: pins }, { ...runtimeOf(job), inFlightTries: 0 }, { lastError: undefined, updatedAt: now });
}
