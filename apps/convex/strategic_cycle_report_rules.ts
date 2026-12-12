import type { ReportCycle } from "./strategic_cycle_report_schema.js";

// The pure rules of the Cycle Report (ADR-108, ADR-109, PRD strategic-cycles §8): the digest of the data a cycle's
// evaluation rests on, and the bounds of the comparison and provisional cycles. No database access.

/** The most earlier, already evaluated cycles of the same Configuration series a Review compares to. */
export const MAX_COMPARISON_CYCLES = 3;
/** The most recent cycles shown as provisional (day-7 observations only). */
export const MAX_PROVISIONAL_CYCLES = 2;

/** A cycle read as of the Run's start, before its basis is known. */
export type ReportCandidate = Omit<ReportCycle, "basis" | "evaluation">;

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
export const sameSeries = (a: Pick<ReportCandidate, "cycleDurationDays" | "observationDays">, b: Pick<ReportCandidate, "cycleDurationDays" | "observationDays">) =>
  a.cycleDurationDays === b.cycleDurationDays && a.observationDays === b.observationDays;
