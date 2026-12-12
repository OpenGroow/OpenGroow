import type { Id } from "./_generated/dataModel.js";
import type { ReportCycle } from "./strategic_cycle_report_schema.js";

// The pure rules of the Cycle Report (ADR-108, PRD strategic-cycles §8): the digest of the data a cycle's evaluation
// rests on, and which cycles a Strategic Review evaluates, compares to or reads as provisional. No database access.

/** The most earlier, already evaluated cycles of the same Configuration series a Review compares to. */
export const MAX_COMPARISON_CYCLES = 3;
/** The most recent cycles shown as provisional (day-7 observations only). */
export const MAX_PROVISIONAL_CYCLES = 2;

/** A cycle read as of the Run's start, before its basis is known. */
export type ReportCandidate = Omit<ReportCycle, "basis" | "evaluation">;

/** What the latest Review that evaluated a cycle concluded, and the digest of the data it saw. */
export type EarlierEvaluation = { digest: string; markdown: string; decisionAssessments: NonNullable<ReportCycle["evaluation"]>["decisionAssessments"] };

/** A 53-bit hash (cyrb53) of a string, in hex: stable across runtimes, no crypto needed. */
function hash(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

/**
 * The digest of what an evaluation of a cycle rests on: its observation states by age and its execution counts per
 * decision. A reading, a Late publication or a `missed` turn changes it; the wording of a decision does not.
 */
export function evaluationDigest(cycle: Pick<ReportCycle, "mature" | "coverage" | "ages" | "decisions">): string {
  const canonical = {
    mature: cycle.mature,
    coverage: cycle.coverage,
    ages: cycle.ages.map((a) => [a.kind, a.ageDays, a.observed, a.pending, a.missed, a.unavailable, a.unsupported]),
    decisions: cycle.decisions.map((d) => [d.id, d.funnel.planned, d.funnel.created, d.funnel.published, d.funnel.measured, d.funnel.provisional]),
  };
  return hash(JSON.stringify(canonical));
}

/** Configuration series: raw volumes and performance compare only at equal cycle duration and Observation period. */
const sameSeries = (a: ReportCandidate, b: ReportCandidate) => a.cycleDurationDays === b.cycleDurationDays && a.observationDays === b.observationDays;

/**
 * The Cycle Report of a Review. `candidates` are the cycles of the Project with an approved plan. A cancelled cycle
 * is never read, and one still being prepared or waiting to start has nothing to evaluate. `evaluated`: mature cycles
 * whose digest differs from the one their latest evaluation saw (or that have none); a mature cycle with no successful
 * observation is evaluated on its execution. `comparison`: up to three earlier mature cycles already evaluated, of the
 * series of the newest evaluated one. `provisional`: the most recent cycles with published contents that are not
 * mature yet.
 */
export function selectCycleReport(candidates: readonly ReportCandidate[], evaluations: ReadonlyMap<Id<"strategicCycles">, EarlierEvaluation>): ReportCycle[] {
  const live = candidates.filter((c) => c.status === "active" || c.status === "closed");
  const mature = live.filter((c) => c.mature);
  const evaluated = mature.filter((c) => evaluations.get(c.cycleId)?.digest !== c.digest);
  const newest = evaluated.reduce<ReportCandidate | undefined>((best, c) => (!best || c.number > best.number ? c : best), undefined);
  const comparison = newest
    ? mature
        .filter((c) => c.number < newest.number && evaluations.get(c.cycleId)?.digest === c.digest && sameSeries(c, newest))
        .sort((a, b) => b.number - a.number)
        .slice(0, MAX_COMPARISON_CYCLES)
    : [];
  const provisional = live
    .filter((c) => !c.mature && c.coverage !== null)
    .sort((a, b) => b.number - a.number)
    .slice(0, MAX_PROVISIONAL_CYCLES);
  return [
    ...evaluated.sort((a, b) => a.number - b.number).map((c): ReportCycle => ({ ...c, basis: "evaluated" })),
    ...comparison.map((c): ReportCycle => {
      const { markdown, decisionAssessments } = evaluations.get(c.cycleId)!;
      return { ...c, basis: "comparison", evaluation: { markdown, decisionAssessments } };
    }),
    ...provisional.map((c): ReportCycle => ({ ...c, basis: "provisional" })),
  ];
}
