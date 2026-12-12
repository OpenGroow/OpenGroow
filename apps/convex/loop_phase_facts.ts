import {
  hasRecurrence,
  SINGLE_JOB_TYPE_LABELS,
  type LoopPhase,
  type SingleJobType,
} from "@opengroow/protocol/marketing-loop";
import type { LoopItem, LoopOperation, LoopPhaseView } from "@opengroow/protocol/loop-view";
import type { Doc } from "./_generated/dataModel.js";
import type { QueryCtx } from "./_generated/server.js";
import { isJobRunning } from "./jobs.js";
import { getTemplateRegistry } from "./template_registry.js";
import { newRunBlock } from "./template_runnable.js";

// What the modules of the Loop phases view share (ADR-097, PRD marketing-loop-v1 §7): how a phase is read from what it
// lacks and does, and how a Job reads as an operation.

/** Failures and unpublished approvals older than this are history, not what the loop is doing now. */
export const CURRENT_MS = 30 * 24 * 3_600_000;

type PhaseFacts = {
  phase: LoopPhase;
  required?: boolean;
  operations: LoopOperation[];
  missing?: LoopItem[];
  blockers?: LoopItem[];
  waiting?: LoopItem[];
  running?: boolean;
};

/** The declaration of a Mission's type, each Template resolved once. */
export function missionTypesOf(ctx: QueryCtx, instanceId: string) {
  const registry = getTemplateRegistry(ctx);
  const templates = new Map<string, ReturnType<typeof registry.resolve>>();
  return async (mission: Doc<"missions">) => {
    if (!templates.has(mission.templateId)) templates.set(mission.templateId, registry.resolve(instanceId, mission.templateId));
    const template = await templates.get(mission.templateId);
    return template?.manifest.missionTypes?.find((type) => type.type === mission.type);
  };
}

/** The creative Missions of one status updated since `since`, newest first, reading at most `limit`. */
export function creativeMissionReader(ctx: QueryCtx, instanceId: string, limit: number, creative = creativeMissionsOf(ctx, instanceId)) {
  return async (status: Doc<"missions">["status"], since = 0) => {
    const rows = await ctx.db
      .query("missions")
      .withIndex("by_instance_status_updated", (q) => q.eq("instanceId", instanceId).eq("status", status).gte("updatedAt", since))
      .order("desc")
      .take(limit + 1);
    const read = rows.slice(0, limit);
    const kept = await Promise.all(read.map(creative));
    return { missions: read.filter((_, index) => kept[index]), capped: rows.length > limit };
  };
}

/** Whether a Mission is of a creative Mission type. */
export function creativeMissionsOf(ctx: QueryCtx, instanceId: string, typeOf = missionTypesOf(ctx, instanceId)) {
  return async (mission: Doc<"missions">) => (await typeOf(mission))?.kind === "creative";
}

/** Readiness and activity are read apart; a failure needs the user first, then what runs, then what waits. */
export function phaseView({ phase, required = true, operations, missing = [], blockers = [], waiting = [], running = false }: PhaseFacts): LoopPhaseView {
  const readiness = missing.length === 0 ? "ready" : required ? "incomplete" : "not_configured";
  const activity = blockers.length > 0 ? "blocked" : running ? "running" : waiting.length > 0 ? "waiting" : null;
  return { phase, required, readiness, activity, missing, blockers, waiting, operations };
}

export type JobFacts = {
  operation: LoopOperation & { kind: "job"; job: NonNullable<LoopOperation["job"]> };
  /** Why it will not run by itself. */
  problems: LoopItem[];
  /** Why its last execution failed, while it is meant to run. */
  failure: LoopItem | null;
};

export const jobLabelOf = (type: SingleJobType | "source_ingestion") =>
  type === "source_ingestion" ? "Source collection" : SINGLE_JOB_TYPE_LABELS[type];

export async function jobFacts(ctx: QueryCtx, job: Doc<"jobs">, name: string): Promise<JobFacts> {
  const { instanceId, templateId } = job;
  const [agent, template, outdated, running, latestRun] = await Promise.all([
    ctx.db.query("projectAgents").withIndex("by_instance_template", (q) => q.eq("instanceId", instanceId).eq("templateId", templateId)).unique(),
    getTemplateRegistry(ctx).resolve(instanceId, templateId),
    newRunBlock(ctx, instanceId, templateId),
    isJobRunning(ctx, job),
    ctx.db.query("runs").withIndex("by_job", (q) => q.eq("jobId", job._id)).order("desc").first(),
  ]);
  const agentName = template?.manifest.name ?? templateId;
  const problems: LoopItem[] = [];
  if (agent?.status !== "active") problems.push({ message: `${agentName} is not active.`, path: "agents" });
  else if (outdated) problems.push({ message: `${agentName} must be updated to run ${name}.`, path: "agents" });
  else if (job.state === "paused") problems.push({ message: `${name} is paused.`, path: "jobs" });

  const error = !running && job.lastOutcome === "failed" ? (job.lastError ?? "no reason was recorded.") : undefined;
  const latestRunId = latestRun?._id ?? job.latestRunId;
  const { unit, dayOfWeek, dayOfMonth, hour, minute, timezone } = job;
  return {
    operation: {
      id: job._id,
      name,
      kind: "job",
      performers: [agentName],
      // The Strategic Review and Content Planning have no recurrence: a cycle's preparation runs them (ADR-108).
      trigger: hasRecurrence(job.type) ? { recurrence: { unit, dayOfWeek, dayOfMonth, hour, minute, timezone } } : { when: "When a Strategic Cycle is prepared" },
      lastAt: job.lastRunAt,
      nextAt: job.state === "active" && hasRecurrence(job.type) ? job.nextRunAt : undefined,
      job: {
        id: job._id,
        templateId,
        state: job.state,
        running,
        error,
        latestRunId: agent?.workspaceKey ? latestRunId : undefined,
      },
    },
    problems,
    failure: error !== undefined && job.state === "active" ? { message: `${name} failed.`, path: "jobs" } : null,
  };
}
