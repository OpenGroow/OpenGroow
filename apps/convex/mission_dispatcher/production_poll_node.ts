"use node";

import type { ActionCtx } from "../_generated/server.js";
import { internal } from "../_generated/api.js";
import type { AgentTemplate, MissionTypeProduction } from "@opengroow/agent-templates";
import { classifyMcpFailure, McpToolError } from "../mcp_errors.js";
import { resolveTemplateMcpEndpoint } from "../mcp_endpoint.js";
import { loadProjectAgentApiKey, type JobRun } from "./awaiting_job.js";
import { publishDeclarationFor } from "@opengroow/agent-templates";
import { mergePublishResource } from "./publish_resource.js";
import { fetchJobStatus, fetchVideo, type Endpoint, type ProductionVideo, ProductionContractV1Error, submitProductionManifest, type JobError } from "./production_node.js";
import type { PollDecision } from "./external_job_polling.js";
import type { ProductionManifest } from "./production.js";

// Following a Production Job with contract v2 (ADR-093): `get_job_status` then `get_video`, with no declared polling
// contract, no `runId` and no `review.path`. A Job that ended `failed` is final: a retryable error starts a new attempt
// under a new idempotency key, a bounded number of times and after a bounded delay.

/** Jobs a Run may start, the first included. */
export const MAX_PRODUCTION_JOB_ATTEMPTS = 3;
/** The delay before a new attempt: the server's own hint, never more than this, never less than the floor. */
export const MAX_PRODUCTION_RETRY_DELAY_MS = 5 * 60_000;
const MIN_PRODUCTION_RETRY_DELAY_MS = 5_000;

/** The idempotency key of attempt `n`: the Run id for the first, so a Run's first submission is unchanged. */
export function productionAttemptKey(runId: string, attempt: number): string {
  return attempt <= 1 ? runId : `${runId}:${attempt}`;
}

function isTransientPollFailure(err: unknown): boolean {
  return classifyMcpFailure(err) === "transient";
}

/** A failed Job's error, as the Run's failure message. */
function describeJobError(error: JobError | undefined): string {
  if (!error) return "The production Job failed";
  const head = error.message ?? error.errorCode ?? "The production Job failed";
  return [head, error.hint].filter((part) => typeof part === "string" && part !== "").join(" — ");
}

function retryDelayMs(error: JobError | undefined): number {
  return boundedRetryDelayMs(error?.retry?.afterSeconds);
}

/** The delay before a new attempt for a server hint in seconds (also used by the version 4 poller). */
export function boundedRetryDelayMs(seconds: number | undefined): number {
  const wanted = typeof seconds === "number" && Number.isFinite(seconds) ? seconds * 1000 : MIN_PRODUCTION_RETRY_DELAY_MS;
  return Math.min(MAX_PRODUCTION_RETRY_DELAY_MS, Math.max(MIN_PRODUCTION_RETRY_DELAY_MS, wanted));
}

/** Only a transient error (configuration errors never are) that the server marks retryable earns a new attempt. */
function isRetryableJobError(error: JobError | undefined): boolean {
  if (!error || error.isRetryable !== true) return false;
  return error.errorCategory === "external_api" || error.errorCategory === "database";
}

/**
 * The result of a completed Production Job: the video `get_video` returned is the only source of `videoUrl`. The Run is
 * reviewed from its `publishable` when the Mission type declares `publish` (the media merged from the same answer, no
 * second call); otherwise the video travels as the Artifact's display metadata.
 */
export function completeProduction(template: AgentTemplate, run: JobRun, video: ProductionVideo): PollDecision {
  const { mcpJob } = run;
  const base = {
    status: "needs_human_review" as const,
    summary: mcpJob.summary,
    reviewQuestions: mcpJob.reviewQuestions,
  };
  const artifact = {
    kind: "video" as const,
    external: { service: mcpJob.serverName, id: mcpJob.jobId },
    metadata: { videoUrl: video.videoUrl },
  };
  const declaration = publishDeclarationFor(template.manifest, run.missionType);
  if (!declaration) return { type: "markCompleted", result: { ...base, artifact } };
  // A production Mission type has one media source, `get_video`, which the contract fixes: `publish.resource` is optional.
  const resource = declaration.resource ?? { tool: "get_video" };
  const merged = mergePublishResource({
    missionType: run.missionType,
    declaration: { ...declaration, resource },
    draft: mcpJob.publishableDraft,
    toolOutput: video,
  });
  if (!merged.ok) {
    return { type: "markFailed", code: "external_job_poll_failed", message: `The Publishable could not be built from the video of the Job: ${merged.message}` };
  }
  return { type: "markCompleted", result: { ...base, artifact: { ...artifact, publishable: merged.publishable } } };
}

/**
 * One poll of a Production Run's Job. Returns the decision `pollExternalJobRun` applies. The video is fetched by
 * `get_video` once the Job is `completed`; `video_not_ready` leaves the Run waiting.
 */
export async function pollProductionJob(
  ctx: ActionCtx,
  run: JobRun,
  template: AgentTemplate,
  production: MissionTypeProduction,
  opts: { timedOut: boolean; maxMs: number },
): Promise<PollDecision> {
  const timeout: PollDecision = { type: "markFailed", code: "timeout", message: `Run exceeded ${opts.maxMs} ms` };
  const { jobId } = run.mcpJob;
  const apiKey = await loadProjectAgentApiKey(ctx, run.instanceId, run.templateId);
  const endpoint = resolveTemplateMcpEndpoint(template, production.server, apiKey);
  const waitOrTimeout = (): PollDecision => (opts.timedOut ? timeout : { type: "wait" });

  let status;
  try {
    status = await fetchJobStatus(endpoint, jobId);
  } catch (err) {
    if (err instanceof ProductionContractV1Error) {
      return { type: "markFailed", code: "production_contract_v1", message: err.message };
    }
    if (isTransientPollFailure(err)) return waitOrTimeout();
    return { type: "markFailed", code: "external_job_poll_failed", message: `Production Job status poll failed: ${err instanceof Error ? err.message : String(err)}` };
  }

  if (status.status === "pending" || status.status === "running") return waitOrTimeout();

  if (status.status === "failed") return await decideFailedJob(ctx, run, endpoint, production, status.error, opts.timedOut);

  try {
    const video = await fetchVideo(endpoint, jobId);
    return completeProduction(template, run, video);
  } catch (err) {
    // `video_not_ready`: the Job is completed but the file is not retrievable yet. Transient: the next tick asks again.
    const code = err instanceof McpToolError ? err.envelope?.errorCode : undefined;
    if (code === "video_not_ready" || isTransientPollFailure(err)) return waitOrTimeout();
    return { type: "markFailed", code: "external_job_poll_failed", message: `The video of a completed Job could not be retrieved: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/** A Job that ended `failed` is final. A retryable error starts a new attempt under a new key, within the bounds. */
async function decideFailedJob(
  ctx: ActionCtx,
  run: JobRun,
  endpoint: Endpoint,
  production: MissionTypeProduction,
  error: JobError | undefined,
  timedOut: boolean,
): Promise<PollDecision> {
  const final: PollDecision = { type: "markFailed", code: "external_job_failed", message: describeJobError(error) };
  if (!isRetryableJobError(error)) return final;
  const state = await ctx.runQuery(internal.runs.productionJobState, { runId: run._id });
  if (!state || state.jobAttempts >= MAX_PRODUCTION_JOB_ATTEMPTS) return final;

  const now = Date.now();
  const notBefore =
    state.retryNotBefore ??
    (await ctx.runMutation(internal.runs.scheduleProductionJobRetry, { runId: run._id, jobId: run.mcpJob.jobId, retryNotBefore: now + retryDelayMs(error) }));
  if (notBefore === null) return { type: "wait" };
  if (now < notBefore) return timedOut ? { type: "markFailed", code: "timeout", message: final.message } : { type: "wait" };

  const attempt = state.jobAttempts + 1;
  try {
    const jobId = await submitProductionManifest(endpoint, production.produceTool, state.manifest as ProductionManifest, productionAttemptKey(run._id, attempt));
    await ctx.runMutation(internal.runs.replaceProductionJob, { runId: run._id, previousJobId: run.mcpJob.jobId, jobId, attempt });
    return { type: "wait" };
  } catch (err) {
    // The submission failed: nothing started and the key is not consumed. A transient refusal is tried again at the next
    // tick (the same new key); anything else makes the earlier failure final.
    if (err instanceof ProductionContractV1Error) return { type: "markFailed", code: "production_contract_v1", message: err.message };
    if (isTransientPollFailure(err)) return timedOut ? final : { type: "wait" };
    return final;
  }
}
