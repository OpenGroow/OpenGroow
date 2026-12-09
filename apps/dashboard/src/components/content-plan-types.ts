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
export const formatDay = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { dateStyle: "medium", timeZone: "UTC" });
export const periodLabel = (plan: { periodStart: string; periodEnd: string }) => `${formatDay(plan.periodStart)} to ${formatDay(plan.periodEnd)}`;
