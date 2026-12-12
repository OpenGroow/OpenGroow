import { v } from "convex/values";
import { localDateOf, nextLocalMidnight } from "@opengroow/protocol/strategic-cycle";
import { internalQuery, type QueryCtx } from "./_generated/server.js";
import type { Doc, Id } from "./_generated/dataModel.js";
import { CONTEXT_PROVIDER_RENDERERS, type StrategicCyclePlanInfo, type StrategicCycleStart, type StrategicCycleUserNote } from "./mission_dispatcher/context_providers.js";
import { CONTENT_PLANNING_JOB_TYPE, runtimeOf, type ContentPlanningPins } from "./content_planning_shared.js";
import { activeCycleOf } from "./strategic_cycle_records.js";
import { earlierPlanInfo, earlierPlansOf, evaluatedPlansOf } from "./strategic_decision_history.js";

// What dispatching a Content Planning Run needs (ADR-086, ADR-108): the text the Agent reads and the inputs loaded
// from the Run, which pins the Strategic Cycle it prepares and the targets.

/** The text a Content Planning Run reads: the cycle and its targets (context provider) and what to do with them. */
export function buildContentPlanningRunFile(cycle: NonNullable<StrategicCyclePlanInfo>, feedback?: readonly string[]): string {
  const section = CONTEXT_PROVIDER_RENDERERS["strategic-cycle-plan"](cycle);
  const lines = [
    "# Content Planning",
    "",
    `This session is a Content Planning Job, not a Mission: propose the Content Plan of Cycle #${cycle.cycleNumber} and return the result described in your Job instructions (jobs/content-planning.md). Nothing here creates a Mission.`,
    "",
    section ?? "",
  ];
  if (feedback && feedback.length > 0) {
    lines.push("", "## Previous attempt feedback", "", "Your previous result was refused. Fix each of these reasons and return the whole Content Plan again, for the same cycle and targets:", "", ...feedback.map((reason) => `- ${reason}`));
  }
  return lines.join("\n");
}

/** When the cycle starts once approved: at the end of the active cycle, or at the next local midnight. */
async function startOf(ctx: QueryCtx, cycle: Doc<"strategicCycles">): Promise<StrategicCycleStart> {
  const { timezone } = cycle.configuration;
  const active = await activeCycleOf(ctx, cycle.instanceId);
  if (active?.expectedEndAt !== undefined) return { after: "cycle", cycleNumber: active.number, date: localDateOf(active.expectedEndAt, timezone) };
  return { after: "approval", earliest: localDateOf(nextLocalMidnight(Date.now(), timezone), timezone) };
}

/** The most User notes a planning Run reads: the latest ones of its preparation (issue #418). */
const MAX_USER_NOTES = 10;

/** The User notes of the earlier drafts of a preparation, oldest first; never those of another cycle. */
async function userNotesOf(ctx: QueryCtx, cycleId: Id<"strategicCycles">): Promise<StrategicCycleUserNote[]> {
  const closed = async (status: "rejected" | "superseded") =>
    await ctx.db.query("contentPlans").withIndex("by_cycle_status", (q) => q.eq("strategicCycleId", cycleId).eq("status", status)).order("desc").take(MAX_USER_NOTES);
  const plans = [...(await closed("rejected")), ...(await closed("superseded"))].filter((plan) => plan.userNote !== undefined);
  const closedAt = (plan: Doc<"contentPlans">) => plan.rejectedAt ?? plan.supersededAt ?? plan.createdAt;
  return plans
    .sort((a, b) => closedAt(a) - closedAt(b))
    .slice(-MAX_USER_NOTES)
    .map((plan) => ({ draft: plan.status === "rejected" ? "rejected" : "regenerated", note: plan.userNote! }));
}

/** The `strategic-cycle-plan` context of a Run: its pins, its cycle's Configuration snapshot, the User notes and the earlier decisions. */
async function cyclePlanOf(ctx: QueryCtx, pins: ContentPlanningPins, asOf: number): Promise<NonNullable<StrategicCyclePlanInfo> | null> {
  const cycle = await ctx.db.get(pins.strategicCycleId);
  if (!cycle) return null;
  const { cycleDurationDays, observationDays, timezone } = cycle.configuration;
  const { reference, cancelled, recent } = await earlierPlansOf(ctx, cycle);
  return {
    cycleNumber: cycle.number, cycleDurationDays, observationDays, timezone, targets: pins.targets, ignored: pins.ignored, start: await startOf(ctx, cycle),
    userNotes: await userNotesOf(ctx, cycle._id),
    // Performance is read as of the Run's start, like the tools; a cancelled plan is never a performance reference.
    reference: reference && (await earlierPlanInfo(ctx, reference, { asOf })),
    cancelled: cancelled && (await earlierPlanInfo(ctx, cancelled)),
    recent: await Promise.all(recent.map((plan) => earlierPlanInfo(ctx, plan, { asOf }))),
    evaluated: await evaluatedPlansOf(ctx, cycle, asOf),
  };
}

export const isContentPlanningRun = internalQuery({
  args: { runId: v.id("runs") },
  handler: async (ctx, args) => (await ctx.db.get(args.runId))?.contentPlanning !== undefined,
});

/** What dispatching a Run needs; the pins come from the Run itself, never recomputed from the Job. */
export const loadDispatchInputs = internalQuery({
  args: { runId: v.id("runs") },
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    const jobId = (run as (typeof run & { jobId?: Id<"jobs"> }) | null)?.jobId;
    if (!run || !jobId || !run.contentPlanning) return null;
    const job = await ctx.db.get(jobId);
    if (!job || job.type !== CONTENT_PLANNING_JOB_TYPE) return null;
    const agent = await ctx.db
      .query("projectAgents")
      .withIndex("by_instance_template", (q) => q.eq("instanceId", run.instanceId).eq("templateId", job.templateId))
      .unique();
    const cycle = await cyclePlanOf(ctx, run.contentPlanning, run.createdAt);
    if (!agent?.workspaceKey || !cycle) return null;
    const runtime = runtimeOf(job);
    return {
      run: { _id: run._id, agentName: run.agentName, sessionKey: run.sessionKey },
      workspaceKey: agent.workspaceKey,
      instanceId: run.instanceId,
      templateId: job.templateId,
      jobId: job._id,
      pins: run.contentPlanning,
      cycle,
      // The reasons of the refused result, for a retry only.
      feedback: run.resumedFromRunId && Array.isArray(runtime.inFlightErrors) && runtime.inFlightRunId === run._id
        ? (runtime.inFlightErrors as string[])
        : undefined,
    };
  },
});
