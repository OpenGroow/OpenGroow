import { decideBoundedRetry, isRetryDecision, isTerminalDecision } from "@opengroow/reliability";
import { isMcpOwnedKind, type MissionTypeProduction } from "@opengroow/agent-templates";
import type { Id } from "../_generated/dataModel";
import {
  runResultSchema,
  formatRunResultIssues,
  formatMissingOutputMessage,
  type RunResult,
} from "../run_result";
import { MAX_RETRYABLE_JOB_FAILURES } from "./external_job_polling";
import type { RunParent } from "../run_parent";
import { jobResultFilePath, standaloneResultFilePath } from "../source_jobs/job_files";
import { sourceRunResultSchema } from "../source_jobs/source_run_result";
import { productionResultSchema } from "./production";

/**
 * The salvage-read last-chance grants exactly one final, fresh read (see
 * ADR-032) before giving up on a stale not-found. Bookkeeping for that single
 * bounded retry is folded through the shared `decideBoundedRetry` primitive
 * (ADR-033) — `finalReadCommandId`'s presence *is* the attempts-used count
 * (0 or 1), so no extra state needs to be threaded through the snapshot.
 */
const SALVAGE_FINAL_READ_MAX_ATTEMPTS = 1;

/**
 * Everything `decideReconciliation` needs to know about a `running` Run to
 * decide its next step. Mirrors the fields `loadReconcileState` (query) and
 * the `dispatchedAt` timeout check already compute — this type carries no
 * new information, it just names the snapshot instead of leaving it as
 * loose locals.
 */
export type ReconcileSnapshot = {
  /** `errorCode` names a known cause, e.g. `mcp_server_unreachable` (the Worker's MCP probe). */
  execResult: { ok: boolean; error?: string; errorCode?: string } | null;
  resultReadCommandId: Id<"commands"> | null;
  readResult: { ok: boolean; error?: string; data?: { content?: string; found?: boolean } } | null;
  workspaceKey: string | null;
  timedOut: boolean;
  /**
   * True once a salvage read attempted after `timedOut` (see below) has also had long enough to
   * resolve without ever producing a `readResult`. Only consulted while `execResult` is still
   * null; irrelevant once a real `execResult` arrives. Bounds the salvage attempt so a run is
   * still guaranteed to eventually leave `running`, even if the workspace read itself never
   * comes back either.
   */
  salvageTimedOut: boolean;
  /**
   * Set once a last-chance read has been dispatched after `salvageTimedOut`
   * turned true and the cached `readResult` was a stale not-found. Distinct
   * from `resultReadCommandId`/`readResult` so the earlier (possibly stale)
   * cached result is never mistaken for the outcome of this final attempt.
   */
  finalReadCommandId: Id<"commands"> | null;
  finalReadResult: { ok: boolean; error?: string; data?: { content?: string; found?: boolean } } | null;
  /** Only used to phrase the timeout failure message. */
  maxMs: number;
};

export type MissionRunJob = {
  serverName: string;
  jobId: string;
  summary: string;
  reviewQuestions: string[];
  // The MCP tool name the Agent called (ADR-026). Disambiguates which of the
  // Mission type's External Job contracts applies.
  jobType: string;
  missionType: string;
  // Set only by a Source ingestion Job execution (issue #533): the Source being enriched,
  // by id (an already stored one) or, in the handoff result itself (#568), by
  // its position among the result's Sources.
  sourceRef?: string;
  sourcePosition?: number;
  /** Text part of the Publishable (Mission types with `publish.resource`). */
  publishableDraft?: unknown;
};

export type ReconcileDecision =
  | { type: "wait" }
  | { type: "markFailed"; code: string; message: string; retryWithFeedback?: boolean }
  | { type: "enqueueRead"; role: "result" | "final"; filePath: string }
  // `sources` (Source ingestion Job handoff, #568): inserted by Convex while the Run parks;
  // never logged, only the job's `sourcePosition` is.
  | { type: "markAwaitingJob"; job: MissionRunJob; sources?: unknown[] }
  | { type: "markCompleted"; result: RunResult }
  // The Agent supplied generated values. OpenGroow resolves and persists the native arguments before submission.
  | {
      type: "submitProduction";
      production: MissionTypeProduction;
      content: Record<string, unknown>;
      summary: string;
      publishableDraft?: unknown;
    }
  // A Strategic Review Job's result file (#168): validated and persisted by Convex while the Run completes.
  // The Performance Report is data, never logged (only that an envelope arrived).
  | { type: "persistStrategicReview"; envelope: unknown }
  // A Content Planning Job's result file (#176): validated and persisted by Convex while the Run completes.
  // The plan is data, never logged (only that an envelope arrived).
  | { type: "persistContentPlan"; envelope: unknown }
  // A Recipe Generation's result file (ADR-087): validated and stored by Convex while the Run completes.
  | { type: "persistRecipeProposal"; envelope: unknown }
  // A Family Suggestion's result file (ADR-103): validated and stored by Convex as its Classification Proposal.
  | { type: "persistClassificationProposal"; envelope: unknown }
  // A Source ingestion Job's success (#564): the Sources of its result file are ingested
  // by Convex while the Run completes. They never enter the decision log.
  | { type: "ingestSources"; result: { status: "success"; summary: string }; sources: unknown[] }
  // The Agent's outputs.json failed the deterministic RunResult contract
  // (invalid JSON, schema mismatch, or an undeclared blockerCode) — an error
  // the Agent itself plausibly wrote and can therefore plausibly fix on a
  // fresh attempt. Reuses the same bounded-retry-with-feedback shape as
  // `PollDecision`'s `markFailedRetryable` (external_job_polling.ts):
  // `jobType` is always `undefined` here since this isn't an External Job.
  | {
      type: "markFailedRetryable";
      jobType: string | undefined;
      error: string;
      details: Record<string, unknown> | undefined;
    };

/**
 * Turns a `file_invalid` outcome into either a bounded retry (fresh Run,
 * error surfaced to the Agent via context.md) or a terminal failure once the
 * Mission's invalid-output retry budget (shared with the External Job
 * `resume_mission` budget, `MAX_RETRYABLE_JOB_FAILURES`) is exhausted.
 */
function decideInvalidOutput(
  message: string,
  ctx: { retryableFailureCount: number; parent: RunParent; sourceIngestion?: boolean; sourceEnrichment?: boolean; strategicReview?: boolean; contentPlanning?: boolean; recipeGeneration?: boolean; familySuggestion?: boolean },
): ReconcileDecision {
  // A Job has no Mission to resume: the failure is settled on the Job,
  // which resumes its own execution with the error (bounded, #567).
  if (ctx.sourceIngestion === true || ctx.sourceEnrichment === true || ctx.strategicReview === true || ctx.contentPlanning === true || ctx.recipeGeneration === true || ctx.familySuggestion === true) {
    return { type: "markFailed", code: "file_invalid", message, retryWithFeedback: true };
  }
  const decision = decideBoundedRetry(
    { attempts: ctx.retryableFailureCount },
    { maxAttempts: MAX_RETRYABLE_JOB_FAILURES },
  );
  if (isRetryDecision(decision)) {
    return { type: "markFailedRetryable", jobType: undefined, error: message, details: undefined };
  }
  // Shown to the person on the Mission page: the plain sentence first, the validator's detail (written for the Agent) after.
  return {
    type: "markFailed",
    code: "file_invalid",
    message: `The Agent kept returning a result OpenGroow could not accept, and its retries ran out. Last problem: ${message}`,
  };
}

/**
 * Validates the Agent-supplied blocker code against the Mission type's
 * manifest declaration. `undefined` means the manifest could not be resolved
 * by the caller, so the caller can preserve its existing defensive behavior.
 */
export function validateDeclaredBlockerCode(
  result: RunResult,
  ctx: { missionType: string; blockerCodes?: readonly string[] },
): string | undefined {
  if (result.status !== "blocked_external" || ctx.blockerCodes === undefined) {
    return undefined;
  }
  if (ctx.blockerCodes.includes(result.blockerCode)) {
    return undefined;
  }
  return `blocked_external.blockerCode "${result.blockerCode}" is not declared for Mission type "${ctx.missionType}" (declared: ${ctx.blockerCodes.length > 0 ? ctx.blockerCodes.join(", ") : "none"})`;
}

/**
 * The Publishable text part an Agent hands over before an MCP job (an in_progress RunResult, or a Production Run's
 * result): a Mission type that fetches its media when the job ends (`publish.resource`) needs it now, because nobody
 * runs the Agent again once the job completes. `undefined` when it is fine.
 */
function draftPublishableError(
  ctx: { missionType: string; publish?: { kind: string; resource?: unknown } },
  draft: { kind: string } | undefined,
  carrier: string,
): string | undefined {
  if (ctx.publish !== undefined && isMcpOwnedKind(ctx.publish.kind)) {
    return draft !== undefined ? mcpOwnedPublishableError(ctx.missionType, ctx.publish.kind) : undefined;
  }
  if (ctx.publish?.resource === undefined) return undefined;
  if (draft === undefined) {
    return `publishable is required: Mission type "${ctx.missionType}" declares publish.resource, so ${carrier} must carry the text part of the publishable (kind "${ctx.publish.kind}", caption...) and no media URL`;
  }
  return draft.kind !== ctx.publish.kind
    ? `publishable.kind is "${draft.kind}" but this Mission type declares publish.kind "${ctx.publish.kind}"`
    : undefined;
}

/**
 * Checks the Artifact's Publishable against the Mission type's `publish`
 * declaration (ADR-069). `undefined` when the Mission type declares nothing
 * (it behaves exactly as before) or the result is fine. The message is returned
 * to the Agent, which corrects it in the same Mission.
 */
export function validateDeclaredPublishable(
  result: RunResult,
  ctx: { missionType: string; publish?: { kind: string; require?: readonly string[] } },
): string | undefined {
  if (!ctx.publish) return undefined;
  const publishable = (result.status === "success" || result.status === "needs_human_review" || result.status === "failed")
    ? result.artifact?.publishable
    : undefined;
  if (isMcpOwnedKind(ctx.publish.kind)) {
    if (publishable !== undefined) return mcpOwnedPublishableError(ctx.missionType, ctx.publish.kind);
    // Only the MCP's resource gives the Publishable, after its job: a deliverable without a job has none.
    return result.status === "success" || result.status === "needs_human_review"
      ? `Mission type "${ctx.missionType}" publishes an ${ctx.publish.kind} that its MCP returns: return an in_progress RunResult with the job, OpenGroow fetches the publishable when it completes. If no ${ctx.publish.kind} can be produced, a failed result with the reason is accepted`
      : undefined;
  }
  if (publishable === undefined) {
    // A deliverable that reaches the review (success, or needs_human_review
    // which moves the Mission to `to_validate`) has to be publishable: the
    // review `publish` action sends it. A failed Run has no deliverable.
    return result.status === "success" || result.status === "needs_human_review"
      ? `artifact.publishable is required: Mission type "${ctx.missionType}" declares publish.kind "${ctx.publish.kind}"`
      : undefined;
  }
  return validatePublishableKind(publishable, { ...ctx, publish: ctx.publish });
}

/** The Agent wrote a Publishable for a kind the MCP owns (ADR-074). */
function mcpOwnedPublishableError(missionType: string, kind: string): string {
  return `You must not write publishable: Mission type "${missionType}" publishes an ${kind}, and its MCP returns the whole publishable through publish.resource when the job completes. Remove publishable from your RunResult.`;
}

/**
 * The kind and `publish.require` checks on a Publishable that exists, shared by
 * a Run's own result and by the Publishable OpenGroow assembles from an
 * External Job (`publish.resource`).
 */
export function validatePublishableKind(
  publishable: { kind: string },
  ctx: { missionType: string; publish: { kind: string; require?: readonly string[] } },
): string | undefined {
  if (publishable.kind !== ctx.publish.kind) {
    return `artifact.publishable.kind is "${publishable.kind}" but this Mission type declares publish.kind "${ctx.publish.kind}"`;
  }
  // `publish.require` can only tighten: fields the Template guarantees.
  const missing = (ctx.publish.require ?? []).filter((field) => {
    const value = (publishable as Record<string, unknown>)[field];
    return value === undefined || value === "" || (Array.isArray(value) && value.length === 0);
  });
  if (missing.length > 0) {
    return missing
      .map((field) => `artifact.publishable.${field} is required: Mission type "${ctx.missionType}" declares it in publish.require`)
      .join("; ");
  }
  return undefined;
}

/**
 * Workspace path where a Run's Agent writes its RunResult. A Mission's Run
 * keeps the historical per-Mission layout; a Job's Run writes under its Job
 * folder (`jobs/<job>/outputs/`, deleted once the Job settles).
 */
export function runOutputsFilePath(parent: RunParent, runId: Id<"runs">): string {
  if (parent.kind === "mission") return `missions/${parent.missionId}/outputs/${runId}.json`;
  if (parent.kind === "standalone") return standaloneResultFilePath(parent.runId);
  return jobResultFilePath(parent.jobId, runId);
}

/**
 * Decide the next step for a `running` Run given a snapshot of what's known
 * so far: whether the openclaw exec finished, whether its outputs file has
 * been read, and what that file contained. Pure — no Convex ctx, no I/O.
 *
 * This is the state machine `reconcileRuns` walks every tick: no exec result
 * yet → wait or time out; exec failed → fail; exec ok and no read dispatched
 * yet → enqueue a read; read dispatched but no result yet → wait; read
 * failed → fail; content invalid JSON/schema → fail; a `RunResult` with
 * `status: "in_progress"` → park as `awaiting_job`; any other valid
 * `RunResult` → complete.
 */
export function decideReconciliation(
  snapshot: ReconcileSnapshot,
  ctx: {
    parent: RunParent;
    sourceIngestion?: boolean;
    strategicReview?: boolean;
    contentPlanning?: boolean;
    recipeGeneration?: boolean;
    familySuggestion?: boolean;
    sourceEnrichment?: boolean;
    runId: Id<"runs">;
    missionType: string;
    blockerCodes?: readonly string[];
    skipReasons?: readonly string[];
    /** The Mission type's `publish` declaration, when it has one (ADR-069). */
    publish?: { kind: string; require?: readonly string[]; targets?: readonly string[]; resource?: unknown };
    /** The Mission type's production declaration. The Agent supplies generated values for this tool. */
    production?: MissionTypeProduction;
    retryableFailureCount: number;
  },
): ReconcileDecision {
  if (snapshot.execResult && snapshot.execResult.ok === false) {
    return {
      type: "markFailed",
      code: snapshot.execResult.errorCode ?? "runtime",
      message: snapshot.execResult.error ?? "openclaw exec failed",
    };
  }

  if (!snapshot.execResult) {
    if (!snapshot.timedOut) return { type: "wait" };
    // Timed out with no exec-completion signal — e.g. the openclaw exec's
    // underlying OS process hung after finishing its work instead of
    // exiting, or the Agent is simply still working past its own session
    // budget (observed live: the openclaw-agent OS process was still
    // actively running well after OpenGroow gave up on it). The Agent may
    // already have written a valid RunResult to the workspace, or may write
    // one shortly, so attempt the same salvage read the exec-ok path below
    // would do rather than discard work in progress.
    if (!snapshot.salvageTimedOut) {
      if (snapshot.resultReadCommandId && snapshot.readResult?.ok === false) {
        // A resolved "not found" this early just means the Agent hasn't
        // written its result yet — not that it never will. Retry instead of
        // treating a single ENOENT as final; only the grace period below
        // gets to make that call.
        if (!snapshot.workspaceKey) {
          return {
            type: "markFailed",
            code: "dispatch_inputs_missing",
            message: "projectAgent.workspaceKey missing during reconcile",
          };
        }
        return {
          type: "enqueueRead",
          role: "result",
          filePath: runOutputsFilePath(ctx.parent, ctx.runId),
        };
      }
      // Otherwise fall through to the shared enqueueRead/readResult handling
      // below: no read dispatched yet, one is in flight, or one already
      // found a (successful) result.
    } else if (snapshot.finalReadCommandId) {
      // Already gave the stale not-found one final, dedicated read — resolve
      // on its outcome instead of the earlier (possibly stale) readResult.
      if (!snapshot.finalReadResult) return { type: "wait" };
      if (snapshot.finalReadResult.ok === false) {
        // One final read was already spent (finalReadCommandId is set) and it
        // still came back not-found — the shared bounded-retry primitive
        // (ADR-033) confirms the one-attempt salvage budget is exhausted.
        const decision = decideBoundedRetry(
          { attempts: 1 },
          { maxAttempts: SALVAGE_FINAL_READ_MAX_ATTEMPTS },
        );
        if (isTerminalDecision(decision)) {
          return {
            type: "markFailed",
            code: "file_missing",
            message: formatMissingOutputMessage(
              runOutputsFilePath(ctx.parent, ctx.runId),
              snapshot.finalReadResult.error,
            ),
          };
        }
      }
      // A genuine success landed on the final read — fall through to the
      // shared content-parsing handling below via `effectiveReadResult`.
    } else if (snapshot.readResult?.ok === false) {
      // The cached readResult straddled the grace-period boundary and may
      // simply be stale — e.g. the Agent's output file appeared moments
      // after this read was taken. Give it exactly one more, final, fresh
      // read before concluding failure — the shared bounded-retry primitive
      // (ADR-033) grants this one salvage attempt; `finalReadCommandId`, set
      // by the caller once this decision is applied, carries the
      // "already used" state so the branch above is what actually checks the
      // bound once this one attempt comes back.
      if (!snapshot.workspaceKey) {
        return {
          type: "markFailed",
          code: "dispatch_inputs_missing",
          message: "projectAgent.workspaceKey missing during reconcile",
        };
      }
      return {
        type: "enqueueRead",
        role: "final",
        filePath: runOutputsFilePath(ctx.parent, ctx.runId),
      };
    } else if (snapshot.resultReadCommandId && !snapshot.readResult) {
      // Give up for good once the salvage read has also had its own bounded
      // grace period without ever resolving.
      return { type: "markFailed", code: "timeout", message: `Run exceeded ${snapshot.maxMs} ms` };
    }
    // salvageTimedOut with a resolved successful readResult falls through to
    // the shared handling below, which reports the precise
    // file_invalid/success outcome now that we're done giving the Agent the
    // benefit of the doubt.
  }

  const effectiveReadResult = snapshot.finalReadResult ?? snapshot.readResult;

  if (!snapshot.resultReadCommandId) {
    // Invariant: workspaceKey is non-null here — dispatch already required it,
    // and a run only reaches `running` after a successful dispatch.
    if (!snapshot.workspaceKey) {
      return {
        type: "markFailed",
        code: "dispatch_inputs_missing",
        message: "projectAgent.workspaceKey missing during reconcile",
      };
    }
    return {
      type: "enqueueRead",
      role: "result",
      filePath: runOutputsFilePath(ctx.parent, ctx.runId),
    };
  }

  if (!effectiveReadResult) return { type: "wait" };

  const outputsPath = runOutputsFilePath(ctx.parent, ctx.runId);

  if (effectiveReadResult.ok === false) {
    return {
      type: "markFailed",
      code: "file_missing",
      message: formatMissingOutputMessage(outputsPath, effectiveReadResult.error),
    };
  }

  const content = effectiveReadResult.data?.content;
  if (typeof content !== "string") {
    return {
      type: "markFailed",
      code: "file_missing",
      message: formatMissingOutputMessage(outputsPath),
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (err) {
    return decideInvalidOutput(err instanceof Error ? err.message : "invalid JSON", ctx);
  }

  // A Strategic Review's result file is the envelope itself; Convex validates it where it persists it.
  if (ctx.strategicReview === true) return { type: "persistStrategicReview", envelope: parsed };

  // A Content Planning result is the envelope itself; Convex validates it where it persists it.
  if (ctx.contentPlanning === true) return { type: "persistContentPlan", envelope: parsed };

  // A Recipe Generation's result is the envelope itself; Convex validates it where it stores it.
  if (ctx.recipeGeneration === true) return { type: "persistRecipeProposal", envelope: parsed };

  // A Family Suggestion's result is the envelope itself; Convex validates it where it stores it.
  if (ctx.familySuggestion === true) return { type: "persistClassificationProposal", envelope: parsed };

  // A Source ingestion or enrichment Job's result has its own type.
  if (ctx.sourceIngestion === true || ctx.sourceEnrichment === true) {
    const sourceResult = sourceRunResultSchema.safeParse(parsed);
    if (!sourceResult.success) {
      return decideInvalidOutput(formatRunResultIssues(sourceResult.error, parsed), ctx);
    }
    if (sourceResult.data.status === "failed") {
      return { type: "markCompleted", result: sourceResult.data };
    }
    if (sourceResult.data.status === "in_progress") {
      const { summary, sources, job } = sourceResult.data;
      return {
        type: "markAwaitingJob",
        job: {
          serverName: job.mcpServer,
          jobId: job.jobId,
          summary,
          reviewQuestions: [],
          jobType: job.jobType,
          missionType: ctx.missionType,
          ...(job.sourceRef !== undefined ? { sourceRef: job.sourceRef } : {}),
          ...(job.sourcePosition !== undefined ? { sourcePosition: job.sourcePosition } : {}),
        },
        sources,
      };
    }
    return {
      type: "ingestSources",
      result: { status: "success", summary: sourceResult.data.summary },
      sources: sourceResult.data.sources,
    };
  }

  // A successful production result supplies the values requested by the Technical Recipe.
  if (ctx.production !== undefined && (parsed as { status?: unknown } | null)?.status === "success") {
    const production = productionResultSchema.safeParse(parsed);
    if (!production.success) return decideInvalidOutput(formatRunResultIssues(production.error, parsed), ctx);
    const draftError = draftPublishableError(ctx, production.data.publishable, "the result");
    if (draftError !== undefined) return decideInvalidOutput(draftError, ctx);
    return {
      type: "submitProduction",
      production: ctx.production,
      content: production.data.content,
      summary: production.data.summary ?? "Production submitted.",
      ...(production.data.publishable !== undefined ? { publishableDraft: production.data.publishable } : {}),
    };
  }

  const validation = runResultSchema.safeParse(parsed);
  if (!validation.success) {
    return decideInvalidOutput(formatRunResultIssues(validation.error, parsed), ctx);
  }

  // The agent dispatched a long-running MCP job and handed back a pointer
  // instead of polling it to completion. Park the run in `awaiting_job`;
  // the separate External Job polling loop takes it from here (issue #138).
  if (validation.data.status === "in_progress") {
    const draftError = draftPublishableError(ctx, validation.data.publishable, "the in_progress RunResult");
    if (draftError !== undefined) return decideInvalidOutput(draftError, ctx);
    return {
      type: "markAwaitingJob",
      job: {
        serverName: validation.data.job.mcpServer,
        jobId: validation.data.job.jobId,
        summary: validation.data.summary,
        reviewQuestions: validation.data.reviewQuestions,
        jobType: validation.data.job.jobType,
        missionType: ctx.missionType,
        ...(validation.data.job.sourceRef !== undefined ? { sourceRef: validation.data.job.sourceRef } : {}),
        ...(validation.data.publishable !== undefined ? { publishableDraft: validation.data.publishable } : {}),
      },
    };
  }

  if (validation.data.status === "skipped" &&
      (ctx.parent.kind !== "mission" || !ctx.skipReasons?.includes(validation.data.skipReason))) {
    return decideInvalidOutput(`Undeclared skipReason "${validation.data.skipReason}" for ${ctx.missionType}`, ctx);
  }
  const blockerError = validateDeclaredBlockerCode(validation.data, ctx);
  if (blockerError) {
    return decideInvalidOutput(blockerError, ctx);
  }

  const publishableError = validateDeclaredPublishable(validation.data, ctx);
  if (publishableError) {
    return decideInvalidOutput(publishableError, ctx);
  }

  return { type: "markCompleted", result: validation.data };
}
