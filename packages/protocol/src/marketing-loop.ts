// The Marketing Loop's fixed phase model (ADR-097), shared by Convex and the dashboard.

export const LOOP_PHASES = ["discover", "understand", "learn", "plan", "produce", "distribute", "measure"] as const;
export type LoopPhase = (typeof LOOP_PHASES)[number];

export const LOOP_PHASE_LABELS: Record<LoopPhase, string> = {
  discover: "Discover",
  understand: "Understand",
  learn: "Learn",
  plan: "Plan",
  produce: "Produce",
  distribute: "Distribute",
  measure: "Measure",
};

/** The Job type is the contract: OpenGroow maps each one to its Loop phase, nothing is declared by a Template. */
export const JOB_TYPE_PHASES = {
  source_ingestion: "discover",
  source_enrichment: "understand",
  source_scoring: "understand",
  strategic_review: "learn",
  content_planning: "plan",
} as const satisfies Record<string, LoopPhase>;

/** The Job types a Project runs one at a time, in loop order. `source_ingestion` is cumulative. */
export const SINGLE_JOB_TYPES = ["source_enrichment", "source_scoring", "strategic_review", "content_planning"] as const;
export type SingleJobType = (typeof SINGLE_JOB_TYPES)[number];

export function isSingleJobType(type: string): type is SingleJobType {
  return (SINGLE_JOB_TYPES as readonly string[]).includes(type);
}

export const SINGLE_JOB_TYPE_LABELS: Record<SingleJobType, string> = {
  source_enrichment: "Source enrichment",
  source_scoring: "Source scoring",
  strategic_review: "Strategic Review",
  content_planning: "Content Planning",
};

export const DEFAULT_PUBLICATION_TIME = "09:00";
export const DEFAULT_LEAD_TIME_HOURS = 48;
export const MIN_LEAD_TIME_HOURS = 1;
export const MAX_LEAD_TIME_HOURS = 720;

/** Where the user fixes a refused Production Start (ADR-100): the Project page and the label of its link. */
export const START_FIXES = {
  agent: { path: "agents", label: "Open Agents" },
  publisher: { path: "publishers", label: "Open Publishers" },
  recipe: { path: "recipes", label: "Open Recipes" },
  template_update: { path: "agents", label: "Update the Agent" },
  settings: { path: "marketing-loop", label: "Open Marketing Loop" },
} as const;
export type StartFix = keyof typeof START_FIXES;

/** Why neither automation nor a Production Start can do without the saved settings. */
export const SETTINGS_REQUIRED_MESSAGE = "Save the settings first: publication dates are computed in your timezone.";

export type LoopSchedule = {
  /** IANA zone name. */
  timezone: string;
  /** Local `HH:MM` of the day a content is published. */
  publicationTime: string;
  /** How long before its publication a content is produced. */
  leadTimeHours: number;
};

function isIanaTimezone(timezone: string): boolean {
  // Newer engines also accept fixed offsets such as `+01:00`, which are not IANA names.
  if (/^[+-]/.test(timezone)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

/** Why these settings cannot be saved, or null. */
export function loopScheduleProblem({ timezone, publicationTime, leadTimeHours }: LoopSchedule): string | null {
  if (!isIanaTimezone(timezone)) return "Enter an IANA timezone, such as Europe/Paris.";
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(publicationTime)) return "Enter the publication time as HH:MM.";
  if (!Number.isInteger(leadTimeHours) || leadTimeHours < MIN_LEAD_TIME_HOURS || leadTimeHours > MAX_LEAD_TIME_HOURS) {
    return `Enter a lead time between ${MIN_LEAD_TIME_HOURS} and ${MAX_LEAD_TIME_HOURS} hours.`;
  }
  return null;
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
