// The Marketing Loop's fixed phase model (ADR-097, ADR-106), shared by Convex, The Engine, the Overview and the onboarding.
// Six phases in order: Discover brings Sources to Plan; Plan → Create → Publish → Measure → Learn is the cycle, Learn
// closing it on Plan through the Strategic Memory.

export const LOOP_PHASES = ["discover", "plan", "create", "publish", "measure", "learn"] as const;
export type LoopPhase = (typeof LOOP_PHASES)[number];

export const LOOP_PHASE_LABELS: Record<LoopPhase, string> = {
  discover: "Discover",
  plan: "Plan",
  create: "Create",
  publish: "Publish",
  measure: "Measure",
  learn: "Learn",
};

/** The Job type is the contract: OpenGroow maps each one to its Loop phase, nothing is declared by a Template. */
export const JOB_TYPE_PHASES = {
  source_ingestion: "discover",
  source_enrichment: "discover",
  content_planning: "plan",
  strategic_review: "learn",
} as const satisfies Record<string, LoopPhase>;

/** The Job types a Project runs one at a time, in loop order. `source_ingestion` is cumulative. */
export const SINGLE_JOB_TYPES = ["source_enrichment", "content_planning", "strategic_review"] as const;
export type SingleJobType = (typeof SINGLE_JOB_TYPES)[number];

export function isSingleJobType(type: string): type is SingleJobType {
  return (SINGLE_JOB_TYPES as readonly string[]).includes(type);
}

/**
 * The Jobs a Strategic Cycle's preparation runs (ADR-108, issue #417): they have no recurrence, only the preparation
 * and a Run Now start them.
 */
export const CYCLE_JOB_TYPES = ["strategic_review", "content_planning"] as const;

export function hasRecurrence(type: string): boolean {
  return !(CYCLE_JOB_TYPES as readonly string[]).includes(type);
}

export const SINGLE_JOB_TYPE_LABELS: Record<SingleJobType, string> = {
  source_enrichment: "Source enrichment",
  strategic_review: "Strategic Review",
  content_planning: "Content Planning",
};

/** The time of a planned content whose Agent gave none. */
export const DEFAULT_PUBLICATION_TIME = "09:00";
/** The timezone of a Project that has none yet. */
export const DEFAULT_PROJECT_TIMEZONE = "UTC";

/** The Plan phase lacks a target: the page shows its own empty state for it. */
export const NO_PRODUCTION_TARGET = "No production target is set.";

/** Where the user fixes a refused Production Start (ADR-100): the Project page and the label of its link. */
export const START_FIXES = {
  agent: { path: "agents", label: "Open Agents" },
  publisher: { path: "publishers", label: "Open Publishers" },
  recipe: { path: "recipes", label: "Open Recipes" },
  template_update: { path: "agents", label: "Update the Agent" },
} as const;
export type StartFix = keyof typeof START_FIXES;

export function isIanaTimezone(timezone: string): boolean {
  // Newer engines also accept fixed offsets such as `+01:00`, which are not IANA names.
  if (/^[+-]/.test(timezone)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

/** A time of day written `HH:MM`. */
export function isPublicationTime(time: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(time);
}

/** The wall clock of an instant in `timezone`, written as the UTC instant that has the same digits. */
function wallClockAt(timezone: string, instant: number): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: timezone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    }).formatToParts(instant).map((part) => [part.type, Number(part.value)]),
  );
  return Date.UTC(parts.year!, parts.month! - 1, parts.day, parts.hour, parts.minute);
}

/** The day (`YYYY-MM-DD`) and time (`HH:MM`) of an instant in a timezone. */
export function publicationClock(instant: number, timezone: string): { day: string; time: string } {
  const clock = new Date(wallClockAt(timezone, instant)).toISOString();
  return { day: clock.slice(0, 10), time: clock.slice(11, 16) };
}

/**
 * The publication date of a content (ADR-100): the day (`YYYY-MM-DD`) at the time (`HH:MM`) in the Project's timezone.
 * A time skipped by a clock change moves forward; a repeated one is its first occurrence.
 */
export function publicationInstant(day: string, time: string, timezone: string): number {
  const wanted = Date.parse(`${day}T${time}:00Z`);
  // The offsets in force a day before and a day after: the two sides of a clock change near that time.
  const [before, after] = [-1, 1].map((side) => {
    const probe = wanted + side * 86_400_000;
    return wanted - (wallClockAt(timezone, probe) - probe);
  }) as [number, number];
  const matches = [before, after].filter((instant) => wallClockAt(timezone, instant) === wanted);
  // No match: the time was skipped, and the offset from before the change lands after the gap.
  return matches.length > 0 ? Math.min(...matches) : before;
}
