import { isCycleDay } from "@opengroow/protocol/strategic-cycle";
import { isPublicationTime } from "@opengroow/protocol/marketing-loop";
import type { StrategicDecision } from "@opengroow/protocol/strategic-cycle";
import { checkDecisionContents, parseDecisions } from "./strategic_decision_rules.js";

// Pure rules of a Content Planning result (ADR-086, issue #176): the envelope shape, the size limits and the
// cycle days (ADR-108), the Strategic decisions and the one each content carries out (issue #419). No database access; what depends on the Project is checked where the plan is persisted.

/** The size limits of a Content Planning result, in one place. */
export const CONTENT_PLAN_LIMITS = {
  rationaleChars: 8_000,
  briefChars: 4_000,
  itemRationaleChars: 1_000,
  titleChars: 200,
  items: 100,
} as const;

export type PlannedItem = {
  missionType: string;
  recipeId: string;
  sourceId?: string;
  title: string;
  brief: string;
  /** The day of the cycle, 1 to its duration (ADR-108): never a date, the cycle starts at approval. */
  cycleDay: number;
  /** `HH:MM` in the cycle's timezone: the Agent spreads the publications over the day. */
  plannedTime: string;
  /** The id of the plan's decision this content carries out. */
  decision: string;
  rationale: string;
};

export type ContentPlanEnvelope = { rationale: string; decisions: StrategicDecision[]; items: PlannedItem[] };

const isRecord = (raw: unknown): raw is Record<string, unknown> => !!raw && typeof raw === "object" && !Array.isArray(raw);

/**
 * Validates the Agent's envelope against the duration of the cycle it plans. The whole result is rejected, never filtered:
 * every faulty item is named by its position so the Agent can correct them all at once. Fields the Agent has no say
 * on (status, Project, dates, Publish targets) are dropped, not read.
 */
export function parseContentPlanEnvelope(
  raw: unknown,
  cycle: { cycleDurationDays: number },
): { ok: true; value: ContentPlanEnvelope } | { ok: false; errors: string[] } {
  if (!isRecord(raw)) return { ok: false, errors: ["The result must be an object."] };
  const errors: string[] = [];
  const L = CONTENT_PLAN_LIMITS;
  if (typeof raw.rationale !== "string" || raw.rationale.trim() === "") errors.push("The rationale must be a non-empty string.");
  else if (raw.rationale.length > L.rationaleChars) errors.push(`The rationale is over ${L.rationaleChars} characters.`);
  const decisions = parseDecisions(raw.decisions);
  if (!decisions.ok) errors.push(...decisions.errors);
  const decisionIds = new Set(decisions.ok ? decisions.value.map((d) => d.id) : []);
  if (!Array.isArray(raw.items)) {
    errors.push("The items must be a list (empty allowed).");
    return { ok: false, errors };
  }
  if (raw.items.length > L.items) {
    errors.push(`The result has more than ${L.items} items.`);
    return { ok: false, errors };
  }
  const items: PlannedItem[] = [];
  raw.items.forEach((entry: unknown, index) => {
    const at = `items[${index}]`;
    const before = errors.length;
    if (!isRecord(entry)) {
      errors.push(`${at} must be an object.`);
      return;
    }
    const text = (key: string, max: number, required: boolean) => {
      const value = entry[key];
      if (typeof value !== "string" || (required && value.trim() === "")) errors.push(`${at}: ${key} must be a non-empty string.`);
      else if (value.length > max) errors.push(`${at}: ${key} is over ${max} characters.`);
    };
    text("missionType", 200, true);
    text("recipeId", 200, true);
    text("title", L.titleChars, true);
    text("brief", L.briefChars, true);
    text("rationale", L.itemRationaleChars, true);
    if (entry.sourceId !== undefined && (typeof entry.sourceId !== "string" || entry.sourceId === "")) errors.push(`${at}: sourceId must be a non-empty string when given.`);
    if (typeof entry.decision !== "string" || (decisions.ok && !decisionIds.has(entry.decision))) errors.push(`${at}: decision must be the id of one of the plan's decisions.`);
    if (!isCycleDay(entry.cycleDay, cycle.cycleDurationDays)) {
      errors.push(`${at}: cycleDay must be a day of the cycle, from 1 to ${cycle.cycleDurationDays}.`);
    }
    // Required: left out, every content would silently fall on the same fallback time.
    if (typeof entry.plannedTime !== "string" || !isPublicationTime(entry.plannedTime)) {
      errors.push(`${at}: plannedTime is required, a time of the day written HH:MM in the cycle's timezone.`);
    }
    if (errors.length === before) {
      items.push({
        missionType: entry.missionType as string,
        recipeId: entry.recipeId as string,
        ...(typeof entry.sourceId === "string" ? { sourceId: entry.sourceId } : {}),
        title: entry.title as string,
        brief: entry.brief as string,
        cycleDay: entry.cycleDay as number,
        plannedTime: entry.plannedTime as string,
        decision: entry.decision as string,
        rationale: entry.rationale as string,
      });
    }
  });
  if (errors.length > 0 || !decisions.ok) return { ok: false, errors };
  const uncovered = checkDecisionContents(decisions.value, items);
  if (uncovered.length > 0) return { ok: false, errors: uncovered };
  return { ok: true, value: { rationale: raw.rationale as string, decisions: decisions.value, items } };
}
