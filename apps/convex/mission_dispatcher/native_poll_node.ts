"use node";

import type { ActionCtx } from "../_generated/server.js";
import { internal } from "../_generated/api.js";
import { publishDeclarationFor } from "@opengroow/agent-templates";
import type { AgentTemplate, MissionTypeProduction } from "@opengroow/agent-templates";
import { McpToolError, classifyMcpFailure } from "../mcp_errors.js";
import type { McpTask } from "../mcp_client.js";
import { boundReport, MAX_FAILURE_CHARS } from "../mcp_error_report.js";
import { resubmissionStop } from "./native_judgement_node.js";
import { productionEndpoint, productionArtifactUrl } from "./production_endpoint_node.js";
import { keepPeerAndClose, loadProjectAgentApiKey, type JobRun } from "./awaiting_job.js";
import { forgetPollError, keepPollError, withPollError } from "./poll_error.js";
import { errorMessage } from "./error_message.js";
import { MAX_PRODUCTION_JOB_ATTEMPTS, boundedRetryDelayMs, productionAttemptKey } from "./production.js";
import { mergePublishResource } from "./publish_resource.js";
import { startedJobId, withIdempotencyKey, type Endpoint, type ResubmissionStop } from "./native_production.js";
import {
  artifactOutputProblem,
  isVisualOutputKind,
  PRODUCTION_CONTRACT_ERROR,
  describeFailure,
  failureInfoOf,
  readArtifactOutput,
  readPollStatus,
  substituteJobId,
  taskFailureInfo,
  toolErrorInfo,
  type FailureInfo,
  type ToolAnswer,
} from "./native_poll.js";
import { resolveJsonPointer } from "@opengroow/agent-templates/json-pointer";
import type { PollDecision } from "./external_job_polling.js";

// The Template declares the tools and output pointers. The shared scheduler drives one poll per tick.

/** The read is made again at the next tick, on a connection that negotiates. */
const isStalePeer = (err: unknown) => err instanceof McpToolError && err.stalePeer === true;

const contractError = (message: string): PollDecision => ({ type: "markFailed", code: PRODUCTION_CONTRACT_ERROR, message: `The production service broke its declared contract: ${message}` });

/** Attach the rendered media to the Publishable used in review. */
function completeNativeProduction(
  template: AgentTemplate, run: JobRun, production: MissionTypeProduction,
  kind: "video" | "image" | "carousel", media: Record<string, unknown>,
  metadata: Record<string, string>,
  formatOutputs?: Record<string, unknown>,
): PollDecision {
  const { mcpJob } = run;
  const base = { status: "needs_human_review" as const, summary: mcpJob.summary, reviewQuestions: mcpJob.reviewQuestions };
  const artifact = { kind, external: { service: mcpJob.serverName, id: mcpJob.jobId }, metadata };
  const declaration = publishDeclarationFor(template.manifest, run.missionType);
  if (!declaration) return { type: "markCompleted", result: { ...base, artifact } };
  const merged = mergePublishResource({
    missionType: run.missionType,
    declaration: { ...declaration, resource: { tool: production.async?.result?.tool ?? production.async?.poll?.tool ?? production.produceTool } },
    draft: mcpJob.publishableDraft ?? (isVisualOutputKind(kind) ? { kind, caption: "" } : undefined),
    toolOutput: media,
  });
  if (!merged.ok) {
    return { type: "markFailed", code: "external_job_poll_failed", message: `The Publishable could not be built from the Artifact Output of the job: ${merged.message}` };
  }
  const publishable = formatOutputs === undefined ? merged.publishable : {
    ...merged.publishable,
    metadata: { ...merged.publishable.metadata, outputs: formatOutputs },
  };
  return { type: "markCompleted", result: { ...base, artifact: { ...artifact, publishable } } };
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

/** Native visuals can return default media, platform variants and independent format outputs. */
function completeVisual(
  template: AgentTemplate, run: JobRun, production: MissionTypeProduction,
  kind: "image" | "carousel", value: unknown,
): PollDecision {
  const field = kind === "image" ? "imageUrl" : "slideUrls";
  const url = (input: unknown) => {
    if (typeof input !== "string" || !input.trim()) throw new Error(`${field} requires a non-empty URL`);
    const result = productionArtifactUrl(template, production.server, input);
    const parsed = new URL(result);
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
      throw new Error(`${field} requires an HTTP URL`);
    }
    return result;
  };
  const readMedia = (input: unknown) => {
    if (kind === "image") return url(input);
    if (!Array.isArray(input) || input.length === 0) throw new Error(`${field} requires an ordered list of URLs`);
    return input.map(url);
  };
  const body = record(value) ?? { [field]: value };
  const normalizeEntries = (input: unknown, key: string) => {
    if (input === undefined) return {};
    const entries = record(input);
    if (!entries) throw new Error(`${key} requires an object`);
    return Object.fromEntries(Object.entries(entries).map(([name, entry]) => {
      const fields = record(entry);
      return [name, { ...fields, [field]: readMedia(fields?.[field]) }];
    }));
  };

  let media: Record<string, unknown>;
  let outputs: Record<string, Record<string, unknown>>;
  try {
    outputs = normalizeEntries(body.outputs, "outputs");
    const variants = normalizeEntries(body.variants, "variants");
    const hasVariants = Object.keys(variants).length > 0;
    // A platform-specific result must keep its platform restrictions. For a
    // format-only result, the first returned format supplies the default media.
    const defaultMedia = body[field] === undefined
      ? (hasVariants ? undefined : Object.values(outputs)[0]?.[field])
      : readMedia(body[field]);
    media = {
      ...(hasVariants ? { variants } : {}),
      ...(defaultMedia === undefined ? {} : { [field]: defaultMedia }),
    };
  } catch (error) {
    return contractError(`invalid ${kind} Artifact Output: ${errorMessage(error)}`);
  }
  if (Object.keys(media).length === 0) return contractError(`the ${kind} Artifact Output holds no ${field}, variants or format outputs`);
  const preview = media[field] ?? Object.values(outputs)[0]?.[field];
  const metadata: Record<string, string> = typeof preview === "string" ? { imageUrl: preview } : {};
  return completeNativeProduction(template, run, production, kind, media, metadata, body.outputs === undefined ? undefined : outputs);
}

/** One poll of a version 4 production Run's job, returning the decision `pollExternalJobRun` applies. */
export async function pollNativeProductionJob(
  ctx: ActionCtx,
  run: JobRun,
  template: AgentTemplate,
  production: MissionTypeProduction,
  opts: { timedOut: boolean; maxMs: number },
): Promise<PollDecision> {
  const outputProblem = artifactOutputProblem(production, run.missionType);
  if (outputProblem) return contractError(outputProblem);
  const artifactOutput = production.artifactOutputs![0]!;
  const declared = production.async;
  if (!declared) return contractError(`Mission type "${run.missionType}" declares no asynchronous lifecycle`);
  const waitOrTimeout = (): PollDecision =>
    opts.timedOut ? { type: "markFailed", code: "timeout", message: withPollError(`Run exceeded ${opts.maxMs} ms`, run) } : { type: "wait" };
  const deferred = await ctx.runQuery(internal.runs.productionCallRetry, { runId: run._id });
  if (deferred !== null && Date.now() < deferred) return waitOrTimeout();
  let failedThisTick = false;
  const transient = async (error: unknown): Promise<PollDecision> => {
    failedThisTick = true;
    await keepPollError(ctx, run, error);
    const seconds = error instanceof McpToolError ? error.envelope?.retry?.afterSeconds : undefined;
    if (seconds !== undefined) await ctx.runMutation(internal.runs.deferProductionCall, { runId: run._id, notBefore: Date.now() + boundedRetryDelayMs(seconds) });
    return waitOrTimeout();
  };
  const { jobId } = run.mcpJob;
  const apiKey = await loadProjectAgentApiKey(ctx, run.instanceId, run.templateId);
  const byTask = declared.poll === undefined;
  const open = (options: { peer?: string }) => productionEndpoint(ctx, template, { instanceId: run.instanceId, templateId: run.templateId }, production.server, apiKey, { ...options, tasks: byTask });
  const endpoint = open({ peer: run.mcpPeer });
  // A submission never reuses what a poll negotiated: a refusal is then a refusal, not a reason to send it again.
  const submit = async (args: Record<string, unknown>) => {
    const connection = open({});
    try {
      return await connection.call(production.produceTool, args);
    } finally {
      await connection.close();
    }
  };
  const failedJob = (info: FailureInfo) => decideFailedJob(ctx, run, production, info, { timedOut: opts.timedOut, submit, transient });
  const call = (tool: string, args: unknown) => endpoint.call(tool, substituteJobId(args, jobId) as Record<string, unknown>);

  /** The job ended well: the Artifact Output is read in `holder`, the answer of `holderTool` (or the inline result of a task). */
  const complete = (holder: ToolAnswer, holderTool: string): PollDecision => {
    if (isVisualOutputKind(artifactOutput.kind)) {
      const found = resolveJsonPointer(holder, artifactOutput.path);
      if (!found.found) return contractError(`the answer of "${holderTool}" holds no Artifact Output at ${artifactOutput.path}`);
      return completeVisual(template, run, production, artifactOutput.kind, found.value);
    }
    const output = readArtifactOutput(holder, artifactOutput.path, holderTool);
    if (!output.ok) return contractError(output.message);
    try {
      const media = { videoUrl: productionArtifactUrl(template, production.server, output.value) };
      return completeNativeProduction(template, run, production, "video", media, media);
    } catch {
      return contractError("Artifact Output needs an absolute HTTP URL or a configured publicBaseUrl");
    }
  };

  /** One read of the task (ADR-111): `tasks/get`, the result inline. The Agent never reads it, and no tool call is sent again. */
  const readTask = async (): Promise<PollDecision> => {
    let task: McpTask;
    try {
      task = await endpoint.task(jobId);
    } catch (err) {
      if (isStalePeer(err) || classifyMcpFailure(err) === "transient") return transient(err);
      return { type: "markFailed", code: "external_job_poll_failed", message: `Production task read failed: ${errorMessage(err)}` };
    }
    if (task.status === "completed") {
      if (task.result === undefined) return contractError(`the completed task ${task.taskId} holds no result`);
      if (task.result.isError) return await failedJob(toolErrorInfo(task.result));
      return complete(task.result, production.produceTool);
    }
    if (task.status === "failed") return await failedJob(taskFailureInfo(task));
    if (task.status === "cancelled") {
      return { type: "markFailed", code: "external_job_failed", message: describeFailure({ ...taskFailureInfo(task), message: `The task was cancelled by the service${task.statusMessage === undefined ? "" : `: ${task.statusMessage}`}` }) };
    }
    if (task.status === "input_required") {
      return { type: "markFailed", code: "task_input_required", message: `The production task needs input and a Run answers no request${task.statusMessage === undefined ? "" : `: ${task.statusMessage}`}` };
    }
    const created = task.createdAt === undefined ? Number.NaN : Date.parse(task.createdAt);
    if (task.ttlMs !== null && Number.isFinite(created) && Date.now() > created + task.ttlMs) {
      return { type: "markFailed", code: "task_expired", message: `The production task outlived its time-to-live of ${task.ttlMs} ms while ${task.status}` };
    }
    // Any other state is work in progress: the service says when to read it again, within the bounds of a poll.
    if (task.pollIntervalMs !== undefined) {
      await ctx.runMutation(internal.runs.deferProductionCall, { runId: run._id, notBefore: Date.now() + boundedRetryDelayMs(task.pollIntervalMs / 1000) });
    }
    return waitOrTimeout();
  };

  const readJob = async (): Promise<PollDecision> => {
    const poll = declared.poll;
    if (poll === undefined) return await readTask();
    let polled: ToolAnswer;
    try {
      polled = await call(poll.tool, poll.arguments);
    } catch (err) {
      if (isStalePeer(err) || classifyMcpFailure(err) === "transient") return transient(err);
      // An error envelope of the poll tool is a failed job like any other: it says whether it is retryable.
      if (err instanceof McpToolError && err.envelope !== undefined) {
        return await failedJob(failureInfoOf(err));
      }
      return { type: "markFailed", code: "external_job_poll_failed", message: `Production job status poll failed: ${errorMessage(err)}` };
    }

    const reading = readPollStatus(polled, poll);
    if (reading.kind === "contract_error") return contractError(reading.message);
    if (reading.kind === "pending") return waitOrTimeout();
    if (reading.kind === "failure") return await failedJob(failureInfoOf(polled, poll.status));

    // Success: the Artifact Output is in the result tool's answer, or in this terminal poll answer when none is declared.
    let holder = polled;
    let holderTool = poll.tool;
    if (declared.result) {
      holderTool = declared.result.tool;
      try {
        holder = await call(declared.result.tool, declared.result.arguments);
      } catch (err) {
        const retryable = err instanceof McpToolError && err.envelope?.isRetryable === true;
        if (isStalePeer(err) || classifyMcpFailure(err) === "transient" || retryable) return transient(err);
        return { type: "markFailed", code: "external_job_poll_failed", message: `The result of a completed job could not be retrieved: ${errorMessage(err)}` };
      }
    }
    return complete(holder, holderTool);
  };

  try {
    const decision = await readJob();
    if (!failedThisTick) await forgetPollError(ctx, run);
    return decision;
  } finally {
    await keepPeerAndClose(ctx, run, endpoint);
  }
}

/**
 * A job that ended failed is final. It earns a new attempt only when the failure says `isRetryable: true` and the production
 * declares an idempotency argument to put a NEW key in: bounded by MAX_PRODUCTION_JOB_ATTEMPTS, after a bounded delay. The
 * resubmission sends the stored arguments, only the key changed.
 */
async function decideFailedJob(
  ctx: ActionCtx,
  run: JobRun,
  production: MissionTypeProduction,
  info: FailureInfo,
  tick: { timedOut: boolean; submit: (args: Record<string, unknown>) => ReturnType<Endpoint["call"]>; transient: (error: unknown) => Promise<PollDecision> },
): Promise<PollDecision> {
  const final: PollDecision & { type: "markFailed" } = { type: "markFailed", code: "external_job_failed", message: describeFailure(info) };
  if (info.isRetryable !== true || !production.idempotency) return final;
  const state = await ctx.runQuery(internal.runs.productionJobState, { runId: run._id });
  if (!state || state.jobAttempts >= MAX_PRODUCTION_JOB_ATTEMPTS) return final;

  const now = Date.now();
  const notBefore =
    state.retryNotBefore ??
    (await ctx.runMutation(internal.runs.scheduleProductionJobRetry, { runId: run._id, jobId: run.mcpJob.jobId, retryNotBefore: now + boundedRetryDelayMs(info.afterSeconds) }));
  if (notBefore === null) return { type: "wait" };
  if (now < notBefore) return tick.timedOut ? { type: "markFailed", code: "timeout", message: final.message } : { type: "wait" };

  const attempt = state.jobAttempts + 1;
  const args = withIdempotencyKey(state.manifest as Record<string, unknown>, production.idempotency.argument, productionAttemptKey(run._id, attempt));
  const stopped = (stop: ResubmissionStop, answered?: string): PollDecision => {
    if (stop.type === "wait") return { type: "wait" };
    if (stop.type === "refused") return { ...final, message: `${final.message}\nThe new attempt was not sent. ${stop.reason}` };
    return { type: "markFailed", code: stop.code, message: answered === undefined ? stop.message : boundReport(`${stop.message}\nThe refusal of the service: ${answered}`, MAX_FAILURE_CHARS) };
  };
  const stop = await resubmissionStop(ctx, run, production, args);
  if (stop) return stopped(stop);
  try {
    const jobId = startedJobId(await tick.submit(args), production.async!);
    if (jobId === undefined) return contractError(`the answer of "${production.produceTool}" holds no ${production.async!.poll === undefined ? "task" : `job id at ${production.async!.jobId}`}`);
    await ctx.runMutation(internal.runs.replaceProductionJob, { runId: run._id, previousJobId: run.mcpJob.jobId, jobId, attempt });
    return { type: "wait" };
  } catch (err) {
    // Nothing started or the answer was lost: the same new key is sent again at the next tick and the server returns the same job.
    if (classifyMcpFailure(err) === "transient") {
      const waited = await tick.transient(err);
      return tick.timedOut ? { ...final, message: withPollError(final.message, run) } : waited;
    }
    // The new attempt was refused: the Run keeps the failure of the job, with that refusal, unless the schema explains it.
    const answered = errorMessage(err);
    const refused = await resubmissionStop(ctx, run, production, args, { error: err });
    if (refused) return stopped(refused, answered);
    return { ...final, message: boundReport(`${final.message}\nThe new attempt was refused: ${answered}`, MAX_FAILURE_CHARS) };
  }
}
