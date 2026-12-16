import type { ActionCtx } from "../_generated/server.js";
import { internal } from "../_generated/api.js";
import {
  fetchExternalJobStatus,
  withExternalJobConnection,
  TransientExternalJobPollError,
  type ExternalJobPollResult,
} from "../mission_dispatcher/external_job_poll_node.js";
import { loadProjectAgentApiKey, type AwaitingJobRun } from "../mission_dispatcher/awaiting_job.js";
import { decideSourceEnrichmentPoll } from "../mission_dispatcher/external_job_polling.js";
import { declaredEnrichment } from "../source_enrichment.js";
import { resolveTemplateMcpEndpoint } from "../mcp_endpoint.js";
import { getTemplateRegistry } from "../template_registry.js";
import { errorMessage } from "../mission_dispatcher/error_message.js";
import { forgetPollError, keepPollError, withPollError } from "../mission_dispatcher/poll_error.js";

type EnrichmentOutcome =
  | { kind: "completed"; output: Record<string, unknown> }
  | { kind: "failed"; sourceStatus: "failed" | "unavailable"; message: string };

/**
 * Poll the external job a SourceJob execution handed off for a Source (issue
 * #533, ADR-051): the Source-side twin of `pollExternalJobRun`, on the same
 * engine (`fetchExternalJobStatus`, `decideSourceEnrichmentPoll` over the
 * shared `classifyJobPoll`).
 *
 * Every terminal outcome goes through `source_jobs.resumeAfterEnrichment`,
 * which ends the awaiting Run `resumed` and either resumes the SourceJob with a
 * new execution or, after a failure with nothing else to do, settles it.
 * Only a handoff that cannot be tied to one of the Agent's Sources (no or wrong
 * `job.sourceRef`) fails the Run, and with it the SourceJob.
 */
export async function pollSourceEnrichmentRun(
  ctx: ActionCtx,
  run: AwaitingJobRun,
  opts: { timedOut: boolean; maxMs: number },
): Promise<void> {
  const failRun = (message: string) =>
    ctx.runMutation(internal.runs.markFailed, { runId: run._id, code: "external_job_poll_failed", message });

  const jobType = run.mcpJob?.jobType;
  const jobId = run.mcpJob?.jobId;
  const sourceRef = run.mcpJob?.sourceRef;
  if (!run.mcpJob || jobId === undefined) {
    await failRun("awaiting_job run is missing its External Job pointer");
    return;
  }
  const source = sourceRef
    ? await ctx.runQuery(internal.sources.getForEnrichment, {
        sourceRef,
        instanceId: run.instanceId,
        templateId: run.templateId,
      })
    : null;
  if (!source) {
    await failRun(
      `The enrichment handoff must name a Source of this Agent in job.sourceRef (got ${JSON.stringify(sourceRef ?? null)})`,
    );
    return;
  }

  const resume = (outcome: EnrichmentOutcome) =>
    ctx.runMutation(internal.source_jobs.resumeAfterEnrichment, {
      runId: run._id,
      sourceRef: source._id,
      jobType,
      outcome,
    });

  const outcome = await pollAnalysis(ctx, run, { sourceId: source.sourceId, jobType, jobId }, opts);
  if (outcome) await resume(outcome);
}

/**
 * One poll of the analysis job of a Source, under the contract the polling
 * Run's Template declares for the Source type. `undefined` while it runs.
 */
async function pollAnalysis(
  ctx: ActionCtx,
  run: AwaitingJobRun,
  { sourceId, jobType, jobId }: { sourceId: string; jobType: string | undefined; jobId: string },
  opts: { timedOut: boolean; maxMs: number },
): Promise<EnrichmentOutcome | undefined> {
  const failed = (message: string): EnrichmentOutcome => ({ kind: "failed", sourceStatus: "failed", message });
  // One resolution through the registry (installed Template first): the
  // polling contract and the MCP endpoint polled come from the same Template.
  const template = await getTemplateRegistry(ctx).resolve(run.instanceId, run.templateId);
  const contract = jobType !== undefined ? declaredEnrichment(template, sourceId)[jobType] : undefined;
  if (!template || !contract) {
    return failed(`Template "${run.templateId}" does not declare an enrichment "${jobType}" for Source "${sourceId}"`);
  }

  let job: ExternalJobPollResult;
  try {
    const apiKey = await loadProjectAgentApiKey(ctx, run.instanceId, run.templateId);
    job = await withExternalJobConnection(ctx, run, resolveTemplateMcpEndpoint(template, contract.server, apiKey), (connection) =>
      fetchExternalJobStatus({ connection, contract, jobId }));
  } catch (err) {
    if (err instanceof TransientExternalJobPollError) {
      // Unreachable service: leave the Run awaiting; the timeout is the safety net.
      await keepPollError(ctx, run, err);
      return opts.timedOut ? failed(withPollError(`Enrichment exceeded ${opts.maxMs} ms`, run)) : undefined;
    }
    return failed(`External job status poll failed: ${errorMessage(err)}`);
  }

  await forgetPollError(ctx, run);
  const decision = decideSourceEnrichmentPoll(job, contract, { maxMs: opts.maxMs }, opts.timedOut);
  if (decision.type === "wait") return undefined;
  if (decision.type === "failed") {
    return { kind: "failed", sourceStatus: decision.sourceStatus, message: decision.message };
  }
  return { kind: "completed", output: decision.output };
}

/** The same poll for an execution of the `source_enrichment` Job (ADR-095). */
export async function pollEnrichmentJobRun(
  ctx: ActionCtx,
  run: AwaitingJobRun,
  opts: { timedOut: boolean; maxMs: number },
): Promise<void> {
  const source = await ctx.runQuery(internal.source_enrichment_jobs.pinnedSource, { runId: run._id });
  const jobId = run.mcpJob?.jobId;
  // A Source deleted meanwhile has nothing left to poll: ending the Run moves the Job on.
  if (!source || jobId === undefined) {
    await ctx.runMutation(internal.runs.markFailed, { runId: run._id, code: "external_job_poll_failed", message: "The Source or its External Job pointer is gone" });
    return;
  }
  const outcome = await pollAnalysis(ctx, run, { sourceId: source.sourceId, jobType: run.mcpJob?.jobType, jobId }, opts);
  if (outcome) await ctx.runMutation(internal.source_enrichment_jobs.resumeAfterAnalysis, { runId: run._id, outcome });
}
