import { v } from "convex/values";
import { projectTimezoneOf } from "./project_timezone.js";
import { internalMutation, internalQuery, mutation, type MutationCtx } from "./_generated/server.js";
import type { Doc, Id } from "./_generated/dataModel.js";
import { standaloneInFlight } from "./recipe_generation_shared.js";
import { requireOwnedRow } from "./instance_ownership.js";
import { skipJobOnOutdatedTemplate } from "./jobs_outdated.js";
import { newRunBlock } from "./template_runnable.js";
import { PREPARES_CYCLE, reviewFailed, reviewSucceeded } from "./strategic_cycle_preparation.js";
import { latestOf, persistStrategicReview } from "./strategic_reviews.js";
import { analysisDaysOf, isValidAnalysisDays, MAX_ANALYSIS_DAYS, MIN_ANALYSIS_DAYS } from "@opengroow/protocol/strategic-review-period";
import type { RunResult } from "./run_result.js";
import { CONTEXT_PROVIDER_RENDERERS } from "./mission_dispatcher/context_providers.js";

// The `strategic_review` Job type (ADR-085, issue #166). A Job of the Strategy
// Agent, not a Mission: it creates no Mission and no Production Recipe. It has
// no recurrence (ADR-108, issue #417): a Run starts from the preparation of a
// Strategic Cycle, which it is pinned to and continues, or from a Run Now,
// standalone, which only updates the Strategic Memory. When a Run starts, Convex
// pins on the Run (`run.strategicReview`) the analysis period resolved from
// `analysisDays` and the Project's latest Strategic Review as its base; neither
// comes from the Agent. Its result is validated and persisted by
// `settleStrategicReviewRun`.

export const STRATEGIC_REVIEW_JOB_TYPE = "strategic_review" as const;
/** Tries of one execution (the first plus its retries after an invalid result). */
export const MAX_STRATEGIC_REVIEW_TRIES = 3;

const DAY_MS = 86_400_000;
const IN_FLIGHT = new Set(["pending", "dispatching", "running", "awaiting_job"]);

export type StrategicReviewPins = NonNullable<Doc<"runs">["strategicReview"]>;

type StrategicReviewRuntime = {
  /** The cycle whose preparation queued the next Run. */
  [PREPARES_CYCLE]?: Id<"strategicCycles">;
  runNowRequestedAt?: number;
  runNowRestorePaused?: boolean;
  inFlightRunId?: Id<"runs">;
  inFlightTries?: number;
  inFlightErrors?: string[];
};

function runtimeOf(job: Doc<"jobs">): StrategicReviewRuntime {
  return job.runtime && typeof job.runtime === "object" && !Array.isArray(job.runtime) ? (job.runtime as StrategicReviewRuntime) : {};
}

/** The text a Strategic Review Run reads: the pinned period and how to use it (context provider). */
export function buildStrategicReviewRunFile(pins: { periodStart: number; periodEnd: number; timezone?: string }): string {
  const section = CONTEXT_PROVIDER_RENDERERS["strategic-review-period"](pins);
  return [
    "# Strategic Review",
    "",
    "This session is a Strategic Review Job, not a Mission: analyze the performance of the period below and return the result described in your Job instructions (jobs/strategic-review.md). Nothing here creates a Mission.",
    "",
    section ?? "",
  ].join("\n");
}

async function loadOwnedJob(ctx: MutationCtx, jobId: Id<"jobs">): Promise<Doc<"jobs">> {
  const job = await ctx.db.get(jobId);
  if (!job || job.type !== STRATEGIC_REVIEW_JOB_TYPE) throw new Error("Forbidden");
  await requireOwnedRow(ctx, job);
  return job;
}

/** Sets how many days back a Run analyzes. The frequency is the Job's own recurrence, independent of it. */
export const setAnalysisDays = mutation({
  args: { jobId: v.id("jobs"), analysisDays: v.number() },
  handler: async (ctx, args) => {
    const job = await loadOwnedJob(ctx, args.jobId);
    if (!isValidAnalysisDays(args.analysisDays)) {
      throw new Error(`analysisDays must be an integer between ${MIN_ANALYSIS_DAYS} and ${MAX_ANALYSIS_DAYS}`);
    }
    const config = job.config && typeof job.config === "object" && !Array.isArray(job.config) ? job.config : {};
    await ctx.db.patch(job._id, { config: { ...config, analysisDays: args.analysisDays }, updatedAt: Date.now() });
  },
});

async function agentIsActive(ctx: MutationCtx, job: Doc<"jobs">): Promise<boolean> {
  const agent = await ctx.db
    .query("projectAgents")
    .withIndex("by_instance_template", (q) => q.eq("instanceId", job.instanceId).eq("templateId", job.templateId))
    .unique();
  return agent?.status === "active" && agent.workspaceKey !== undefined;
}

async function hasRunInFlight(ctx: MutationCtx, job: Doc<"jobs">): Promise<boolean> {
  const runId = runtimeOf(job).inFlightRunId;
  const run = runId ? await ctx.db.get(runId) : null;
  return run !== null && IN_FLIGHT.has(run.status);
}

async function agentNameOf(ctx: MutationCtx, job: Doc<"jobs">): Promise<string> {
  const agent = await ctx.db
    .query("projectAgents")
    .withIndex("by_instance_template", (q) => q.eq("instanceId", job.instanceId).eq("templateId", job.templateId))
    .unique();
  return agent?.openclawAgentName ?? job.templateId;
}

/** Creates the Run with its pins: the period ends now, the base is the Project's latest Review, the cycle it prepares. */
async function startRun(ctx: MutationCtx, job: Doc<"jobs">, now: number, cycleId: Id<"strategicCycles"> | undefined): Promise<Id<"runs">> {
  const latest = await latestOf(ctx, job.instanceId);
  const pins: StrategicReviewPins = {
    periodStart: now - analysisDaysOf(job.config) * DAY_MS,
    periodEnd: now,
    ...(latest ? { baseReviewId: latest._id } : {}),
    ...(cycleId ? { strategicCycleId: cycleId } : {}),
  };
  const runId = await ctx.db.insert("runs", {
    jobId: job._id, ownerId: job.ownerId, instanceId: job.instanceId, templateId: job.templateId,
    agentName: await agentNameOf(ctx, job), sessionKey: "", status: "pending", strategicReview: pins, createdAt: now, updatedAt: now,
  });
  await ctx.db.patch(runId, { sessionKey: `mega-run-${runId}` });
  await ctx.db.patch(job._id, {
    latestRunId: runId, lastRunAt: now,
    runtime: { ...consumedRuntime(job), inFlightRunId: runId, inFlightTries: 0 },
    updatedAt: now,
  });
  return runId;
}

/** The runtime once the manual claim, and the cycle it prepares, are consumed (an in-flight marker is set by the caller). */
function consumedRuntime(job: Doc<"jobs">): StrategicReviewRuntime {
  const { runNowRequestedAt: _a, runNowRestorePaused: _b, [PREPARES_CYCLE]: _c, ...rest } = runtimeOf(job);
  return rest;
}

/** A retry of a Run that failed on an invalid result: a new Run holding the same pins. */
async function retryRun(ctx: MutationCtx, job: Doc<"jobs">, run: Doc<"runs">, tries: number, errors: string[]): Promise<void> {
  const now = Date.now();
  const retryId = await ctx.db.insert("runs", {
    jobId: job._id, ownerId: job.ownerId, instanceId: job.instanceId, templateId: job.templateId,
    agentName: run.agentName, sessionKey: "", status: "pending", resumedFromRunId: run._id,
    ...(run.strategicReview ? { strategicReview: run.strategicReview } : {}),
    createdAt: now, updatedAt: now,
  });
  await ctx.db.patch(retryId, { sessionKey: `mega-run-${retryId}` });
  await ctx.db.patch(job._id, {
    latestRunId: retryId, lastRunAt: now,
    runtime: { ...runtimeOf(job), inFlightRunId: retryId, inFlightTries: tries, inFlightErrors: errors },
    updatedAt: now,
  });
}

/** Ends the Job's current execution with an outcome; the manual claim of a newer Run Now is kept. */
export async function finishStrategicReviewJob(ctx: MutationCtx, job: Doc<"jobs">, outcome: "succeeded" | "failed", summary?: string, error?: string): Promise<void> {
  const runtime = runtimeOf(job);
  await ctx.db.patch(job._id, {
    runtime: {
      ...(runtime.runNowRequestedAt !== undefined ? { runNowRequestedAt: runtime.runNowRequestedAt } : {}),
      ...(runtime.runNowRestorePaused !== undefined ? { runNowRestorePaused: runtime.runNowRestorePaused } : {}),
    },
    lastOutcome: outcome,
    lastSummary: summary,
    lastError: outcome === "failed" ? error : undefined,
    updatedAt: Date.now(),
  });
}

/** The Job's execution failed for good: so does the Review of the cycle it prepares, which plans nothing more. */
async function failExecution(ctx: MutationCtx, job: Doc<"jobs">, run: Doc<"runs">, error: string): Promise<void> {
  await finishStrategicReviewJob(ctx, job, "failed", undefined, error);
  const cycleId = run.strategicReview?.strategicCycleId;
  if (cycleId) await reviewFailed(ctx, cycleId, error);
}

/** A Run failed or was cancelled: retried with the same pins when asked and within budget, else the Job fails. */
export async function failStrategicReviewRun(ctx: MutationCtx, run: Doc<"runs">, jobId: Id<"jobs">, error: string, retry: boolean): Promise<void> {
  const job = await ctx.db.get(jobId);
  if (!job || job.type !== STRATEGIC_REVIEW_JOB_TYPE) return;
  const runtime = runtimeOf(job);
  if (runtime.inFlightRunId !== run._id) return;
  const tries = (runtime.inFlightTries ?? 0) + 1;
  if (retry && tries < MAX_STRATEGIC_REVIEW_TRIES) {
    // ADR-091: a retry is a new Run, refused on an outdated Template; the Job's execution ends with the reason.
    const block = await newRunBlock(ctx, job.instanceId, job.templateId);
    if (block) {
      await failExecution(ctx, job, run, block);
      return;
    }
    await retryRun(ctx, job, run, tries, [error]);
    return;
  }
  await failExecution(ctx, job, run, error);
}

/** What a failed Review says: a memory conflict has its own reason, the rest quote the validation message. */
function persistFailureMessage(reason: "invalid_result" | "invalid_references" | "memory_conflict", message: string): string {
  return reason === "memory_conflict" ? `memory_conflict: ${message} Nothing was saved; the next Run starts from the newest memory.` : `${reason}: ${message}`;
}

/**
 * A strategic_review Run ended with its result file (#168): the envelope is validated and persisted as a Review
 * with the pins taken at dispatch. A result that cannot be persisted fails the Run with a readable reason and
 * changes nothing; an invalid one is retried like any invalid result, a memory conflict never is.
 */
export async function settleStrategicReviewRun(ctx: MutationCtx, run: Doc<"runs">, jobId: Id<"jobs">, result: RunResult, envelope: unknown): Promise<void> {
  const now = Date.now();
  const pins = run.strategicReview;
  const outcome = !pins
    ? ({ ok: false, reason: "invalid_result", message: "The Run carries no period to analyze." } as const)
    : envelope === undefined
      ? ({ ok: false, reason: "invalid_result", message: "The Run returned no Strategic Review result." } as const)
      : await persistStrategicReview(ctx, {
        instanceId: run.instanceId, runId: run._id, periodStart: pins.periodStart, periodEnd: pins.periodEnd,
        ...(pins.baseReviewId ? { baseReviewId: pins.baseReviewId } : {}),
        ...(pins.strategicCycleId ? { strategicCycleId: pins.strategicCycleId } : {}),
        envelope,
      });
  if (outcome.ok) {
    await ctx.db.patch(run._id, { status: "completed", result, completedAt: now, updatedAt: now });
    const job = await ctx.db.get(jobId);
    if (job && runtimeOf(job).inFlightRunId === run._id) {
      await finishStrategicReviewJob(ctx, job, "succeeded", outcome.memoryChanged ? "Strategic Memory updated" : "Strategic Memory unchanged");
      // The preparation the Run was pinned to goes on with Content Planning; a standalone Review continues nothing.
      if (pins?.strategicCycleId) await reviewSucceeded(ctx, pins.strategicCycleId);
    }
    return;
  }
  const errorMessage = persistFailureMessage(outcome.reason, outcome.message);
  await ctx.db.patch(run._id, { status: "failed", errorMessage, completedAt: now, updatedAt: now });
  await failStrategicReviewRun(ctx, run, jobId, errorMessage, outcome.reason !== "memory_conflict");
}

/** Settles a queued claim that starts no Run: it is consumed, and the Review of the cycle it prepared fails. */
async function dropClaim(ctx: MutationCtx, job: Doc<"jobs">, now: number, patch: Partial<Doc<"jobs">>, cycleId: Id<"strategicCycles"> | undefined, error?: string): Promise<void> {
  const restorePaused = runtimeOf(job).runNowRestorePaused === true;
  await ctx.db.patch(job._id, { runNowAt: undefined, ...(restorePaused ? { state: "paused" as const } : {}), runtime: consumedRuntime(job), updatedAt: now, ...patch });
  if (cycleId && error) await reviewFailed(ctx, cycleId, error);
}

/**
 * Starts the queued Runs: a Run Now, or the Review of a cycle's preparation (the Job has no recurrence, ADR-108). The
 * Review of a preparation waits while another Run of the Job is in flight.
 */
export const tick = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const due = await ctx.db.query("jobs").withIndex("by_type_runNowAt", (q) => q.eq("type", STRATEGIC_REVIEW_JOB_TYPE).gte("runNowAt", 0).lte("runNowAt", now)).take(100);
    for (const job of due) {
      const cycleId = runtimeOf(job)[PREPARES_CYCLE];
      const block = await newRunBlock(ctx, job.instanceId, job.templateId);
      if (await skipJobOnOutdatedTemplate(ctx, job, now)) {
        if (cycleId) await dropClaim(ctx, job, now, {}, cycleId, block ?? "The Agent's Template is outdated.");
        continue;
      }
      // A Standalone Run holds the Agent (ADR-087): postpone without writing, the Run Now stays queued.
      if (await standaloneInFlight(ctx, job.instanceId, job.templateId)) continue;
      if (await hasRunInFlight(ctx, job)) {
        // The Review of a preparation starts once the Run in flight ends; a Run Now is consumed.
        if (!cycleId) await dropClaim(ctx, job, now, { lastOutcome: "skipped" }, undefined);
        continue;
      }
      if (!(await agentIsActive(ctx, job))) {
        const error = "The Agent is not active.";
        await dropClaim(ctx, job, now, { lastRunAt: now, lastOutcome: "failed", lastError: error }, cycleId, error);
        continue;
      }
      const restorePaused = runtimeOf(job).runNowRestorePaused === true;
      await ctx.db.patch(job._id, { runNowAt: undefined, ...(restorePaused ? { state: "paused" as const } : {}) });
      await startRun(ctx, job, now, cycleId);
    }
  },
});

export const isStrategicReviewRun = internalQuery({
  args: { runId: v.id("runs") },
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    const jobId = (run as (typeof run & { jobId?: Id<"jobs"> }) | null)?.jobId;
    return jobId !== undefined && (await ctx.db.get(jobId))?.type === STRATEGIC_REVIEW_JOB_TYPE;
  },
});

/** What dispatching a Run needs; the pins come from the Run itself, never recomputed. */
export const loadDispatchInputs = internalQuery({
  args: { runId: v.id("runs") },
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    const jobId = (run as (typeof run & { jobId?: Id<"jobs"> }) | null)?.jobId;
    if (!run || !jobId || !run.strategicReview) return null;
    const job = await ctx.db.get(jobId);
    if (!job || job.type !== STRATEGIC_REVIEW_JOB_TYPE) return null;
    const agent = await ctx.db
      .query("projectAgents")
      .withIndex("by_instance_template", (q) => q.eq("instanceId", run.instanceId).eq("templateId", job.templateId))
      .unique();
    if (!agent?.workspaceKey) return null;
    return {
      run: { _id: run._id, agentName: run.agentName, sessionKey: run.sessionKey },
      workspaceKey: agent.workspaceKey,
      instanceId: run.instanceId,
      templateId: job.templateId,
      jobId: job._id,
      pins: run.strategicReview,
      timezone: await projectTimezoneOf(ctx, run.instanceId),
    };
  },
});
