import { PROVISIONAL_AGE_DAYS } from "@opengroow/protocol/observation";

// Comparability of Strategic Cycles (ADR-108, PRD strategic-cycles §9). Pure, so Convex and the dashboard agree.
// A Configuration series is (cycle duration, Observation period): raw volumes compare only at equal duration,
// performance only at equal observation age; day 7 is the common age across series, mature for a 7-day Observation
// period and provisional otherwise.

export type Series = { cycleDurationDays: number; observationDays: number };

export const DIFFERENT_CONDITIONS_WARNING = "These cycles use different evaluation conditions. Some metrics may not be directly comparable.";

export const seriesKey = (series: Series): string => `${series.cycleDurationDays}:${series.observationDays}`;

export type Maturity = "mature" | "provisional";

export type ComparedCycle = {
  id: string;
  series: Series;
  /** Every expected observation reached a terminal state (cycle maturity, PRD §7). */
  mature: boolean;
  coverage: { measured: number; published: number } | null;
  /** Published Publications, the volume the cycle delivered. */
  published: number;
};

export type ComparisonWarningCode =
  | "different_conditions"
  | "different_durations"
  | "different_observation"
  | "different_coverage"
  | "different_maturity"
  | "different_volumes";

export type ComparisonWarning = { code: ComparisonWarningCode; message: string };

export type Comparison = {
  /** Planned, produced and published volumes may be set side by side: equal cycle duration. */
  rawVolumes: boolean;
  /** Totals of a metric may be set side by side: one Configuration series. Averages per measured Publication always may. */
  rawPerformance: boolean;
  /** The age the cycles' performance is compared at, and what each cycle's figures at that age are. */
  age: { ageDays: number; labels: Record<string, Maturity> };
  warnings: ComparisonWarning[];
};

const distinct = <T>(values: readonly T[]) => new Set(values).size;

/** The age at which `cycles` compare: their shared Observation period, else day 7. */
export function comparisonAge(cycles: readonly Pick<ComparedCycle, "id" | "series">[]): Comparison["age"] {
  const shared = distinct(cycles.map((c) => c.series.observationDays)) === 1;
  const ageDays = shared && cycles.length > 0 ? cycles[0].series.observationDays : PROVISIONAL_AGE_DAYS;
  const labels: Record<string, Maturity> = {};
  for (const cycle of cycles) labels[cycle.id] = shared || cycle.series.observationDays === PROVISIONAL_AGE_DAYS ? "mature" : "provisional";
  return { ageDays, labels };
}

const ratio = (coverage: ComparedCycle["coverage"]) => (coverage === null ? null : coverage.measured / coverage.published);

/** What can be compared across `cycles` and what to warn about. */
export function compareCycles(cycles: readonly ComparedCycle[]): Comparison {
  const sameDuration = distinct(cycles.map((c) => c.series.cycleDurationDays)) === 1;
  const sameObservation = distinct(cycles.map((c) => c.series.observationDays)) === 1;
  const age = comparisonAge(cycles);
  const warnings: ComparisonWarning[] = [];
  const warn = (code: ComparisonWarningCode, message: string) => warnings.push({ code, message });

  if (!sameDuration || !sameObservation) warn("different_conditions", DIFFERENT_CONDITIONS_WARNING);
  if (!sameDuration) warn("different_durations", "The cycles last a different number of days: raw volumes are not compared, only normalised figures.");
  if (!sameObservation) warn("different_observation", "The cycles have a different Observation period: performance is compared at day 7 only, with normalised figures.");
  if (distinct(cycles.map((c) => ratio(c.coverage))) > 1) warn("different_coverage", "The cycles have a different measurement coverage: figures rest on a different share of their Publications.");
  if (cycles.some((c) => !c.mature) || distinct(Object.values(age.labels)) > 1) {
    warn("different_maturity", "Some cycles are not mature, or their day-7 figures are provisional where others are mature.");
  }
  if (distinct(cycles.map((c) => c.published)) > 1) warn("different_volumes", "The cycles published different volumes: totals reflect volume as much as performance.");

  return { rawVolumes: sameDuration, rawPerformance: sameDuration && sameObservation, age, warnings };
}
