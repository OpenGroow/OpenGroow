import { parseDecisionRef } from "@opengroow/protocol/strategic-cycle";
import type { Doc } from "./_generated/dataModel.js";
import type { QueryCtx } from "./_generated/server.js";
import { evaluationDigest, selectCycleReport, type ReportCandidate } from "./strategic_cycle_report_rules.js";
import type { ReportCycle } from "./strategic_cycle_report_schema.js";
import { approvedPlanOf, earlierPlanInfo } from "./strategic_decision_history.js";
import { latestEvaluations } from "./strategic_reviews.js";

// The Cycle Report a Strategic Review Run is pinned to (ADR-108, PRD strategic-cycles §8): read once when the Run
// starts, as of that instant, and carried on the Run. Derived from the cycles, their plans and their observations;
// nothing is stored but the Review's own findings.

/** How many of the Project's latest cycles that ran are read: each costs its observations, and older ones are history. */
const LOOKBACK_CYCLES = 12;
/** Older cycles no Review has evaluated yet, read too (oldest first) so that none stays unevaluated for good. */
const OLDER_UNEVALUATED_CYCLES = 4;
/** Rows of cycles looked at, whatever their status: a bound on the scan, not on what is evaluated. */
const SCANNED_CYCLES = 60;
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
  const scanned = await ctx.db.query("strategicCycles").withIndex("by_instance_number", (q) => q.eq("instanceId", instanceId)).order("desc").take(SCANNED_CYCLES);
  // A cancelled cycle is never part of a Review (read defensively, whatever else the schema allows), and one still
  // being prepared or waiting to start has nothing to evaluate: none of them takes a place of the lookback.
  const live = scanned.filter((cycle) => (cycle.status as string) !== "cancelled" && (cycle.status === "active" || cycle.status === "closed"));
  const evaluations = await latestEvaluations(ctx, instanceId);
  const older = live.slice(LOOKBACK_CYCLES).filter((cycle) => !evaluations.has(cycle._id)).sort((a, b) => a.number - b.number).slice(0, OLDER_UNEVALUATED_CYCLES);
  const candidates: ReportCandidate[] = [];
  for (const cycle of [...live.slice(0, LOOKBACK_CYCLES), ...older]) {
    const candidate = await candidateOf(ctx, cycle, asOf);
    if (candidate) candidates.push(candidate);
  }
  return selectCycleReport(candidates, evaluations);
}
