import { CONTENT_PLAN_LIMITS } from "./content_plan_rules.js";

/** The Mission Brief limit: the same as a Planned Content brief. */
export const MISSION_BRIEF_MAX_CHARS = CONTENT_PLAN_LIMITS.briefChars;

/**
 * Normalises an optional Mission Brief: trimmed, an empty one becomes `undefined` (no Brief), one over the limit is
 * refused. Used wherever a Brief enters (Composer, Schedule form, Schedule edit).
 */
export function normalizeMissionBrief(brief: string | undefined): string | undefined {
  const trimmed = brief?.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > MISSION_BRIEF_MAX_CHARS) {
    throw new Error(`The brief must be at most ${MISSION_BRIEF_MAX_CHARS} characters.`);
  }
  return trimmed;
}
