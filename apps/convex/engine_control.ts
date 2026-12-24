import { v } from "convex/values";
import type { LoopItem } from "@opengroow/protocol/loop-view";
import { NO_PRODUCTION_TARGET } from "@opengroow/protocol/marketing-loop";
import { usableTargets } from "@opengroow/protocol/strategic-configuration";
import type { Doc, Id } from "./_generated/dataModel";
import { query, type QueryCtx } from "./_generated/server.js";
import { hasRunInFlight, planningOptionsOf } from "./content_planning_jobs";
import { CONTENT_PLANNING_JOB_TYPE } from "./content_planning_shared";
import { ownerIdsFor } from "./instance_ownership";
import { readFeedback } from "./loop_feedback";
import { loopChannelsOf, measurePhase } from "./loop_phase_delivery";
import { jobFacts, jobLabelOf } from "./loop_phase_facts";
import { chosenJobOf, strategicConfigurationFor } from "./marketing_loop_jobs";
import { projectPublishers } from "./project_publishers";
import { activeCycleOf, checkingPlanOfCycle, draftOfCycle, nextIterationOf } from "./strategic_cycle_records";
import { draftStaleReasonOf } from "./strategic_decision_history";

// What The Engine reads to operate the loop (ADR-108, PRD strategic-cycles §9, issue #430): the cycle start
// requirements, blocking or only recommended, and the one next action. Derived on read, nothing is stored.

export type NextAction =
  | { kind: "complete_setup"; label: "Complete setup" }
  | { kind: "first_plan"; label: "Generate your first content plan" }
  | { kind: "retry_review"; label: "Retry review"; cycleId: Id<"strategicCycles"> }
  // `droppedContents`: why the last planning left nothing, every content of its plan being infeasible (ADR-111).
  | { kind: "retry_planning"; label: "Retry planning"; droppedContents?: Doc<"runs">["droppedContents"] }
  | { kind: "review_plan"; label: "Review content plan"; planId: Id<"contentPlans"> }
  | { kind: "regenerate_draft"; label: "Regenerate draft"; planId: Id<"contentPlans"> }
  | { kind: "prepare_next"; label: "Prepare next cycle" };

/** What a cycle needs to start (blocking), and what makes it better without being needed (recommended). */
export type StartRequirements = { blocking: LoopItem[]; recommended: LoopItem[] };

const noAgent = (what: string): LoopItem => ({ message: `No Agent provides ${what}.`, path: "agents" });

/**
 * The cycle start requirements read from Configuration readiness: a chosen, active Content Planning Job, and at least
 * one Production target that can be produced and published. A chosen Strategic Review and analytics coverage are
 * recommended only; the configuration has defaults and never blocks.
 */
export async function startRequirementsOf(ctx: QueryCtx, instanceId: string): Promise<StartRequirements> {
  const [planning, review, { productionTargets }, options, publishers] = await Promise.all([
    chosenJobOf(ctx, instanceId, CONTENT_PLANNING_JOB_TYPE),
    chosenJobOf(ctx, instanceId, "strategic_review"),
    strategicConfigurationFor(ctx, instanceId),
    planningOptionsOf(ctx, instanceId),
    projectPublishers(ctx, instanceId),
  ]);
  const blocking: LoopItem[] = planning ? (await jobFacts(ctx, planning, jobLabelOf("content_planning"))).problems : [noAgent(jobLabelOf("content_planning"))];
  if (usableTargets(productionTargets, options).usable.length === 0) {
    blocking.push({ message: productionTargets.length > 0 ? "No production target can be planned." : NO_PRODUCTION_TARGET, path: "engine" });
  }
  const recommended: LoopItem[] = review ? (await jobFacts(ctx, review, jobLabelOf("strategic_review"))).problems : [noAgent(jobLabelOf("strategic_review"))];
  const channels = loopChannelsOf(productionTargets, publishers);
  const feedback = await readFeedback(ctx, { instanceId, publishers, channels, now: Date.now() });
  recommended.push(...measurePhase(publishers, channels, feedback).missing);
  return { blocking, recommended };
}

/** Whether Content Planning has a Run queued or in flight. */
async function planningBusy(ctx: QueryCtx, job: Doc<"jobs"> | null): Promise<boolean> {
  return job !== null && (job.runNowAt !== undefined || (await hasRunInFlight(ctx, job)));
}

/** Whether the Project has ever prepared a Strategic Cycle. */
const hasCycles = async (ctx: QueryCtx, instanceId: string) =>
  (await ctx.db.query("strategicCycles").withIndex("by_instance_number", (q) => q.eq("instanceId", instanceId)).first()) !== null;

/**
 * The one next action (PRD §9), or null when everything runs normally: nothing to do is never a warning.
 * Missing requirements come first, then the open preparation's own step; with no next iteration, an active cycle needs
 * nothing, and otherwise the next cycle is to prepare.
 */
export async function nextActionOf(ctx: QueryCtx, instanceId: string, requirements: StartRequirements): Promise<NextAction | null> {
  const [active, next] = await Promise.all([activeCycleOf(ctx, instanceId), nextIterationOf(ctx, instanceId)]);
  const preparing = next?.status === "preparing" ? next : null;
  if (requirements.blocking.length > 0 && (preparing || (!active && !next))) return { kind: "complete_setup", label: "Complete setup" };
  if (preparing) {
    if (preparing.review?.status === "running") return null;
    if (preparing.review?.status === "failed" && preparing.plannedWithoutReviewAt === undefined) return { kind: "retry_review", label: "Retry review", cycleId: preparing._id };
    const draft = await draftOfCycle(ctx, preparing._id);
    if (draft) {
      return (await draftStaleReasonOf(ctx, preparing, draft))
        ? { kind: "regenerate_draft", label: "Regenerate draft", planId: draft._id }
        : { kind: "review_plan", label: "Review content plan", planId: draft._id };
    }
    if (await checkingPlanOfCycle(ctx, preparing._id)) return null;
    const job = await chosenJobOf(ctx, instanceId, CONTENT_PLANNING_JOB_TYPE);
    if (await planningBusy(ctx, job)) return null;
    if (job?.lastOutcome === "failed") {
      const run = job.latestRunId ? await ctx.db.get(job.latestRunId) : null;
      const dropped = run?.status === "failed" ? run.droppedContents : undefined;
      return { kind: "retry_planning", label: "Retry planning", ...(dropped ? { droppedContents: dropped } : {}) };
    }
    // A rejected draft leaves the preparation open and generates nothing: planning is started again by hand.
    return { kind: "prepare_next", label: "Prepare next cycle" };
  }
  if (next || active) return null;
  return (await hasCycles(ctx, instanceId)) ? { kind: "prepare_next", label: "Prepare next cycle" } : { kind: "first_plan", label: "Generate your first content plan" };
}

/**
 * What a preparation is doing right now, for the page to say so while it works: the Strategic Review of the cycle,
 * its Content Planning Run once queued or in flight, then the Feasibility Checks of its contents (ADR-111). Null
 * with nothing running (a draft waits, a step failed).
 */
export async function preparationOf(ctx: QueryCtx, instanceId: string): Promise<{ cycleId: Id<"strategicCycles">; number: number; step: "review" | "planning" | "checking" } | null> {
  const next = await nextIterationOf(ctx, instanceId);
  if (next?.status !== "preparing" || (await draftOfCycle(ctx, next._id))) return null;
  if (next.review?.status === "running") return { cycleId: next._id, number: next.number, step: "review" };
  if (await checkingPlanOfCycle(ctx, next._id)) return { cycleId: next._id, number: next.number, step: "checking" };
  const job = await chosenJobOf(ctx, instanceId, CONTENT_PLANNING_JOB_TYPE);
  return (await planningBusy(ctx, job)) ? { cycleId: next._id, number: next.number, step: "planning" } : null;
}

/** The Engine's control reads of a Project: null for one the caller does not own. */
export const get = query({
  args: { instanceId: v.string() },
  handler: async (ctx, { instanceId }) => {
    if ((await ownerIdsFor(ctx, instanceId)) === null) return null;
    const requirements = await startRequirementsOf(ctx, instanceId);
    return { requirements, nextAction: await nextActionOf(ctx, instanceId, requirements), preparation: await preparationOf(ctx, instanceId), firstCycle: !(await hasCycles(ctx, instanceId)) };
  },
});
