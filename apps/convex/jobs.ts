import type { JobTypeName } from "@opengroow/agent-templates";
import { projectTimezoneOf } from "./project_timezone.js";
import { getTemplateRegistry } from "./template_registry.js";
import { assertNewRunAllowed } from "./template_runnable.js";
import { v } from "convex/values";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server.js";
import { internal } from "./_generated/api.js";
import type { Doc, Id } from "./_generated/dataModel.js";
import { ownerIdsFor, requireOwnedRow } from "./instance_ownership.js";
import { ownerOfInstance } from "./projects.js";
import { frequencyV } from "./validators.js";
import { computeNextRunAt, type Frequency } from "./schedules/frequency.js";
import { DEFAULT_ANALYSIS_DAYS } from "@opengroow/protocol/strategic-review-period";
import { STRATEGIC_REVIEW_JOB_TYPE } from "./strategic_review_jobs.js";
import { defaultContentPlanningConfig } from "./content_planning_jobs.js";
import { CONTENT_PLANNING_JOB_TYPE } from "./content_planning_shared.js";
import { isSingleJobType } from "@opengroow/protocol/marketing-loop";
import { assertResumable, pinChosenJob } from "./marketing_loop_jobs.js";
import { followsStrategicReview } from "./planning_cycle.js";
import { cancelRunDoc } from "./runs.js";

const DEFAULT_FREQUENCY: Frequency = { unit: "daily", hour: 6, minute: 0 };
// A Strategic Review learns from accumulated results: every 7 days (Monday), not every day.
const STRATEGIC_REVIEW_DEFAULT_FREQUENCY: Frequency = { unit: "weekly", dayOfWeek: 1, hour: 6, minute: 0 };

const JOB_DISPLAY_ORDER: Record<string, number> = {
  source_ingestion: 0,
  strategic_review: 1,
  content_planning: 2,
  source_enrichment: 3,
};

// The tick that runs each Job type. A Job type absent from here has no runner: the sync creates no Job for it, even
// when an installed Template version still declares it (ADR-089: `source_routing`, ADR-101: `source_scoring`).
const JOB_RUNNERS = {
  source_ingestion: internal.source_jobs.tick,
  source_enrichment: internal.source_enrichment_jobs.tick,
  [STRATEGIC_REVIEW_JOB_TYPE]: internal.strategic_review_jobs.tick,
  [CONTENT_PLANNING_JOB_TYPE]: internal.content_planning_jobs.tick,
} as const;

function jobRunnerOf(type: string) {
  return Object.prototype.hasOwnProperty.call(JOB_RUNNERS, type) ? JOB_RUNNERS[type as keyof typeof JOB_RUNNERS] : undefined;
}

function ownerSubjectOf(userId: string): string {
  return userId.slice(userId.lastIndexOf("|") + 1);
}

function frequencyOf(job: Doc<"jobs">): Frequency {
  return {
    unit: job.unit,
    ...(job.dayOfWeek !== undefined ? { dayOfWeek: job.dayOfWeek } : {}),
    ...(job.dayOfMonth !== undefined ? { dayOfMonth: job.dayOfMonth } : {}),
    hour: job.hour,
    minute: job.minute,
  };
}

const IN_FLIGHT_RUN_STATUSES: ReadonlySet<Doc<"runs">["status"]> = new Set([
  "pending",
  "dispatching",
  "running",
  "awaiting_job",
]);

export function jobLabel(type: Doc<"jobs">["type"]): string {
  switch (type) {
    case "source_ingestion": return "Social source ingestion";
    case "source_enrichment": return "Source enrichment";
    case "strategic_review": return "Strategic review";
    case "content_planning": return "Content planning";
    default: return type;
  }
}

function inFlightRunId(job: Doc<"jobs">): Id<"runs"> | undefined {
  if (!job.runtime || typeof job.runtime !== "object" || Array.isArray(job.runtime)) return undefined;
  const value = (job.runtime as Record<string, unknown>).inFlightRunId;
  return typeof value === "string" ? value as Id<"runs"> : undefined;
}

/** Whether the job has a Run in flight: its last outcome is then about an earlier execution. */
export async function isJobRunning(ctx: QueryCtx, job: Doc<"jobs">): Promise<boolean> {
  const runId = inFlightRunId(job);
  const run = runId ? await ctx.db.get(runId) : null;
  return run !== null && IN_FLIGHT_RUN_STATUSES.has(run.status);
}

function runtimeOf(job: Doc<"jobs">): Record<string, unknown> {
  return job.runtime && typeof job.runtime === "object" && !Array.isArray(job.runtime)
    ? job.runtime as Record<string, unknown>
    : {};
}

function compareJobsForDisplay(a: Doc<"jobs">, b: Doc<"jobs">): number {
  const typeOrder = (job: Doc<"jobs">) => JOB_DISPLAY_ORDER[job.type] ?? Number.MAX_SAFE_INTEGER;
  const byTypeOrder = typeOrder(a) - typeOrder(b);
  if (byTypeOrder !== 0) return byTypeOrder;

  const byTemplate = a.templateId.localeCompare(b.templateId);
  if (byTemplate !== 0) return byTemplate;

  const byType = a.type.localeCompare(b.type);
  if (byType !== 0) return byType;

  const byCreatedAt = a.createdAt - b.createdAt;
  return byCreatedAt !== 0 ? byCreatedAt : a._id.localeCompare(b._id);
}

function assertValidFrequency(frequency: Frequency): void {
  const inRange = (value: number | undefined, min: number, max: number) =>
    value !== undefined && Number.isInteger(value) && value >= min && value <= max;
  if (!inRange(frequency.hour, 0, 23) || !inRange(frequency.minute, 0, 59)) {
    throw new Error("Invalid time of day");
  }
  if (frequency.unit === "weekly" && !inRange(frequency.dayOfWeek, 0, 6)) {
    throw new Error("Invalid day of week");
  }
  if (frequency.unit === "monthly" && !inRange(frequency.dayOfMonth, 1, 31)) {
    throw new Error("Invalid day of month");
  }
}

async function findJob(ctx: MutationCtx, instanceId: string, templateId: string, type: JobTypeName) {
  return await ctx.db
    .query("jobs")
    .withIndex("by_instance_type_template", (q) =>
      q.eq("instanceId", instanceId).eq("type", type).eq("templateId", templateId),
    )
    .unique();
}

/** Provision the explicit Job capabilities declared by an Agent Template. */
export async function syncJobsWithAgentStatus(
  ctx: MutationCtx,
  agent: { instanceId: string; templateId: string; status: Doc<"projectAgents">["status"] },
): Promise<void> {
  const instance = await ctx.db
    .query("instances")
    .withIndex("by_openclaw_id", (q) => q.eq("openclawId", agent.instanceId))
    .unique();
  const instanceOwner = instance ? await ownerOfInstance(ctx, instance) : undefined;
  if (!instanceOwner) return;
  const ownerId = ownerSubjectOf(instanceOwner);

  const now = Date.now();
  if (agent.status === "inactive") {
    for await (const job of ctx.db
      .query("jobs")
      .withIndex("by_instance_template", (q) =>
        q.eq("instanceId", agent.instanceId).eq("templateId", agent.templateId),
      )) {
      if (job.state === "active") await ctx.db.patch(job._id, { state: "paused", updatedAt: now });
    }
    return;
  }
  if (agent.status !== "active") return;

  // The Instance id identifies the Project the Template is resolved for.
  const declarations = (await getTemplateRegistry(ctx).resolve(agent.instanceId, agent.templateId))?.manifest.jobTypes ?? [];
  for (const declaration of declarations) {
    if (!jobRunnerOf(declaration.type)) continue;
    // A single type already has its chosen Job: a later one arrives paused (ADR-097).
    const singleType = isSingleJobType(declaration.type) ? declaration.type : undefined;
    const chosen = singleType ? await pinChosenJob(ctx, agent.instanceId, singleType) : null;
    const existing = await findJob(ctx, agent.instanceId, agent.templateId, declaration.type);
    if (existing) {
      if (existing.ownerId !== ownerId) {
        await ctx.db.patch(existing._id, { ownerId, updatedAt: now });
      }
      continue;
    }

    // Strategic Review and Content Planning learn from or plan against accumulated results: weekly, not daily.
    const frequency = declaration.type === STRATEGIC_REVIEW_JOB_TYPE || declaration.type === CONTENT_PLANNING_JOB_TYPE ? STRATEGIC_REVIEW_DEFAULT_FREQUENCY : DEFAULT_FREQUENCY;
    const timezone = await projectTimezoneOf(ctx, agent.instanceId);
    await ctx.db.insert("jobs", {
      ownerId,
      instanceId: agent.instanceId,
      templateId: agent.templateId,
      type: declaration.type,
      state: chosen ? "paused" : "active",
      config: declaration.type === STRATEGIC_REVIEW_JOB_TYPE
        ? { analysisDays: DEFAULT_ANALYSIS_DAYS }
        : declaration.type === CONTENT_PLANNING_JOB_TYPE ? defaultContentPlanningConfig() : {},
      runtime: declaration.type === "source_ingestion" ? { cursorAt: now } : {},
      unit: frequency.unit,
      ...(frequency.unit === "weekly" ? { dayOfWeek: frequency.dayOfWeek } : {}),
      hour: frequency.hour,
      minute: frequency.minute,
      timezone,
      nextRunAt: computeNextRunAt(frequency, timezone, now),
      createdAt: now,
      updatedAt: now,
    });
    if (singleType && !chosen) await pinChosenJob(ctx, agent.instanceId, singleType);
  }
}

export const listByInstance = query({
  args: { instanceId: v.string() },
  handler: async (ctx, args) => {
    const ownerIds = await ownerIdsFor(ctx, args.instanceId);
    if (ownerIds === null) return [];

    const jobs = new Map<Id<"jobs">, Doc<"jobs">>();
    for (const ownerId of ownerIds) {
      const rows = await ctx.db
        .query("jobs")
        .withIndex("by_instance_owner", (q) => q.eq("instanceId", args.instanceId).eq("ownerId", ownerId))
        .take(100);
      for (const row of rows) jobs.set(row._id, row);
    }

    // The lifecycle is read from the installed Template version, one resolution per Template.
    const registry = getTemplateRegistry(ctx);
    const templateIds = [...new Set([...jobs.values()].map((job) => job.templateId))];
    const templates = new Map(await Promise.all(templateIds.map(async (templateId) =>
      [templateId, await registry.resolve(args.instanceId, templateId)] as const)));

    return await Promise.all([...jobs.values()]
      .sort(compareJobsForDisplay)
      .map(async (job) => {
        const agent = await ctx.db.query("projectAgents").withIndex("by_instance_template", (q) =>
          q.eq("instanceId", job.instanceId).eq("templateId", job.templateId),
        ).unique();
        const runId = inFlightRunId(job);
        const run = runId ? await ctx.db.get(runId) : null;
        const latestRun = await ctx.db.query("runs").withIndex("by_job", (q) => q.eq("jobId", job._id)).order("desc").first();
        return {
          _id: job._id,
          type: job.type,
          jobType: job.type,
          lifecycle: templates.get(job.templateId)?.manifest.jobTypes?.find((declaration) => declaration.type === job.type)?.lifecycle,
          label: jobLabel(job.type),
          agentName: jobLabel(job.type),
          templateId: job.templateId,
          state: job.state,
          config: job.config,
          runtime: job.runtime,
          unit: job.unit,
          dayOfWeek: job.dayOfWeek,
          dayOfMonth: job.dayOfMonth,
          hour: job.hour,
          minute: job.minute,
          timezone: job.timezone,
          nextRunAt: job.nextRunAt,
          // ADR-099: the recurrence of this Job is not read, so there is no next date to show.
          afterStrategicReview: job.type === CONTENT_PLANNING_JOB_TYPE && (await followsStrategicReview(ctx, job)),
          createdAt: job.createdAt,
          lastRunAt: job.lastRunAt,
          lastOutcome: job.lastOutcome,
          lastSummary: job.lastSummary,
          lastError: job.lastError,
          latestRunId: latestRun?._id ?? job.latestRunId,
          workspaceKey: agent?.workspaceKey,
          running: run !== null && IN_FLIGHT_RUN_STATUSES.has(run.status),
        };
      }));
  },
});

async function loadOwnedJob(ctx: MutationCtx, jobId: Id<"jobs">): Promise<Doc<"jobs">> {
  const job = await ctx.db.get(jobId);
  if (!job) throw new Error("Forbidden");
  await requireOwnedRow(ctx, job);
  return job;
}

export const setFrequency = mutation({
  args: { jobId: v.id("jobs"), frequency: frequencyV, timezone: v.string() },
  handler: async (ctx, args) => {
    const job = await loadOwnedJob(ctx, args.jobId);
    const frequency = args.frequency as Frequency;
    assertValidFrequency(frequency);
    const now = Date.now();
    await ctx.db.patch(job._id, {
      unit: frequency.unit,
      dayOfWeek: frequency.unit === "weekly" ? frequency.dayOfWeek : undefined,
      dayOfMonth: frequency.unit === "monthly" ? frequency.dayOfMonth : undefined,
      hour: frequency.hour,
      minute: frequency.minute,
      timezone: args.timezone,
      nextRunAt: computeNextRunAt(frequency, args.timezone, now),
      updatedAt: now,
    });
  },
});

export const pause = mutation({
  args: { jobId: v.id("jobs") },
  handler: async (ctx, args) => {
    const job = await loadOwnedJob(ctx, args.jobId);
    await ctx.db.patch(job._id, { state: "paused", updatedAt: Date.now() });
  },
});

export const resume = mutation({
  args: { jobId: v.id("jobs") },
  handler: async (ctx, args) => {
    const job = await loadOwnedJob(ctx, args.jobId);
    await assertResumable(ctx, job);
    const now = Date.now();
    const runtime = runtimeOf(job);
    const hasQueuedRun = job.runNowAt !== undefined;
    await ctx.db.patch(job._id, {
      state: "active",
      nextRunAt: computeNextRunAt(frequencyOf(job), job.timezone, now),
      ...(hasQueuedRun ? { runNowAt: job.runNowAt } : { runNowAt: undefined }),
      runtime: hasQueuedRun
        ? { ...runtime, runNowRestorePaused: false }
        : { ...runtime, runNowRequestedAt: undefined, runNowRestorePaused: undefined },
      updatedAt: now,
    });
  },
});

/** Mark a Job due immediately; the type-specific executor consumes this claim. */
export const runNow = mutation({
  args: { jobId: v.id("jobs") },
  handler: async (ctx, args) => {
    const job = await loadOwnedJob(ctx, args.jobId);
    await assertNewRunAllowed(ctx, job.instanceId, job.templateId);
    const runId = inFlightRunId(job);
    if (runId) {
      const run = await ctx.db.get(runId);
      if (run && IN_FLIGHT_RUN_STATUSES.has(run.status)) throw new Error("This job is already running.");
    }
    const now = Date.now();
    await ctx.db.patch(job._id, {
      nextRunAt: now,
      runNowAt: now,
      runtime: {
        ...runtimeOf(job),
        runNowRequestedAt: now,
        runNowRestorePaused: job.state === "paused",
      },
      updatedAt: now,
    });
    const runner = jobRunnerOf(job.type);
    if (!runner) throw new Error(`Job type ${job.type} has no executor yet`);
    await ctx.scheduler.runAfter(0, runner, {});
    return { status: "queued" as const };
  },
});

/**
 * Reserves a Stop of an owned Job's live Run (issue #482, as for Missions): reads the Run to kill and marks the Job
 * `cancelling` in one transaction. While it is set, no pending Run of the Job is dispatched, so a retry created during
 * the kill round-trip (a refused result fed back to the Agent) cannot slip past the Stop.
 */
export const reserveCancellation = internalMutation({
  args: { jobId: v.id("jobs"), ownerId: v.string() },
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.jobId);
    if (!job) return null;
    if (job.ownerId !== args.ownerId) throw new Error("Forbidden");
    const runId = inFlightRunId(job);
    const run = runId ? await ctx.db.get(runId) : null;
    if (!run || !("jobId" in run) || run.jobId !== job._id || !IN_FLIGHT_RUN_STATUSES.has(run.status)) return null;
    await ctx.db.patch(job._id, { cancelling: true, updatedAt: Date.now() });
    return { instanceId: job.instanceId, run: { _id: run._id, sessionKey: run.sessionKey } };
  },
});

/**
 * The runtime stopped the reserved Run: cancels it, cancels any Run of the Job created meanwhile (held `pending` by
 * the reservation), and lifts the reservation. A Run that completed first stays completed.
 */
export const finishCancellation = internalMutation({
  args: { jobId: v.id("jobs"), runId: v.id("runs") },
  handler: async (ctx, args) => {
    const killed = await ctx.db.get(args.runId);
    if (killed && IN_FLIGHT_RUN_STATUSES.has(killed.status)) await cancelRunDoc(ctx, killed);
    const job = await ctx.db.get(args.jobId);
    if (!job) return;
    const retryId = inFlightRunId(job);
    const retry = retryId && retryId !== args.runId ? await ctx.db.get(retryId) : null;
    if (retry?.status === "pending") await cancelRunDoc(ctx, retry);
    await ctx.db.patch(job._id, { cancelling: false, updatedAt: Date.now() });
  },
});

/** The Stop failed (the runtime did not confirm): the Job goes on, its pending Runs may be dispatched again. */
export const releaseCancellation = internalMutation({
  args: { jobId: v.id("jobs") },
  handler: async (ctx, args) => {
    if (await ctx.db.get(args.jobId)) await ctx.db.patch(args.jobId, { cancelling: false, updatedAt: Date.now() });
  },
});

/** Internal helper for the later type-specific executors to record a Run. */
export const recordRun = internalMutation({
  args: { jobId: v.id("jobs"), runId: v.id("runs"), now: v.number() },
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.jobId);
    if (!job) return;
    await ctx.db.patch(job._id, { latestRunId: args.runId, lastRunAt: args.now, updatedAt: args.now });
  },
});
