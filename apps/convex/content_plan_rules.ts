import { isCycleDay } from "@opengroow/protocol/strategic-cycle";
import { isPublicationTime } from "@opengroow/protocol/marketing-loop";
import type { StrategicDecision } from "@opengroow/protocol/strategic-cycle";
import { checkDecisionContents, parseDecisions } from "./strategic_decision_rules";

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

export const isRecord = (raw: unknown): raw is Record<string, unknown> => !!raw && typeof raw === "object" && !Array.isArray(raw);

/** Checks the texts and the Source every content has, planned or replacing a refused one. */
function checkContentFields(entry: Record<string, unknown>, at: string, errors: string[]): void {
  const L = CONTENT_PLAN_LIMITS;
  const text = (key: string, max: number) => {
    const value = entry[key];
    if (typeof value !== "string" || value.trim() === "") errors.push(`${at}: ${key} must be a non-empty string.`);
    else if (value.length > max) errors.push(`${at}: ${key} is over ${max} characters.`);
  };
  text("missionType", 200);
  text("recipeId", 200);
  text("title", L.titleChars);
  text("brief", L.briefChars);
  text("rationale", L.itemRationaleChars);
  if (entry.sourceId !== undefined && (typeof entry.sourceId !== "string" || entry.sourceId === "")) errors.push(`${at}: sourceId must be a non-empty string when given.`);
}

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
    checkContentFields(entry, at, errors);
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

export type ReplacementItem = Pick<PlannedItem, "missionType" | "recipeId" | "sourceId" | "title" | "brief" | "rationale"> & {
  /** The ref of the refused content it takes the place of. */
  replaces: string;
};

/**
 * Validates the answer to a replacement request (ADR-111): `replacements`, at most one per refused content, fewer or
 * none allowed. What a replacement keeps (decision, Content Type, day and time) is never read from the Agent. Refused
 * whole, like a plan.
 */
export function parseReplacementEnvelope(raw: unknown, refs: readonly string[]): { ok: true; value: ReplacementItem[] } | { ok: false; errors: string[] } {
  if (!isRecord(raw) || !Array.isArray(raw.replacements)) return { ok: false, errors: ["The result must be an object with a replacements list (empty allowed)."] };
  if (raw.replacements.length > refs.length) return { ok: false, errors: [`The result has ${raw.replacements.length} replacements for ${refs.length} refused contents.`] };
  const errors: string[] = [];
  const value: ReplacementItem[] = [];
  const replaced = new Set<string>();
  raw.replacements.forEach((entry: unknown, index) => {
    const at = `replacements[${index}]`;
    const before = errors.length;
    if (!isRecord(entry)) {
      errors.push(`${at} must be an object.`);
      return;
    }
    const { replaces } = entry;
    if (typeof replaces !== "string" || !refs.includes(replaces)) errors.push(`${at}: replaces must be the ref of a refused content (${refs.join(", ")}).`);
    else if (replaced.has(replaces)) errors.push(`${at}: "${replaces}" already has a replacement.`);
    else replaced.add(replaces);
    checkContentFields(entry, at, errors);
    if (errors.length === before) {
      const { missionType, recipeId, sourceId, title, brief, rationale } = entry as Record<string, string | undefined>;
      value.push({ replaces: replaces as string, missionType: missionType!, recipeId: recipeId!, ...(sourceId ? { sourceId } : {}), title: title!, brief: brief!, rationale: rationale! });
    }
  });
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value };
}
