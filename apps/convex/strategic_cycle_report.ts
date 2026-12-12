import { parseDecisionRef } from "@opengroow/protocol/strategic-cycle";
import type { Doc, Id } from "./_generated/dataModel.js";
import type { QueryCtx } from "./_generated/server.js";
import { evaluationDigest, selectCycleReport, type EarlierEvaluation, type ReportCandidate } from "./strategic_cycle_report_rules.js";
import type { ReportCycle } from "./strategic_cycle_report_schema.js";
import { approvedPlanOf, earlierPlanInfo } from "./strategic_decision_history.js";

// The Cycle Report a Strategic Review Run is pinned to (ADR-108, PRD strategic-cycles §8): read once when the Run
// starts, as of that instant, and carried on the Run. Derived from the cycles, their plans and their observations;
// nothing is stored but the Review's own findings.

/** How many of the Project's latest cycles are read: each costs its observations, and older ones are history. */
const LOOKBACK_CYCLES = 12;
/** How many of the latest Reviews are read for the evaluations they hold. */
const LOOKBACK_REVIEWS = 40;

/** The latest evaluation of each cycle: the findings of the newest Review that evaluated it. Earlier ones stay in their Reviews. */
export async function latestEvaluations(ctx: Pick<QueryCtx, "db">, instanceId: string): Promise<Map<Id<"strategicCycles">, EarlierEvaluation & { reviewId: Id<"strategicReviews">; createdAt: number }>> {
  const reviews = await ctx.db.query("strategicReviews").withIndex("by_instance_created", (q) => q.eq("instanceId", instanceId)).order("desc").take(LOOKBACK_REVIEWS);
  const found = new Map<Id<"strategicCycles">, EarlierEvaluation & { reviewId: Id<"strategicReviews">; createdAt: number }>();
  for (const review of reviews) {
    for (const finding of review.cycleFindings) {
      if (!found.has(finding.cycleId)) found.set(finding.cycleId, { digest: finding.digest, markdown: finding.markdown, decisionAssessments: finding.decisionAssessments, reviewId: review._id, createdAt: review.createdAt });
    }
  }
  return found;
}

async function candidateOf(ctx: QueryCtx, cycle: Doc<"strategicCycles">, asOf: number): Promise<ReportCandidate | null> {
  const plan = await approvedPlanOf(ctx, cycle);
  if (!plan) return null;
  const info = await earlierPlanInfo(ctx, { cycle, plan }, { asOf });
  const observations = info.observations!;
  const base = {
    cycleId: cycle._id,
    number: cycle.number,
    status: cycle.status as string,
    cycleDurationDays: cycle.configuration.cycleDurationDays,
    observationDays: cycle.configuration.observationDays,
    mature: observations.mature,
    coverage: observations.coverage,
    ages: observations.ages,
    decisions: info.decisions.map((d) => ({
      id: parseDecisionRef(d.ref)!.id,
      ref: d.ref,
      kind: d.kind as string,
      statement: d.statement,
      rationale: d.rationale,
      funnel: { planned: d.funnel.planned, created: d.funnel.created, published: d.funnel.published, measured: d.funnel.measured ?? 0, provisional: d.funnel.provisional ?? 0 },
    })),
  };
  return { ...base, digest: evaluationDigest(base) };
}

/** The Cycle Report of a Project as of `asOf`: what a Review that starts then evaluates, compares to and reads as provisional. */
export async function buildCycleReport(ctx: QueryCtx, instanceId: string, asOf: number): Promise<ReportCycle[]> {
  const cycles = await ctx.db.query("strategicCycles").withIndex("by_instance_number", (q) => q.eq("instanceId", instanceId)).order("desc").take(LOOKBACK_CYCLES);
  const candidates: ReportCandidate[] = [];
  for (const cycle of cycles) {
    // Read the status defensively: a cancelled cycle is never part of a Review, whatever else the schema allows.
    if ((cycle.status as string) === "cancelled") continue;
    if (cycle.status !== "active" && cycle.status !== "closed") continue;
    const candidate = await candidateOf(ctx, cycle, asOf);
    if (candidate) candidates.push(candidate);
  }
  return selectCycleReport(candidates, await latestEvaluations(ctx, instanceId));
}
