import { ageMs, OBSERVATION_TOLERANCE_MS } from "@opengroow/protocol/observation";
import { parseDecisionRef } from "@opengroow/protocol/strategic-cycle";
import type { Doc } from "./_generated/dataModel.js";
import type { MutationCtx, QueryCtx } from "./_generated/server.js";
import { clearMarker, dueCycles, MAX_EVALUATED_CYCLES, MAX_EXAMINED_CYCLES, postponeMarker } from "./strategic_cycle_evaluation.js";
import { evaluationDigest, MAX_COMPARISON_CYCLES, MAX_PROVISIONAL_CYCLES, sameSeries, type ReportCandidate } from "./strategic_cycle_report_rules.js";
import type { ReportCycle } from "./strategic_cycle_report_schema.js";
import { cycleObservationDetails } from "./strategic_cycle_observations.js";
import { approvedPlanOf, earlierPlanInfo } from "./strategic_decision_history.js";

// The Cycle Report a Strategic Review Run is pinned to (ADR-108, ADR-109, PRD strategic-cycles §8): read once when the
// Run starts, as of that instant, and carried on the Run. The cycles to evaluate are the marked ones whose due has come;
// nothing is stored but the Review's own findings and the technical metadata of the cycles.

/** How many of the Project's newest cycles are scanned to find the comparison and provisional cycles. */
export const SCANNED_CYCLES = 36;

async function readCycle(ctx: QueryCtx, cycle: Doc<"strategicCycles">, asOf: number): Promise<ReportCandidate | null> {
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

/**
 * When a still immature cycle can next be mature: once it ended and its last pending mature observation can no longer
 * be pending; always after `asOf`, so that its marker leaves the range of the Run.
 */
async function nextDueOf(ctx: QueryCtx, cycle: Doc<"strategicCycles">, asOf: number): Promise<number> {
  const { publications } = await cycleObservationDetails(ctx, cycle, asOf);
  const pending = publications.filter((p) => p.mature.state === "pending").map((p) => p.publishedAt + ageMs(cycle.configuration.observationDays) + OBSERVATION_TOLERANCE_MS + 1);
  return Math.max(asOf + 1, cycle.expectedEndAt ?? 0, ...pending);
}

const lastEvaluation = (cycle: Doc<"strategicCycles">) => cycle.evaluations?.at(-1);

/** The Cycle Report of a Project as of `asOf`, and why it may hold nothing to learn from. Moves or clears the markers it examines. */
export async function buildCycleReport(ctx: MutationCtx, instanceId: string, asOf: number): Promise<{ cycles: ReportCycle[]; dataState?: "no_cycle_data" | "no_mature_cycle" }> {
  const reads = new Map<string, Promise<ReportCandidate | null>>();
  const read = (cycle: Doc<"strategicCycles">) => {
    if (!reads.has(cycle._id)) reads.set(cycle._id, readCycle(ctx, cycle, asOf));
    return reads.get(cycle._id)!;
  };

  // 1. The cycles to evaluate: marked, due, first evaluations before re-evaluations, 5 at most. A false alarm or a
  // cycle still immature is dealt with and takes no place; at most 50 are examined.
  const evaluated: Array<{ cycle: Doc<"strategicCycles">; candidate: ReportCandidate }> = [];
  let examined = 0;
  for (const round of [0, 1] as const) {
    if (evaluated.length >= MAX_EVALUATED_CYCLES || examined >= MAX_EXAMINED_CYCLES) break;
    for (const cycle of await dueCycles(ctx, instanceId, round, asOf, MAX_EXAMINED_CYCLES - examined)) {
      if (evaluated.length >= MAX_EVALUATED_CYCLES) break;
      examined += 1;
      const found = cycle.status === "active" || cycle.status === "closed" ? await read(cycle) : null;
      if (!found) await clearMarker(ctx, cycle._id);
      else if (!found.mature) await postponeMarker(ctx, cycle._id, await nextDueOf(ctx, cycle, asOf));
      else if (lastEvaluation(cycle)?.digest === found.digest) await clearMarker(ctx, cycle._id);
      else evaluated.push({ cycle, candidate: found });
    }
  }
  const retained = new Set(evaluated.map((e) => e.cycle._id as string));

  // 2. Comparison and provisional cycles, among the Project's newest cycles.
  const scanned = (await ctx.db.query("strategicCycles").withIndex("by_instance_number", (q) => q.eq("instanceId", instanceId)).order("desc").take(SCANNED_CYCLES)).filter(
    (cycle) => cycle.status === "active" || cycle.status === "closed",
  );
  const newest = evaluated.reduce<ReportCandidate | undefined>((best, e) => (!best || e.candidate.number > best.number ? e.candidate : best), undefined);
  const comparison: ReportCycle[] = [];
  const provisional: ReportCycle[] = [];
  for (const cycle of scanned) {
    if (retained.has(cycle._id)) continue;
    const last = lastEvaluation(cycle);
    const compares = newest !== undefined && last !== undefined && cycle.number < newest.number && comparison.length < MAX_COMPARISON_CYCLES;
    const mayBeProvisional = provisional.length < MAX_PROVISIONAL_CYCLES;
    if (!compares && !mayBeProvisional) continue;
    const found = await read(cycle);
    if (!found) continue;
    const candidate = found;
    if (candidate.mature && compares && last.digest === candidate.digest && sameSeries(candidate, newest)) {
      const finding = (await ctx.db.get(last.reviewId))?.cycleFindings.find((f) => f.cycleId === cycle._id);
      if (finding) comparison.push({ ...candidate, basis: "comparison", evaluation: { markdown: finding.markdown, decisionAssessments: finding.decisionAssessments } });
    } else if (!candidate.mature && candidate.coverage !== null && mayBeProvisional) provisional.push({ ...candidate, basis: "provisional" });
  }
  const cycles: ReportCycle[] = [
    ...evaluated.sort((a, b) => a.candidate.number - b.candidate.number).map((e): ReportCycle => ({ ...e.candidate, basis: "evaluated" })),
    ...comparison,
    ...provisional,
  ];
  if (cycles.some((c) => c.basis !== "provisional")) return { cycles };

  // 3. Nothing to evaluate or compare to: say why, from what the Project's cycles hold.
  const all = (await Promise.all(scanned.map(read))).flatMap((found) => (found ? [found] : []));
  if (all.every((c) => c.coverage === null)) return { cycles, dataState: "no_cycle_data" };
  if (all.every((c) => !c.mature)) return { cycles, dataState: "no_mature_cycle" };
  return { cycles };
}
