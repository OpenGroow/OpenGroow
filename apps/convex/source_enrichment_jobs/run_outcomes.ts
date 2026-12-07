import type { Doc } from "../_generated/dataModel.js";
import type { MutationCtx } from "../_generated/server.js";
import { activeEnrichmentAgent } from "../enrichment_agent.js";
import type { RunResult } from "../run_result.js";
import { declaredEnrichment } from "../source_enrichment.js";
import { getTemplateRegistry } from "../template_registry.js";
import { advance, analysisOutputOf, goIdle, inFlight, insertRun, runnableAgentOf } from "./chain.js";
import { failAttempt } from "./queue.js";
import { writeAnalysis } from "./write_analysis.js";

// What each way an execution ends does to its Source and to the chain (ADR-095).

export type AnalysisOutcome =
  | { kind: "completed"; output: Record<string, unknown> }
  | { kind: "failed"; sourceStatus: "failed" | "unavailable"; message: string };

/** An execution wrote its result file (called from `runs.markCompleted`). */
export async function completeEnrichmentRun(
  ctx: MutationCtx,
  run: Doc<"runs">,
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
export async function failEnrichmentRun(ctx: MutationCtx, run: Doc<"runs">, error: string): Promise<void> {
  const current = await inFlight(ctx, run);
  if (!current) return;
  // A deactivated Agent is not an attempt at this publication.
  const active = await activeEnrichmentAgent(ctx, current.job.instanceId);
  if (current.source && active?.agent.templateId === current.job.templateId) await failAttempt(ctx, current.source, error);
  await advance(ctx, current.job, run._id, error);
}

/** The user stopped the execution: no attempt is counted and nothing is chained. */
export async function cancelEnrichmentRun(ctx: MutationCtx, run: Doc<"runs">): Promise<void> {
  const current = await inFlight(ctx, run);
  if (current) await goIdle(ctx, current.job._id, run._id, "cancelled");
}

/** The Agent handed off the analysis (called from `runs.markAwaitingJob`): the reason it is refused, or null. */
export async function enrichmentHandoffProblem(
  ctx: MutationCtx,
  run: Doc<"runs">,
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
export async function settleAnalysis(ctx: MutationCtx, run: Doc<"runs">, outcome: AnalysisOutcome): Promise<void> {
  const current = await inFlight(ctx, run);
  if (!current) return;
  const { job, source } = current;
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
}
