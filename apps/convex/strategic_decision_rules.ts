import { STRATEGIC_DECISION_KINDS, decisionRef, isDecisionId, parseDecisionRef, type StrategicDecision, type StrategicDecisionKind } from "@opengroow/protocol/strategic-cycle";

// Pure rules of the Strategic decisions of a Content Plan (issue #419, PRD §11): their shape and limits, the decision
// each content carries out, and continuity with the reference plan, checked for presence only, never for merit.

export const DECISION_LIMITS = { decisions: 10, statementChars: 500, rationaleChars: 2_000, follows: 10 } as const;

const isRecord = (raw: unknown): raw is Record<string, unknown> => !!raw && typeof raw === "object" && !Array.isArray(raw);

/** Validates the `decisions` of a result; every faulty decision is named by its position. */
export function parseDecisions(raw: unknown): { ok: true; value: StrategicDecision[] } | { ok: false; errors: string[] } {
  const L = DECISION_LIMITS;
  if (!Array.isArray(raw)) return { ok: false, errors: ["The decisions must be a list."] };
  if (raw.length > L.decisions) return { ok: false, errors: [`The plan has more than ${L.decisions} decisions.`] };
  const errors: string[] = [];
  const value: StrategicDecision[] = [];
  const ids = new Set<string>();
  raw.forEach((entry: unknown, index) => {
    const at = `decisions[${index}]`;
    const before = errors.length;
    if (!isRecord(entry)) {
      errors.push(`${at} must be an object.`);
      return;
    }
    if (!isDecisionId(entry.id)) errors.push(`${at}: id must be a short identifier (letters, digits, "_" or "-", at most 32 characters), e.g. "d1".`);
    else if (ids.has(entry.id)) errors.push(`${at}: id "${entry.id}" is used by another decision.`);
    else ids.add(entry.id);
    if (!STRATEGIC_DECISION_KINDS.includes(entry.kind as StrategicDecisionKind)) errors.push(`${at}: kind must be one of ${STRATEGIC_DECISION_KINDS.join(", ")}.`);
    for (const [key, max] of [["statement", L.statementChars], ["rationale", L.rationaleChars]] as const) {
      const text = entry[key];
      if (typeof text !== "string" || text.trim() === "") errors.push(`${at}: ${key} must be a non-empty string.`);
      else if (text.length > max) errors.push(`${at}: ${key} is over ${max} characters.`);
    }
    const follows = entry.follows ?? [];
    if (!Array.isArray(follows) || follows.length > L.follows) errors.push(`${at}: follows must be a list of at most ${L.follows} decision references (empty allowed).`);
    else follows.forEach((ref) => {
      if (!parseDecisionRef(ref)) errors.push(`${at}: follows entry ${JSON.stringify(ref)} is not a decision reference such as "C4-d2".`);
    });
    if (errors.length === before) {
      value.push({ id: entry.id as string, kind: entry.kind as StrategicDecisionKind, statement: entry.statement as string, rationale: entry.rationale as string, follows: [...new Set(follows as string[])] });
    }
  });
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value };
}

/** A `drop` decision is carried out by no content; any other kind by at least one. */
export function checkDecisionContents(decisions: readonly StrategicDecision[], items: readonly { decision: string }[]): string[] {
  const errors: string[] = [];
  for (const d of decisions) {
    const count = items.filter((item) => item.decision === d.id).length;
    if (d.kind === "drop" && count > 0) errors.push(`Decision "${d.id}" is a drop: no content may carry it out, but ${count} do.`);
    if (d.kind !== "drop" && count === 0) errors.push(`Decision "${d.id}" (${d.kind}) has no content: give it at least one, or drop it.`);
  }
  return errors;
}

/** The latest approved plan of a non-cancelled cycle, whose non-drop decisions the new plan must take a position on. */
export type ReferencePlan = { cycleNumber: number; decisions: readonly Pick<StrategicDecision, "id" | "kind">[] };

/**
 * Continuity: every `follows` names an existing earlier decision, and every non-drop decision of the reference plan is
 * followed by at least one new `maintain`, `adapt` or `drop` decision. Grouping several in one decision is allowed.
 */
export function checkContinuity(decisions: readonly StrategicDecision[], reference: ReferencePlan | null, exists: (ref: string) => boolean): string[] {
  const errors: string[] = [];
  for (const d of decisions) {
    for (const ref of d.follows) if (!exists(ref)) errors.push(`Decision "${d.id}" follows ${ref}, which is not a decision of an approved Content Plan of this Project.`);
  }
  if (!reference) return errors;
  const positioned = new Set(decisions.filter((d) => d.kind !== "explore").flatMap((d) => d.follows));
  for (const earlier of reference.decisions) {
    const ref = decisionRef(reference.cycleNumber, earlier.id);
    if (earlier.kind === "drop" || positioned.has(ref)) continue;
    errors.push(`Decision ${ref} of Cycle #${reference.cycleNumber} has no position: add a maintain, adapt or drop decision whose follows lists "${ref}".`);
  }
  return errors;
}
