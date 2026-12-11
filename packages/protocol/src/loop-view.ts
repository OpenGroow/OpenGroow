// What the Marketing Loop page shows of each Loop phase (ADR-097, ADR-106, PRD marketing-loop-v1 §7 and §8). Derived on read
// by Convex and never stored.

import type { LoopPhase } from "./marketing-loop.js";

/** Configuration readiness of a phase: `not_configured` is only an optional phase. */
export type PhaseReadiness = "ready" | "incomplete" | "not_configured";

/** What a phase is doing, apart from its readiness. */
export type PhaseActivity = "running" | "waiting" | "blocked";

/** Something missing, waited for or failing, with the Project page where it is handled (`agents`, `missions/<id>`). */
export type LoopItem = { message: string; path?: string };

export type LoopRecurrence = {
  unit: "daily" | "weekly" | "monthly";
  dayOfWeek?: number;
  dayOfMonth?: number;
  hour: number;
  minute: number;
  timezone: string;
};

export type LoopOperation = {
  id: string;
  name: string;
  /** `manual`: the user's own action. */
  kind: "job" | "mission" | "automatic" | "manual";
  /** The Agents or integrations that do it; empty when none does, or when it is OpenGroow or the user. */
  performers: string[];
  trigger: { recurrence: LoopRecurrence } | { when: string };
  lastAt?: number;
  nextAt?: number;
  /** The Project page that shows its history. */
  path?: string;
  job?: {
    id: string;
    templateId: string;
    state: "active" | "paused";
    running: boolean;
    /** Why its last execution failed. */
    error?: string;
    /** Absent when there is no Run whose logs can be opened. */
    latestRunId?: string;
  };
};

export type LoopPhaseView = {
  phase: LoopPhase;
  required: boolean;
  readiness: PhaseReadiness;
  activity: PhaseActivity | null;
  /** The elements it lacks. */
  missing: LoopItem[];
  /** Errors that need an action. */
  blockers: LoopItem[];
  /** Approvals or dependencies it waits for. */
  waiting: LoopItem[];
  operations: LoopOperation[];
};

/** Feedback coverage (PRD marketing-loop-v1 §7): whether the results of what is published are measured. */
export type CoverageState = "measured" | "awaiting_data" | "failing" | "not_measurable";

/** The coverage of one Production target's format on one destination. */
export type LoopCoverage = {
  format: string;
  /** The Publish target key and the name of its channel. */
  target: string;
  destination: string;
  state: CoverageState;
  /** When the latest reading was tried, whatever its outcome; absent when none was. */
  lastAttemptAt?: number;
};

/** What follows a number on the phase's node, such as `12 new`. The page also finds a figure by it. */
export type LoopMetricShort =
  | "new" | "feeds" | "ready" | "to analyse" | "failed" | "to approve" | "planned" | "approved" | "pending"
  | "to validate" | "in production" | "published" | "scheduled" | "measured";

/** A figure of a Loop phase: counted over the reporting window, or the state right now. */
export type LoopMetric = {
  label: string;
  short: LoopMetricShort;
  value: number;
  /** The read stopped at its limit: the real figure is higher. */
  capped?: boolean;
  /** Some items of the window have no date and are left out: the real figure is higher. */
  partial?: boolean;
};

/** A figure per kind, format or channel, the largest first. */
export type LoopBreakdown = Array<{ label: string; value: number }>;

/** The figures one Analytics Adapter reports; its numbers are never combined with another's (ADR-084). */
export type LoopProvider = {
  name: string;
  icon?: string;
  /** `null`: nothing was read yet, which is not zero. */
  metrics: Array<{ label: string; value: number | null; format: "number" | "percent" | "duration" }>;
};

/** What the loop is accomplishing, phase by phase. Derived on read, never stored. */
export type LoopOutcomes = {
  /**
   * The reporting window, from `from` to now. Without `days` it is the current Strategic Cycle, opened by the latest
   * successful scheduled Strategic Review; with it, no such Review exists and it is the last `days` days.
   */
  window: { from: number; days?: number };
  metrics: Record<LoopPhase, LoopMetric[]>;
  /** What was collected, by kind, and the content patterns several analysed Sources share. */
  discover: { byKind: LoopBreakdown; patterns: LoopBreakdown };
  /**
   * The plan of the next or current Strategic Cycle (ADR-108): a draft has no dates yet; an approved one gives the
   * cycle's first and last local days.
   */
  plan: {
    period?: { cycleNumber: number; status: "draft" | "approved"; start?: string; end?: string };
    /** The number of the Project's latest Strategic Cycle; absent before its first one. */
    latestCycleNumber?: number;
    targets: Array<{ format: string; quantity: number }>;
  };
  create: { byFormat: LoopBreakdown; missed: number };
  publish: { byChannel: LoopBreakdown; nextAt?: number };
  measure: { providers: LoopProvider[] };
  /** The Review that opened the cycle, else the latest one; null before the first Review. */
  learn: { reviewedAt: number; learnings: string[] } | null;
};
