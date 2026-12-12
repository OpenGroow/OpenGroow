import { v } from "convex/values";
import { internalMutation, query, type MutationCtx, type QueryCtx } from "./_generated/server.js";
import type { Doc, Id } from "./_generated/dataModel.js";
import { ownerIdsFor } from "./instance_ownership.js";
import { getTemplateRegistry } from "./template_registry.js";
import { skipJobOnOutdatedTemplate } from "./jobs_outdated.js";
import { capabilityFor } from "@opengroow/publisher-sdk";
import { allChannels, projectPublishers } from "./project_publishers.js";
import { publisherMetaOf } from "./publisher_packages.js";
import { standaloneInFlight } from "./recipe_generation_shared.js";
import { startRun } from "./content_planning_runs.js";
import { producibilityProblem } from "./producible_content.js";
import { contentTypeOf } from "./planning_reads.js";
import { strategicConfigurationFor } from "./marketing_loop_jobs.js";
import { CONTENT_PLANNING_JOB_TYPE, runtimeOf, type ContentPlanningPins, type Runtime } from "./content_planning_shared.js";
import { draftOfCycle, nextIterationOf, openPreparation, reviewBlock } from "./strategic_cycle_records.js";
import { usableTargets, type PlanningOptions } from "@opengroow/protocol/strategic-configuration";

// The `content_planning` Job type (ADR-086, issue #174). A Job of the Strategy
// Agent, not a Mission: no Mission. This module owns the options the Project
// offers a Production target and the pass that decides whether a Run can start
// at all. The Job has no recurrence: every Run plans the Project's next
// Strategic Cycle (ADR-108), queued by its preparation after the Strategic
// Review, or by a Run Now, which opens the preparation when there is none. The
// pass pins the cycle and its targets. Skips happen before dispatch and create
// no Run.

export const NO_TARGETS_SUMMARY = "no production targets configured";
export const DRAFT_EXISTS_SUMMARY = "a draft Content Plan is waiting for review";
export const CYCLE_SCHEDULED_SUMMARY = "the next Strategic Cycle is already approved";

const IN_FLIGHT = new Set(["pending", "dispatching", "running", "awaiting_job"]);

/** Every publishing Mission type of the Project's active Agents, with why it cannot be produced when it cannot. */
export async function publishingMissionTypesOf(ctx: QueryCtx, instanceId: string) {
  const agents = await ctx.db
    .query("projectAgents")
    .withIndex("by_instance_status", (q) => q.eq("instanceId", instanceId).eq("status", "active"))
    .take(100);
  const registry = getTemplateRegistry(ctx);
  const templates = await Promise.all(agents.map((agent) => registry.resolve(instanceId, agent.templateId)));
  return agents.flatMap((agent, index) => {
    const manifest = templates[index]?.manifest;
    return (manifest?.missionTypes ?? []).flatMap((missionType) => {
      const format = missionType.publish?.kind;
      if (!format) return [];
      const problem = producibilityProblem(agent, manifest, missionType.type);
      const { sourceRequired } = contentTypeOf(missionType, manifest!.contextProviders);
      return [{ templateId: agent.templateId, agentName: manifest!.name, missionType: missionType.type, format, platforms: missionType.publish?.platforms, sourceRequired, problem }];
    });
  });
}

/**
 * What the Project offers a production target: the formats (`publish.kind`) of the producible Mission types of its
 * active Agents (no catalogue of our own) and the keys of its Publish targets. A format none of whose Mission types
 * can be produced is listed as unavailable, with the reasons (issue #356).
 */
export async function planningOptionsOf(ctx: QueryCtx, instanceId: string): Promise<PlanningOptions> {
  const formats = new Set<string>();
  const refused = new Map<string, string[]>();
  const [missionTypes, publishers] = await Promise.all([publishingMissionTypesOf(ctx, instanceId), projectPublishers(ctx, instanceId)]);
  // Each Publisher's capabilities are read once, then checked for every format and producer.
  const metas = await Promise.all(publishers.map((publisher) => publisherMetaOf(ctx, publisher.adapter)));
  const channels = publishers.flatMap((publisher, index) => publisher.targets.map((channel) => ({ channel, capabilities: metas[index]?.capabilities })));
  for (const { format, problem } of missionTypes) {
    if (problem === null) formats.add(format);
    else refused.set(format, [...(refused.get(format) ?? []), problem.message]);
  }
  const publishTargetsByFormat: Record<string, string[]> = {};
  for (const format of formats) {
    const producers = missionTypes.filter((entry) => entry.format === format && entry.problem === null);
    // A target is available when at least one producible Mission of this format can use it. Unmapped channels stay
    // selectable so Projects can configure them before the Publisher supplies its platform mapping, matching the
    // Mission publish picker.
    publishTargetsByFormat[format] = channels
      .filter(({ channel, capabilities }) => !channel.channelId
        || producers.some((producer) => capabilityFor(capabilities, channel.channelService, format, producer.platforms).level !== "unsupported"))
      .map(({ channel }) => channel.target);
  }
  const publishTargets = allChannels(publishers).map((channel) => channel.target);
  const unavailable = [...refused]
    .filter(([format]) => !formats.has(format))
    .map(([format, reasons]) => ({ format, reasons }))
    .sort((a, b) => a.format.localeCompare(b.format));
  return { formats: [...formats].sort(), publishTargets, publishTargetsByFormat, unavailable };
}

/** The options of the strategic configuration form. */
export const options = query({
  args: { instanceId: v.string() },
  handler: async (ctx, args) => {
    if ((await ownerIdsFor(ctx, args.instanceId)) === null) return { formats: [], publishTargets: [], publishTargetsByFormat: {}, unavailable: [] };
    return await planningOptionsOf(ctx, args.instanceId);
  },
});

/** The runtime once the manual claim is consumed. */
function consumedRuntime(job: Doc<"jobs">): Runtime {
  const { runNowRequestedAt: _a, runNowRestorePaused: _b, ...rest } = runtimeOf(job);
  return rest;
}

async function agentIsActive(ctx: MutationCtx, job: Doc<"jobs">): Promise<boolean> {
  const agent = await ctx.db
    .query("projectAgents")
    .withIndex("by_instance_template", (q) => q.eq("instanceId", job.instanceId).eq("templateId", job.templateId))
    .unique();
  return agent?.status === "active" && agent.workspaceKey !== undefined;
}

/** The summary of a pass that found nothing to plan, with what was ignored since the configuration was saved. */
function skipSummary(base: string, ignored: readonly string[]): string {
  return ignored.length > 0 ? `${base} (ignored: ${ignored.join("; ")})` : base;
}

export async function hasRunInFlight(ctx: Pick<QueryCtx, "db">, job: Doc<"jobs">): Promise<boolean> {
  const runId = runtimeOf(job).inFlightRunId;
  const run = typeof runId === "string" ? await ctx.db.get(runId as Id<"runs">) : null;
  return run !== null && IN_FLIGHT.has(run.status);
}

/** What a Run of a cycle is pinned with: the cycle, and per usable Content Type its target for the cycle. */
function pinsFor(
  cycleId: Id<"strategicCycles">,
  usable: readonly { contentType: string; quantity: number; publishTargets: string[] }[],
  ignored: readonly string[],
): ContentPlanningPins {
  return {
    strategicCycleId: cycleId,
    targets: usable.map((entry) => ({ contentType: entry.contentType, target: entry.quantity, publishTargets: entry.publishTargets })),
    ignored: [...ignored],
  };
}

/** One pass of a Job: starts a Run, or records why there is nothing to run. */
async function runPass(ctx: MutationCtx, job: Doc<"jobs">, now: number): Promise<void> {
  const manual = job.runNowAt !== undefined;
  const restorePaused = manual && runtimeOf(job).runNowRestorePaused === true;
  const settled = {
    ...(manual ? { runNowAt: undefined, ...(restorePaused ? { state: "paused" as const } : {}) } : {}),
    runtime: consumedRuntime(job),
    updatedAt: now,
  };
  if (!(await agentIsActive(ctx, job))) {
    await ctx.db.patch(job._id, { ...settled, lastRunAt: now, lastOutcome: "failed", lastError: "The Agent is not active." });
    return;
  }
  const next = await nextIterationOf(ctx, job.instanceId);
  if (next?.status === "scheduled") {
    await ctx.db.patch(job._id, { ...settled, lastOutcome: "skipped", lastSummary: CYCLE_SCHEDULED_SUMMARY, lastError: undefined });
    return;
  }
  // The preparation plans after its Strategic Review, never around a failed one (issue #417).
  const reviewPending = next ? reviewBlock(next) : null;
  if (reviewPending) {
    await ctx.db.patch(job._id, { ...settled, lastOutcome: "skipped", lastSummary: reviewPending, lastError: undefined });
    return;
  }
  // The preparing cycle plans with its Configuration snapshot; a new preparation takes the configuration as it is.
  const productionTargets = next?.configuration.productionTargets ?? (await strategicConfigurationFor(ctx, job.instanceId)).productionTargets;
  const { usable, ignored } = usableTargets(productionTargets, await planningOptionsOf(ctx, job.instanceId));
  if (usable.length === 0) {
    await ctx.db.patch(job._id, { ...settled, lastOutcome: "skipped", lastSummary: skipSummary(NO_TARGETS_SUMMARY, ignored), lastError: undefined });
    return;
  }
  if (await hasRunInFlight(ctx, job)) {
    await ctx.db.patch(job._id, { ...settled, lastOutcome: "skipped", lastSummary: "a Content Planning Run is already in progress", lastError: undefined });
    return;
  }
  if (next && (await draftOfCycle(ctx, next._id))) {
    await ctx.db.patch(job._id, { ...settled, lastOutcome: "skipped", lastSummary: skipSummary(DRAFT_EXISTS_SUMMARY, ignored), lastError: undefined });
    return;
  }
  const cycle = next ?? (await openPreparation(ctx, job.instanceId, job.ownerId, now));
  await startRun(ctx, job, pinsFor(cycle._id, usable, ignored), settled, now);
}

/**
 * Starts the queued passes: a Run Now, or the Content Planning of a cycle's preparation. The Job has no recurrence
 * (ADR-108, issue #417).
 */
export const tick = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const due = await ctx.db.query("jobs").withIndex("by_type_runNowAt", (q) => q.eq("type", CONTENT_PLANNING_JOB_TYPE).gte("runNowAt", 0).lte("runNowAt", now)).take(100);
    for (const job of due) {
      if (await skipJobOnOutdatedTemplate(ctx, job, now)) continue;
      // A Standalone Run holds the Agent (ADR-087): postpone without writing, the Run Now stays queued.
      if (await standaloneInFlight(ctx, job.instanceId, job.templateId)) continue;
      await runPass(ctx, job, now);
    }
  },
});
