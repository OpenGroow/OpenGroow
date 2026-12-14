import type { ActionCtx } from "../_generated/server.js";
import { internal } from "../_generated/api.js";
import type { Id } from "../_generated/dataModel.js";
import { RUNTIME_WORKSPACE_FILE_READ } from "@opengroow/protocol";
import { decideExternalJobPoll } from "./external_job_polling.js";
import { resolveTemplateMcpEndpoint } from "../mcp_endpoint.js";
import {
  publishDeclarationFor,
  resolveExternalJobContract as resolveExternalJobContractFromManifest,
} from "@opengroow/agent-templates";
import type {
  AgentTemplate,
  ExternalJobPollingContract,
  ExternalJobPollingCore,
} from "@opengroow/agent-templates";
import type { TemplateRegistry } from "@opengroow/agent-templates/registry";
import { runTemplateVersion } from "../template_registry.js";
import { openMcpConnection, type McpConnection } from "../mcp_client.js";
import { classifyMcpFailure, McpToolError } from "../mcp_errors.js";
import { filterSecretsInValue } from "../mcp_error_report.js";
import { errorMessage } from "./error_message.js";
import { validateTerminalRunResult } from "./blocker_codes.js";
import { parentMissionId, type RunParent } from "../run_parent.js";
import { mergePublishResource, publishResourceCall } from "./publish_resource.js";
import { MISSING_PRODUCTION_FINGERPRINT, productionDeclarationFor, productionVersionRefusal } from "./production.js";
import { keepPeerAndClose, loadProjectAgentApiKey, type AwaitingJobRun } from "./awaiting_job.js";
import { forgetPollError, keepPollError, withPollError } from "./poll_error.js";
import { pollNativeProductionJob } from "./native_poll_node.js";
import type { PollDecision } from "./external_job_polling.js";

const MCP_CALL_TIMEOUT_MS = 30_000;

export class TransientExternalJobPollError extends Error {
  constructor(cause: unknown) {
    super(errorMessage(cause));
    this.name = "TransientExternalJobPollError";
  }
}

/** No answer, or a server that no longer speaks what an earlier tick negotiated: a later tick asks again. */
function isTransientMcpStatusPollFailure(err: unknown): boolean {
  return classifyMcpFailure(err) === "transient" && !(err instanceof McpToolError && err.status !== undefined)
    || err instanceof McpToolError && err.stalePeer === true;
}

/**
 * One External Job poll, normalized to the shape `decideExternalJobPoll`
 * consumes — every service's own response is reduced to this before any
 * decision is taken.
 */
export type ExternalJobPollResult = {
  status: string;
  error?: string;
  output?: Record<string, unknown>;
  /** What a failed job's answer says, without its secrets, and the whole answer: what the Run and the Agent are given. */
  failure?: { error?: string; output?: Record<string, unknown>; report?: string };
};

/**
 * Some External Job services (e.g. a video MCP's `get_run_status`) surface
 * an async render-step failure — a 400 from a downstream service like the
 * Letter renderer rejecting an over-length title — as a tool error instead of
 * a normal answer with a "failed" status field. Left as-is, that error would
 * go straight to a permanent `markFailed`, bypassing `decideExternalJobPoll`
 * (and its `onFail: "resume_mission"` retry path) entirely.
 *
 * This recovers the job's actual terminal status from that error when
 * the tool's own error payload embeds one (`{ isError, details: { status } }`
 * — the shape a video MCP uses), so the failure flows through
 * `decideExternalJobPoll` like any other declared-failed status instead of
 * being treated as a poll-transport failure. Returns null for anything that
 * doesn't match — genuine poll failures (bad JSON, missing fields) still fall
 * through to the caller's permanent-failure path unchanged.
 */
function tryRecoverJobFailureFromToolError(err: unknown): ExternalJobPollResult | null {
  if (!(err instanceof McpToolError) || err.envelope?.isError !== true) return null;
  const details = err.envelope.details;
  if (!details || typeof details !== "object" || Array.isArray(details)) return null;
  const status = details.status;
  if (typeof status !== "string" || status === "") return null;
  const error = typeof err.envelope.message === "string" ? err.envelope.message : undefined;
  return { status, error, output: details, failure: { error, output: details, report: err.message } };
}

/**
 * Look up the Template's declared External Job polling contract for a
 * (missionType, jobType) pair, returning it with the (now known present)
 * Template. Throws a permanent (non-transient) error if the Template is
 * missing or has no `externalJobsByMissionType[missionType][jobType]`
 * declaration — this is a misconfiguration that should fail the run
 * immediately.
 */
function resolveExternalJobContract(
  template: AgentTemplate | undefined,
  templateId: string,
  missionType: string,
  jobType: string | undefined,
): { template: AgentTemplate; contract: ExternalJobPollingContract } {
  if (!template) throw new Error(`Template not found: ${templateId}`);
  const contract = resolveExternalJobContractFromManifest(template.manifest, missionType, jobType);
  if (!contract) {
    throw new Error(
      `Template "${templateId}" does not declare an External Job polling contract for mission type "${missionType}" and job type "${jobType}"`,
    );
  }
  return { template, contract };
}

/**
 * Pure normalization of one raw MCP poll response into the generic
 * `{status, error, output}` shape `decideExternalJobPoll` consumes — the
 * outputIsRoot/object-error/success-fallback generalization added for
 * the analysis MCP (issue #455), kept as its own exported, side-effect-
 * free function so it's unit-testable without mocking an MCP call.
 *
 * - `status`: `contract.statusField`'s value when it's a string; otherwise,
 *   when the payload declares `success: false` (the analysis MCP never sets a
 *   status field on failure), falls back to `"failed"` — routing cleanly
 *   into `decideExternalJobPoll`'s `terminalStates.failed` instead of the
 *   generic "malformed status" branch. Every other service always sets its
 *   own status field, so this fallback never fires for them. Otherwise `""`
 *   (the pre-existing "malformed poll response" signal).
 * - `error`: a string `payload.error` passes through unchanged (every
 *   pre-existing service's shape); an object `payload.error` (the analysis MCP's
 *   `{code, message}`) becomes `message`, with `code` folded into
 *   `output.errorCode` so a Source's `unavailableErrorCodes` can
 *   distinguish `unavailable` from `failed` without a service-specific poll loop.
 * - `output`: `contract.outputIsRoot` means the whole payload body IS the
 *   output (the analysis MCP nests nothing — `raw`/`observation` sit at the top
 *   level, no `payload.output` wrapper); otherwise the conventional
 *   `payload.output` nesting every other service uses.
 */
export function normalizeExternalJobPollPayload(
  payload: Record<string, unknown>,
  contract: Pick<ExternalJobPollingContract, "statusField" | "outputIsRoot">,
): ExternalJobPollResult {
  const statusRaw = payload[contract.statusField];
  const errorField = payload["error"];
  const status =
    typeof statusRaw === "string" ? statusRaw : payload["success"] === false ? "failed" : "";

  let error: string | undefined;
  let errorCode: string | undefined;
  if (typeof errorField === "string") {
    error = errorField;
  } else if (errorField && typeof errorField === "object" && !Array.isArray(errorField)) {
    const e = errorField as Record<string, unknown>;
    error = typeof e.message === "string" ? e.message : undefined;
    errorCode = typeof e.code === "string" ? e.code : undefined;
  }

  const outputSource = contract.outputIsRoot ? payload : payload["output"];
  const output =
    outputSource && typeof outputSource === "object" && !Array.isArray(outputSource)
      ? (outputSource as Record<string, unknown>)
      : undefined;

  return {
    status,
    error,
    output: errorCode !== undefined ? { ...(output ?? {}), errorCode } : output,
  };
}

/**
 * Poll one External Job's status via the Template's declared MCP tool.
 * Calls `contract.mcpTool` on the MCP server with `{ runId: jobId }` and
 * extracts the status from `contract.statusField`.
 *
 * Status polling uses MCP tool calling because that is the only status
 * channel the service exposes (no REST status endpoint). The Agent started
 * the job via MCP; OpenGroow polls it via the same channel here.
 *
 * Returns the status string and any error text. Throws a
 * `TransientExternalJobPollError` if the service is unreachable so callers
 * leave the run for a later tick. Throws a permanent error for non-transient
 * failures (misconfiguration, bad response shape).
 *
 * The connection is opened on an endpoint of a Template the caller resolved
 * through the registry (`resolveTemplateMcpEndpoint`), never from the built-in
 * Templates directly.
 */
export async function fetchExternalJobStatus(opts: {
  connection: McpConnection;
  contract: ExternalJobPollingCore;
  jobId: string;
}): Promise<ExternalJobPollResult> {
  try {
    const answer = await opts.connection.callTool(opts.contract.mcpTool, { runId: opts.jobId });
    const normalize = (payload: unknown) => normalizeExternalJobPollPayload((payload ?? {}) as Record<string, unknown>, opts.contract);
    const safe = normalize(answer.redacted);
    return { ...normalize(answer.structuredContent), failure: { error: safe.error, output: safe.output, report: answer.report } };
  } catch (err) {
    if (isTransientMcpStatusPollFailure(err)) {
      throw new TransientExternalJobPollError(err);
    }
    const recovered = tryRecoverJobFailureFromToolError(err);
    if (recovered) return recovered;
    throw err;
  }
}

/**
 * The connection of one tick to an External Job's server: it serves every call of the tick, reuses what an earlier tick
 * negotiated and keeps what this one negotiated for the next.
 */
export async function withExternalJobConnection<T>(
  ctx: ActionCtx,
  run: AwaitingJobRun,
  endpoint: { mcpUrl: string; headers: Record<string, string> },
  work: (connection: McpConnection) => Promise<T>,
): Promise<T> {
  const connection = openMcpConnection(endpoint.mcpUrl, { headers: endpoint.headers, timeoutMs: MCP_CALL_TIMEOUT_MS, peer: run.mcpPeer });
  try {
    return await work(connection);
  } finally {
    await keepPeerAndClose(ctx, run, connection);
  }
}

/**
 * A Mission type that declares `publish.resource` gets its media from the MCP
 * when the External Job completes: one call to the declared tool, merged into
 * the text part the Agent wrote, validated as a whole. Anything else is
 * returned untouched. A failure (tool error, missing or invalid media) fails
 * the Run with a per-field message and keeps no partial `publishable`; an
 * unreachable MCP throws `TransientExternalJobPollError` so a later tick
 * retries the (idempotent, read-only) call.
 */
async function attachPublishResource(
  decision: PollDecision,
  opts: {
    ctx: ActionCtx;
    template: AgentTemplate;
    contract: ExternalJobPollingContract;
    run: AwaitingJobRun;
    jobId: string;
    connection: McpConnection;
  },
): Promise<PollDecision> {
  if (decision.type !== "markCompleted") return decision;
  const declaration = publishDeclarationFor(opts.template.manifest, opts.run.missionType);
  const resource = declaration?.resource;
  if (!declaration || !resource) return decision;
  const fail = (message: string): PollDecision => ({
    type: "markFailed",
    code: "external_job_poll_failed",
    message: `The Publishable could not be fetched with "${resource.tool}": ${message}`,
  });

  // The id of what the job produced (`resultIdField`, else the job id): the Mission's external id, the one the
  // review and `onPublished` use too. A tool reading an article takes the article's id, not the run's.
  const resultId = "artifact" in decision.result && decision.result.artifact?.external ? decision.result.artifact.external.id : opts.jobId;
  const call = publishResourceCall(resource, resultId);
  let toolOutput: unknown;
  let report: string | undefined;
  try {
    ({ structuredContent: toolOutput, report } = await opts.connection.callTool(call.tool, call.args));
  } catch (err) {
    if (isTransientMcpStatusPollFailure(err)) throw new TransientExternalJobPollError(err);
    return fail(errorMessage(err));
  }

  const merged = mergePublishResource({
    missionType: opts.run.missionType,
    declaration: { ...declaration, resource },
    draft: opts.run.mcpJob?.publishableDraft,
    toolOutput,
  });
  if (!merged.ok) return fail([merged.message, report].filter(Boolean).join("\n"));
  const { result } = decision;
  if (result.status !== "success" && result.status !== "needs_human_review") return decision;
  return {
    type: "markCompleted",
    result: { ...result, artifact: { ...result.artifact, publishable: merged.publishable } },
  } as PollDecision;
}

/**
 * Poll one `awaiting_job` run by calling the Template's declared External Job
 * polling REST endpoint (ADR-020, ADR-013). Resolves the run on terminal
 * states, tolerates transient outages, and enforces the run timeout budget.
 *
 * Uses the Template's `externalJob` polling contract rather than a hardcoded
 * MCP tool name. The contract declares: server, REST path (with {jobId}
 * interpolation), the response field that holds the status string, and how
 * terminal states map to RunResult / Mission transitions.
 */
export async function pollExternalJobRun(
  ctx: ActionCtx,
  run: AwaitingJobRun,
  opts: { timedOut: boolean; maxMs: number },
  registry: TemplateRegistry,
): Promise<void> {
  if (!run.mcpJob) {
    // Defensive: an awaiting_job run with no pointer can never resolve.
    await ctx.runMutation(internal.runs.markFailed, {
      runId: run._id,
      code: "runtime",
      message: "awaiting_job run is missing its External Job pointer",
    });
    return;
  }
  const { serverName, jobId, summary, reviewQuestions, jobType } = run.mcpJob;
  // A Mission's Run polls with the contract of the version the Mission was
  // created with; a Job's Run has no Mission and follows the current version.
  const templateVersion = runTemplateVersion(run);
  const applyDecision = async (decision: ReturnType<typeof decideExternalJobPoll>) => {
    const validatedDecision =
      decision.type === "markCompleted"
        ? await (async () => {
            const blockerError = await validateTerminalRunResult(
              registry,
              run.instanceId,
              decision.result,
              run.templateId,
              run.missionType,
              templateVersion,
            );
            return blockerError
              ? { type: "markFailed" as const, code: "file_invalid", message: blockerError }
              : decision;
          })()
        : decision;
    await ctx.runMutation(internal.mission_dispatcher.recordReconcileDecision, {
      runId: run._id,
      missionId: parentMissionId(run.parent),
      decision: validatedDecision,
    });
    if (validatedDecision.type === "wait") return;
    if (validatedDecision.type === "markFailed") {
      await ctx.runMutation(internal.runs.markFailed, {
        runId: run._id,
        code: validatedDecision.code,
        message: validatedDecision.message,
      });
      return;
    }
    if (validatedDecision.type === "markResumed") {
      // Intermediate External Job (ADR-026): this Run is done (never
      // re-polled) but produces no terminal RunResult. The Mission's own
      // status is untouched — resumeMission only writes lastIntermediateResult
      // and creates a new pending Run for the same Mission.
      await ctx.runMutation(internal.runs.markResumed, {
        runId: run._id,
        intermediateResult: { jobType: validatedDecision.jobType, output: validatedDecision.intermediateResult },
      });
      if (run.parent.kind === "mission") {
        await ctx.runMutation(internal.missions.resumeMission, {
          missionId: run.parent.missionId,
          intermediateResult: {
            jobType: validatedDecision.jobType,
            output: validatedDecision.intermediateResult,
          },
        });
      }
      return;
    }
    if (validatedDecision.type === "markFailedRetryable") {
      // A retryable External Job failure (`onFail: "resume_mission"`): same
      // shape as markResumed above, but for a failure — the error is surfaced
      // to the Agent via context.md so it can correct its Manifest and retry.
      await ctx.runMutation(internal.runs.markResumed, {
        runId: run._id,
        intermediateResult: {
          jobType: validatedDecision.jobType,
          error: validatedDecision.error,
          details: validatedDecision.details,
        },
      });
      if (run.parent.kind === "mission") {
        await ctx.runMutation(internal.missions.resumeMissionAfterRetryableFailure, {
          missionId: run.parent.missionId,
          jobType: validatedDecision.jobType,
          error: validatedDecision.error,
          details: validatedDecision.details,
        });
      }
      return;
    }
    await ctx.runMutation(internal.runs.markCompleted, {
      runId: run._id,
      result: validatedDecision.result,
    });
  };

  // Resolve the Template's declared polling contract.
  // A missing contract is a permanent misconfiguration — fail immediately
  // (no transient retry), do NOT corrupt the Mission. The registry lookup
  // stays outside the try: a failing read is not a misconfiguration, it
  // aborts this tick and the Run is polled again on the next one.
  const resolvedTemplate = await registry.resolve(run.instanceId, run.templateId, templateVersion);

  const production = productionDeclarationFor(resolvedTemplate?.manifest, run.missionType);
  if (run.productionFingerprint === null || (production && !run.productionFingerprint)) {
    await applyDecision({ type: "markFailed", ...MISSING_PRODUCTION_FINGERPRINT });
    return;
  }
  if (run.productionFingerprint && !production) {
    await applyDecision({ type: "markFailed", code: "production_unavailable", message: "The production declaration for this Run is no longer available." });
    return;
  }
  if (resolvedTemplate && production) {
    const refusal = productionVersionRefusal(resolvedTemplate.manifest);
    await applyDecision(refusal
      ? { type: "markFailed", ...refusal }
      : await pollNativeProductionJob(ctx, { ...run, mcpJob: run.mcpJob }, resolvedTemplate, production, opts));
    return;
  }

  let template: AgentTemplate;
  let contract: ExternalJobPollingContract;
  try {
    ({ template, contract } = resolveExternalJobContract(
      resolvedTemplate,
      run.templateId,
      run.missionType,
      jobType,
    ));
  } catch (err) {
    await ctx.runMutation(internal.runs.markFailed, {
      runId: run._id,
      code: "external_job_poll_failed",
      message: `External Job poll misconfigured: ${errorMessage(err)}`,
    });
    return;
  }

  const apiKey = await loadProjectAgentApiKey(ctx, run.instanceId, run.templateId);
  let endpoint: ReturnType<typeof resolveTemplateMcpEndpoint>;
  try {
    endpoint = resolveTemplateMcpEndpoint(template, contract.server, apiKey);
  } catch (err) {
    await ctx.runMutation(internal.runs.markFailed, {
      runId: run._id,
      code: "external_job_poll_failed",
      message: `External job status poll failed: ${errorMessage(err)}`,
    });
    return;
  }
  /** Leaves the Run waiting with what the service said, or fails it when its time is up. */
  const retryLater = async (error: unknown): Promise<PollDecision | undefined> => {
    await keepPollError(ctx, run, error);
    return opts.timedOut ? { type: "markFailed", code: "timeout", message: withPollError(`Run exceeded ${opts.maxMs} ms`, run) } : undefined;
  };
  // The status call and, once the job completed, the `publish.resource` call share the connection.
  const decision = await withExternalJobConnection(ctx, run, endpoint, async (connection): Promise<PollDecision | undefined> => {
    let job: ExternalJobPollResult;
    try {
      job = await fetchExternalJobStatus({ connection, contract, jobId });
    } catch (err) {
      if (err instanceof TransientExternalJobPollError) {
        // The service was unreachable. Leave the run in awaiting_job so a
        // later tick retries; the timeout is the only safety net.
        return await retryLater(err);
      }
      // Non-transient poll failure (e.g. bad response shape, 4xx from service).
      await ctx.runMutation(internal.runs.markFailed, {
        runId: run._id,
        code: "external_job_poll_failed",
        message: `External job status poll failed: ${errorMessage(err)}`,
      });
      return undefined;
    }

    const polled = decideExternalJobPoll(
      job,
      contract,
      {
        serverName,
        jobId,
        summary,
        reviewQuestions,
        maxMs: opts.maxMs,
        jobType,
        retryableFailureCount: run.retryableFailureCount,
      },
      opts.timedOut,
    );
    try {
      const attached = await attachPublishResource(polled, { ctx, template, contract, run, jobId, connection });
      await forgetPollError(ctx, run);
      return attached;
    } catch (err) {
      if (!(err instanceof TransientExternalJobPollError)) throw err;
      // The MCP was unreachable: the Run stays `awaiting_job`, the next tick
      // polls and fetches again. The timeout is the only safety net.
      return await retryLater(err);
    }
  });
  if (decision === undefined) return;
  await applyDecision(decision);
}
