import { publicationClock, publicationInstant } from "./marketing-loop.js";

// Boundaries of a Strategic Cycle (ADR-108): cycle days are local calendar days of the Project's timezone, stored as
// UTC instants. A clock change never shortens or lengthens a day count: days are added to the local date, never as
// multiples of 24 hours. Pure, so Convex, the Agent's context and the dashboard compute the same instants.

const DAY_MS = 86_400_000;

/** `YYYY-MM-DD` of an instant in `timezone`. */
export function localDateOf(instant: number, timezone: string): string {
  return publicationClock(instant, timezone).day;
}

/** The calendar date `days` after `day` (`YYYY-MM-DD`). */
function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** The instant of local midnight on `day`; a midnight skipped by a clock change moves forward. */
function midnightOf(day: string, timezone: string): number {
  return publicationInstant(day, "00:00", timezone);
}

/** The start of a cycle approved at `instant` with no active cycle: the next local midnight, never the current one. */
export function nextLocalMidnight(instant: number, timezone: string): number {
  return midnightOf(addDays(localDateOf(instant, timezone), 1), timezone);
}

/** The end of a cycle starting at `startedAt` (a local midnight) that lasts `days` local days. */
export function cycleEndAt(startedAt: number, days: number, timezone: string): number {
  return midnightOf(addDays(localDateOf(startedAt, timezone), days), timezone);
}

/** The planned publication time of a content planned on `cycleDay` (1 = the first day) at `time` (`HH:MM`, local). */
export function cycleDayInstant(startedAt: number, cycleDay: number, time: string, timezone: string): number {
  return publicationInstant(addDays(localDateOf(startedAt, timezone), cycleDay - 1), time, timezone);
}

/** True for a day of a cycle of `durationDays` days: an integer from 1 to the duration. */
export function isCycleDay(value: unknown, durationDays: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= durationDays;
}

/** How many local days before the active cycle ends the next one is prepared (J−2). */
export const RENEWAL_LEAD_DAYS = 2;

/** When the preparation of the next cycle starts: local midnight `RENEWAL_LEAD_DAYS` days before `expectedEndAt`. */
export function renewalAt(expectedEndAt: number, timezone: string): number {
  return cycleEndAt(expectedEndAt, -RENEWAL_LEAD_DAYS, timezone);
}
