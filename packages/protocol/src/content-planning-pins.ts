// UTC calendar dates written `YYYY-MM-DD`. Pure, so Convex and the dashboard read dates the same way. The days of a
// Strategic Cycle are local calendar days: see `strategic-cycle.ts` (ADR-108).

/** `YYYY-MM-DD` of an instant, in UTC. */
export function utcDateOf(at: number): string {
  return new Date(at).toISOString().slice(0, 10);
}

/** True for a real calendar date written `YYYY-MM-DD`. */
export function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  return utcDateOf(Date.parse(`${value}T00:00:00Z`)) === value;
}
