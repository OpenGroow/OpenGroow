// Views of the Content Plan review queries (ADR-086, ADR-108), shared by the Content Plans page components. A plan
// belongs to a Strategic Cycle: its contents are planned on cycle days, dated only once the plan is approved.
import type { StartFix } from "@opengroow/protocol/marketing-loop";
import { decisionKindLabel, type StrategicDecisionKind } from "@opengroow/protocol/strategic-cycle";

export type PublishTargetView = { target: string; uncertain: boolean; unavailable?: boolean; unsupported?: boolean; reason?: string; service?: string; adapter?: string; label?: string };

export type PlannedContentView = {
  _id: string;
  instanceId: string;
  contentType: string;
  missionType: string;
  title: string;
  brief: string;
  /** The day of its cycle, 1 to the cycle's duration. */
  cycleDay: number;
  /** The local day of its planned publication time (`YYYY-MM-DD`), once its plan is approved. */
  plannedAt?: string;
  /** `HH:MM` of that day, in `timezone`. */
  plannedTime: string;
  timezone: string;
  /** The id of the plan's Strategic decision it carries out (issue #419). */
  decisionId: string;
  rationale: string;
  status: string;
  /** The planned publication time, fixed at approval (ADR-100, ADR-108). */
  publicationAt?: number;
  /** Set once its production has started (ADR-100). */
  production?: { startedAt: number; missionId: string; trigger: "automatic" | "manual" };
  /** The Mission of the production record no longer exists. */
  missionDeleted: boolean;
  /** Why the last start was refused, and where it is fixed. */
  startError?: { message: string; fix?: StartFix };
  /** Its Feasibility Check (ADR-111), absent when its Mission type declares none. */
  feasibility?: { status: "pending" | "checking" | "feasible" | "unchecked"; summary?: string; reason?: string };
  /** Why the last edit of its title or Brief was refused and undone. */
  editRefusal?: string;
  publishTargets: PublishTargetView[];
  recipe: { id: string; name: string } | null;
  source: { id: string; label: string } | null;
  /** Set when it is an Unmet target of its approved plan, with why (ADR-108, issue #421). */
  unmet?: { reason: string; message: string };
};

/** Whether the content waits for the verdict of a Feasibility Check. */
export const isUnderCheck = ({ feasibility }: Pick<PlannedContentView, "feasibility">) => feasibility?.status === "pending" || feasibility?.status === "checking";

/** The badge and the service's words of a Feasibility Check, or null. */
export function feasibilityOf({ feasibility }: Pick<PlannedContentView, "feasibility">): { tone: "info" | "active" | "warning"; label: string; text?: string } | null {
  if (isUnderCheck({ feasibility })) return { tone: "info", label: "Checking" };
  if (feasibility?.status === "feasible") return { tone: "active", label: "Feasible", text: feasibility.summary };
  if (feasibility?.status === "unchecked") return { tone: "warning", label: "Unchecked", text: feasibility.reason };
  return null;
}

/** A Strategic decision of a plan; `ref` (`C4-d2`) is how later plans follow it, and is never shown. */
export type DecisionView = { id: string; ref: string; kind: StrategicDecisionKind; statement: string; rationale: string; follows: string[] };

/** The Strategic Cycle of a plan, its first and last local days once the plan is approved, and its decisions. */
export type PlanCycle = {
  cycle: { id: string; number: number; status: string; durationDays: number } | null;
  decisions: DecisionView[];
  periodStart?: string;
  periodEnd?: string;
};

export type DraftPlanView = PlanCycle & {
  _id: string;
  rationale: string;
  status: "draft";
  createdAt: number;
  contents: PlannedContentView[];
  quantities: Array<{ contentType: string; count: number }>;
  /** Why the draft cannot be approved until it is regenerated: the configuration changed since it was planned (issue #418). */
  stale: string | null;
};

export type PlanHistoryView = PlanCycle & {
  _id: string;
  rationale: string;
  status: "approved" | "rejected" | "cancelled" | "superseded";
  createdAt: number;
  counts: { total: number; approved: number; rejected: number };
};

/** "Maintain": the kind alone. The reference (`C4-d2`) belongs to the plans, the contracts and the Agents, not to the screen. */
export const decisionLabel = (decision: Pick<DecisionView, "kind">) => decisionKindLabel(decision.kind);
/** One colour per kind: exploring is blue, keeping green, adjusting amber, dropping red. */
export const decisionTone = (kind: StrategicDecisionKind): "info" | "active" | "warning" | "error" =>
  kind === "explore" ? "info" : kind === "maintain" ? "active" : kind === "adapt" ? "warning" : "error";
/** A `YYYY-MM-DD` day as a Date at noon UTC, so no timezone moves it to another day. */
const dateOf = (day: string) => new Date(`${day}T12:00:00Z`);
export const formatDay = (day: string) => dateOf(day).toLocaleDateString("en-US", { dateStyle: "medium", timeZone: "UTC" });
const cycleName = (plan: PlanCycle) => (plan.cycle ? `Cycle #${plan.cycle.number}` : "Cycle");
/** "Cycle #2, Mar 5, 2030 to Mar 11, 2030", or "Cycle #2, 7 days" while its dates are not fixed. */
export const periodLabel = (plan: PlanCycle) =>
  plan.periodStart && plan.periodEnd
    ? `${cycleName(plan)}, ${formatDay(plan.periodStart)} to ${formatDay(plan.periodEnd)}`
    : `${cycleName(plan)}, ${plan.cycle?.durationDays ?? "?"} days`;

const MONTH_DAY = { month: "short", day: "numeric", timeZone: "UTC" } as const;

/** "Cycle #2 · Dec 12 – 18, 2026", or "Cycle #2 · 7 days" while its dates are not fixed. */
export function planTitle(plan: PlanCycle): string {
  return plan.periodStart && plan.periodEnd
    ? `${cycleName(plan)} · ${periodTitle({ periodStart: plan.periodStart, periodEnd: plan.periodEnd })}`
    : `${cycleName(plan)} · ${plan.cycle?.durationDays ?? "?"} days`;
}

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

/** The date of a cycle day once the plan is dated, else undefined. */
const dateOfCycleDay = (plan: PlanCycle, cycleDay: number) =>
  plan.periodStart ? new Date(dateOf(plan.periodStart).getTime() + (cycleDay - 1) * 86_400_000).toISOString().slice(0, 10) : undefined;

/** "Day 2 · Saturday, Dec 12", or "Day 2" before approval. */
export function cycleDayHeading(plan: PlanCycle, cycleDay: number): string {
  const date = dateOfCycleDay(plan, cycleDay);
  return date ? `Day ${cycleDay} · ${dayHeading(date)}` : `Day ${cycleDay}`;
}

/** "Sat" and "12", or "Day" and "2" before approval, for a calendar column. */
export function cycleDayColumn(plan: PlanCycle, cycleDay: number): { weekday: string; date: string } {
  const date = dateOfCycleDay(plan, cycleDay);
  if (!date) return { weekday: "Day", date: String(cycleDay) };
  return { weekday: dateOf(date).toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" }), date: String(dateOf(date).getUTCDate()) };
}

/** Every day of the plan's cycle, 1 to its duration. */
export const cycleDaysOf = (plan: PlanCycle): number[] => Array.from({ length: plan.cycle?.durationDays ?? 0 }, (_, index) => index + 1);

/** Contents grouped by cycle day, in the order given (pass them `byPublication`). */
export function byDay<T extends { cycleDay: number }>(contents: readonly T[]): Map<number, T[]> {
  const days = new Map<number, T[]>();
  for (const content of contents) {
    const day = days.get(content.cycleDay);
    if (day) day.push(content);
    else days.set(content.cycleDay, [content]);
  }
  return days;
}

/** Contents in publication order: by cycle day, then time. */
export const byPublication = <T extends { cycleDay: number; plannedTime: string }>(contents: readonly T[]): T[] =>
  [...contents].sort((a, b) => a.cycleDay - b.cycleDay || a.plannedTime.localeCompare(b.plannedTime));

/** "Mar 6 · 09:00" once dated, else "Day 2 · 09:00". */
export const whenLabel = (content: { cycleDay: number; plannedAt?: string; plannedTime: string }) =>
  `${content.plannedAt ? formatDay(content.plannedAt) : `Day ${content.cycleDay}`} · ${content.plannedTime}`;
