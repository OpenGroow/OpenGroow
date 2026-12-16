// Shared types and date helpers of the Editorial Calendar page (ADR-086).
import type { Doc } from "@convex/_generated/dataModel";
import type { PlannedContentView } from "@/src/components/content-plan-types";
import type { StrategicDecisionKind } from "@opengroow/protocol/strategic-cycle";

type MissionStatus = Doc<"missions">["status"];

export type CalendarTarget = { target: string; label: string; service?: string; adapter?: string };

export type CalendarItem = {
  _id: string;
  planId: string;
  contentType: string;
  title: string;
  brief: string;
  plannedAt: string;
  /** The Strategic decision of its plan it carries out (issue #419). */
  decision: { ref: string; kind: StrategicDecisionKind; statement: string } | null;
  rationale: string;
  publishTargets: string[];
  targets?: CalendarTarget[];
  /** The plan's Strategic Cycle and its dates (ADR-108). */
  plan: { cycleNumber: number | null; periodStart: string | null; periodEnd: string | null } | null;
  templateId?: string;
  instanceId: string;
  status: PlannedContentView["status"];
  production?: PlannedContentView["production"];
  startError?: PlannedContentView["startError"];
  publicationAt?: number;
  missionDeleted: boolean;
  missionStatus: MissionStatus | null;
};

/** How a calendar entry identifies the Agent producing its content. */
export type CalendarAgent = { name: string; category?: string; image?: string };

export type MonthKey = { year: number; month: number }; // month: 0-11

const pad = (n: number) => String(n).padStart(2, "0");
export const dayKey = (year: number, month: number, day: number) => `${year}-${pad(month + 1)}-${pad(day)}`;
export const daysIn = ({ year, month }: MonthKey) => new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
export const shift = ({ year, month }: MonthKey, by: number): MonthKey => {
  const d = new Date(Date.UTC(year, month + by, 1));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() };
};
export const monthLabel = ({ year, month }: MonthKey) => new Date(Date.UTC(year, month, 1)).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
export const formatLabel = (contentType: string) => contentType.charAt(0).toUpperCase() + contentType.slice(1);
