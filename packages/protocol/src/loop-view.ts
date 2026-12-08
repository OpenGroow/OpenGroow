// What the Marketing Loop page shows of each Loop phase (ADR-097, PRD marketing-loop-v1 §7 and §8). Derived on read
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
  /** The last reading that held a Metric. */
  lastMeasuredAt?: number;
};
