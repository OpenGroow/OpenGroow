// Views of the Content Plan review queries (ADR-086), shared by the Content Plans page components.
import type { StartFix } from "@opengroow/protocol/marketing-loop";

export type PublishTargetView = { target: string; uncertain: boolean; unavailable?: boolean; unsupported?: boolean; reason?: string; service?: string; adapter?: string; label?: string };

export type PlannedContentView = {
  _id: string;
  instanceId: string;
  contentType: string;
  missionType: string;
  title: string;
  brief: string;
  plannedAt: string;
  /** `HH:MM` of that day, in `timezone`. */
  plannedTime: string;
  timezone: string;
  intent: "explore" | "exploit";
  rationale: string;
  status: string;
  /** The instant of that day and time (ADR-100). */
  publicationAt: number;
  /** Set once its production has started (ADR-100). */
  production?: { startedAt: number; missionId: string; trigger: "automatic" | "manual" };
  /** The Mission of the production record no longer exists. */
  missionDeleted: boolean;
  /** Why the last start was refused, and where it is fixed. */
  startError?: { message: string; fix?: StartFix };
  publishTargets: PublishTargetView[];
  recipe: { id: string; name: string } | null;
  source: { id: string; label: string } | null;
};

export type DraftPlanView = {
  _id: string;
  periodStart: string;
  periodEnd: string;
  rationale: string;
  status: "draft";
  createdAt: number;
  contents: PlannedContentView[];
  quantities: Array<{ contentType: string; count: number }>;
  distribution: { explore: number; exploit: number };
};

export type PlanHistoryView = {
  _id: string;
  periodStart: string;
  periodEnd: string;
  rationale: string;
  status: "approved" | "rejected";
  createdAt: number;
  counts: { total: number; approved: number; rejected: number };
};

export const intentLabel = (intent: "explore" | "exploit") => (intent === "explore" ? "Explore" : "Exploit");
/** A `YYYY-MM-DD` day as a Date at noon UTC, so no timezone moves it to another day. */
const dateOf = (day: string) => new Date(`${day}T12:00:00Z`);
export const formatDay = (day: string) => dateOf(day).toLocaleDateString("en-US", { dateStyle: "medium", timeZone: "UTC" });
export const periodLabel = (plan: { periodStart: string; periodEnd: string }) => `${formatDay(plan.periodStart)} to ${formatDay(plan.periodEnd)}`;

const MONTH_DAY = { month: "short", day: "numeric", timeZone: "UTC" } as const;

/** "Dec 12 – 18, 2026", "Nov 30 – Dec 6, 2026" or "Dec 28, 2026 – Jan 3, 2027". */
export function periodTitle({ periodStart, periodEnd }: { periodStart: string; periodEnd: string }): string {
  const start = dateOf(periodStart);
  const end = dateOf(periodEnd);
  const year = (date: Date) => date.getUTCFullYear();
  if (year(start) !== year(end)) return `${formatDay(periodStart)} – ${formatDay(periodEnd)}`;
  const endText = start.getUTCMonth() === end.getUTCMonth() ? String(end.getUTCDate()) : end.toLocaleDateString("en-US", MONTH_DAY);
  return `${start.toLocaleDateString("en-US", MONTH_DAY)} – ${endText}, ${year(end)}`;
}

/** "Saturday, Dec 12". */
export const dayHeading = (day: string) => dateOf(day).toLocaleDateString("en-US", { weekday: "long", ...MONTH_DAY });

/** "Sat" and "12", for a calendar column. */
export const dayColumn = (day: string) => ({
  weekday: dateOf(day).toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" }),
  date: String(dateOf(day).getUTCDate()),
});

/** Every day of a period, both ends included (`YYYY-MM-DD`). */
export function daysOf({ periodStart, periodEnd }: { periodStart: string; periodEnd: string }): string[] {
  const days: string[] = [];
  for (let date = dateOf(periodStart); date <= dateOf(periodEnd); date = new Date(date.getTime() + 86_400_000)) {
    days.push(date.toISOString().slice(0, 10));
  }
  return days;
}

/** Contents grouped by day, in the order given (pass them `byPublication`). */
export function byDay<T extends { plannedAt: string }>(contents: readonly T[]): Map<string, T[]> {
  const days = new Map<string, T[]>();
  for (const content of contents) {
    const day = days.get(content.plannedAt);
    if (day) day.push(content);
    else days.set(content.plannedAt, [content]);
  }
  return days;
}

/** Contents in publication order: by day, then time. */
export const byPublication = <T extends { plannedAt: string; plannedTime: string }>(contents: readonly T[]): T[] =>
  [...contents].sort((a, b) => a.plannedAt.localeCompare(b.plannedAt) || a.plannedTime.localeCompare(b.plannedTime));
