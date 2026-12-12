// Observation by age (ADR-108, PRD strategic-cycles §7, issue #425). Every Publication of a Strategic Cycle is read at
// 7 days (its Provisional observation) and at the cycle's Observation period (its Mature observation). The first
// successful reading taken within the tolerance after that age is the observation; otherwise it ends `unsupported`,
// `missed` or `unavailable`, never zero. Pure, so Convex, the Strategy Agent's reads and the dashboard agree.

const DAY_MS = 86_400_000;

/** The age of the Provisional observation, in days. */
export const PROVISIONAL_AGE_DAYS = 7;

/** How long after the age a reading still counts as the observation at that age. */
export const OBSERVATION_TOLERANCE_MS = 2 * DAY_MS;

/**
 * Where the observation of one Publication at one age stands. `pending`: its window is still open. Terminal:
 * `observed` (a successful reading within the window), `unsupported` (nothing could take this measure), `missed`
 * (supported, no successful reading in time) and `unavailable` (the post or its data are no longer reachable).
 */
export type Observation =
  | { state: "observed"; takenAt: number }
  | { state: "pending" }
  | { state: "unsupported" }
  | { state: "missed" }
  | { state: "unavailable" };

export type ObservationState = Observation["state"];

/** The ages a cycle's Publications are observed at: with a 7-day Observation period, day 7 is the mature one. */
export function observationAges(observationDays: number): { provisional?: number; mature: number } {
  return observationDays === PROVISIONAL_AGE_DAYS ? { mature: observationDays } : { provisional: PROVISIONAL_AGE_DAYS, mature: observationDays };
}

/** The age in days a reading delay or an adapter's earliest delay stands for. */
export const ageMs = (days: number) => days * DAY_MS;

/**
 * The observation at `ageDays` of a Publication published at `publishedAt`, as of `now`, from what one adapter
 * did: `readings` are the collection times of its successful readings (scheduled or asked for), `unavailableAt`
 * when the service said it no longer knows the post, `supported` whether that adapter can take the measure at all.
 */
export function observationOf(input: {
  publishedAt: number;
  ageDays: number;
  supported: boolean;
  readings: readonly number[];
  unavailableAt?: number;
  now: number;
}): Observation {
  const opensAt = input.publishedAt + ageMs(input.ageDays);
  const closesAt = opensAt + OBSERVATION_TOLERANCE_MS;
  const inWindow = input.readings.filter((takenAt) => takenAt >= opensAt && takenAt <= closesAt);
  if (inWindow.length > 0) return { state: "observed", takenAt: Math.min(...inWindow) };
  if (!input.supported) return { state: "unsupported" };
  // A post the service no longer knows is never read again: decided at once.
  if (input.unavailableAt !== undefined && input.unavailableAt <= closesAt) return { state: "unavailable" };
  return input.now > closesAt ? { state: "missed" } : { state: "pending" };
}

/**
 * The instant from which the observation at `ageDays` of a Publication is settled whatever happens next: a measure no
 * adapter can take is `unsupported` from the moment of publication, any other one stops being `pending` (it becomes
 * `missed` unless a reading came) once its window closed. The same rule as `observationOf`, read in advance.
 */
export function observationSettlesAt(input: { publishedAt: number; ageDays: number; supported: boolean }): number {
  if (!input.supported) return input.publishedAt;
  return input.publishedAt + ageMs(input.ageDays) + OBSERVATION_TOLERANCE_MS + 1;
}

const PRECEDENCE: ObservationState[] = ["observed", "pending", "missed", "unavailable", "unsupported"];

/**
 * The observation of a Publication measured by several adapters: one adapter's observation is enough (their numbers
 * are never summed); else it waits for any adapter still in its window; else the most actionable failure.
 */
export function combineObservations(observations: readonly Observation[]): Observation {
  for (const state of PRECEDENCE) {
    const found = observations.find((observation) => observation.state === state);
    if (found) return found;
  }
  return { state: "unsupported" };
}

/**
 * Maturity and Measurement coverage of a cycle, from the Mature observation of each published Publication. Mature:
 * the cycle ended and every observation reached a terminal state (a Late publication reopens it). Coverage: published
 * Publications with a mature observation over published Publications; `null` when none was published ("no
 * performance data", never 100 %).
 */
export function cycleMeasurement(input: { ended: boolean; mature: readonly Observation[] }): {
  mature: boolean;
  coverage: { measured: number; published: number } | null;
} {
  const published = input.mature.length;
  return {
    mature: input.ended && input.mature.every((observation) => observation.state !== "pending"),
    coverage: published === 0 ? null : { measured: input.mature.filter((observation) => observation.state === "observed").length, published },
  };
}
