// Pure rules of a Strategic Review result (ADR-085, ADR-108): the size limits,
// the envelope shape, the cycle findings and their decision assessments, and the
// memory comparison. No database access.

import type { Id } from "./_generated/dataModel.js";
import { ASSESSMENT_VERDICTS, type CycleFinding, type DecisionAssessment, type ReportCycle } from "./strategic_cycle_report_schema.js";

/** The size limits of a Strategic Review result, in one place. */
export const STRATEGIC_REVIEW_LIMITS = {
  /** Characters of the Performance Report. */
  reportChars: 40_000,
  /** Characters of the Strategic Memory. */
  memoryChars: 16_000,
  /** References of each type (recipes, Publications). */
  referencesPerType: 200,
  /** Characters of the findings of one cycle. */
  findingChars: 8_000,
  /** Characters of the justification of one decision assessment. */
  justificationChars: 1_500,
} as const;

export const REFERENCE_KEYS = ["recipeIds", "publicationIds"] as const;
export type ReferenceKey = (typeof REFERENCE_KEYS)[number];

/** Raw (not yet checked against the database) reference ids, deduplicated. */
export type ReferenceIds = Record<ReferenceKey, string[]>;

export type ParsedEnvelope = { report: string; consolidatedMemory: string; references: ReferenceIds; cycleFindings: CycleFinding[] };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** What OpenGroow says of a decision nothing of which was published, whatever the Agent wrote. */
export function notExecutedJustification(funnel: { planned: number; created: number }): string {
  return `Not executed: none of its contents was published (Planned ${funnel.planned}, Created ${funnel.created}, Published 0), so the strategy was not tested.`;
}

/**
 * The findings of the cycles to evaluate: exactly one per `evaluated` cycle of the Cycle Report, each with one
 * assessment per non-`drop` decision of that cycle. The facts bind the verdict: a decision none of whose contents was
 * published is `not_executed` (verdict and justification imposed, whatever the Agent wrote), and `supported` or `contradicted` need a mature observation to rest on.
 */
export function parseCycleFindings(raw: unknown, report: readonly ReportCycle[]): { ok: true; value: CycleFinding[] } | { ok: false; message: string } {
  const evaluated = report.filter((cycle) => cycle.basis === "evaluated");
  if (!Array.isArray(raw)) return { ok: false, message: "cycleFindings must be a list, with one finding per cycle to evaluate (empty when there is none)." };
  const byCycle = new Map<string, ReportCycle>(evaluated.map((cycle) => [cycle.cycleId, cycle]));
  const findings: CycleFinding[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of raw.entries()) {
    if (!isObject(entry) || typeof entry.cycleId !== "string") return { ok: false, message: `cycleFindings[${index}] must be an object with a cycleId.` };
    const cycle = byCycle.get(entry.cycleId);
    if (!cycle) return { ok: false, message: `cycleFindings[${index}]: cycle ${entry.cycleId} is not one of the cycles to evaluate.` };
    if (seen.has(entry.cycleId)) return { ok: false, message: `cycleFindings has two findings for Cycle #${cycle.number}.` };
    seen.add(entry.cycleId);
    const name = `Cycle #${cycle.number}`;
    if (typeof entry.markdown !== "string" || entry.markdown.trim() === "") return { ok: false, message: `${name}: the findings must be a non-empty string.` };
    if (entry.markdown.length > STRATEGIC_REVIEW_LIMITS.findingChars) return { ok: false, message: `${name}: the findings are over ${STRATEGIC_REVIEW_LIMITS.findingChars} characters.` };
    if (!Array.isArray(entry.decisionAssessments)) return { ok: false, message: `${name}: decisionAssessments must be a list.` };
    const expected = new Map(cycle.decisions.filter((d) => d.kind !== "drop").map((d) => [d.id, d]));
    const assessments: DecisionAssessment[] = [];
    const assessed = new Set<string>();
    for (const item of entry.decisionAssessments) {
      if (!isObject(item) || typeof item.decisionId !== "string") return { ok: false, message: `${name}: each assessment needs a decisionId.` };
      const decision = expected.get(item.decisionId);
      if (!decision) return { ok: false, message: `${name}: ${item.decisionId} is not a decision to assess (a drop is not assessed).` };
      if (assessed.has(item.decisionId)) return { ok: false, message: `${name}: decision ${decision.ref} is assessed twice.` };
      assessed.add(item.decisionId);
      const given = ASSESSMENT_VERDICTS.find((v) => v === item.verdict);
      if (!given) return { ok: false, message: `${name}: the verdict of ${decision.ref} must be one of ${ASSESSMENT_VERDICTS.join(", ")}.` };
      if (typeof item.justification !== "string" || item.justification.trim() === "") return { ok: false, message: `${name}: ${decision.ref} needs a justification citing the data it rests on.` };
      if (item.justification.length > STRATEGIC_REVIEW_LIMITS.justificationChars) return { ok: false, message: `${name}: the justification of ${decision.ref} is over ${STRATEGIC_REVIEW_LIMITS.justificationChars} characters.` };
      // Imposed by OpenGroow, not left to the Agent: whatever it concluded, a decision nothing of which was published
      // was not executed, and its justification is replaced by a deterministic one, so that verdict and text agree (ADR-109).
      const notExecuted = decision.funnel.published === 0;
      const verdict = notExecuted ? "not_executed" : given;
      if ((verdict === "supported" || verdict === "contradicted") && decision.funnel.measured === 0) {
        return { ok: false, message: `${name}: ${decision.ref} has no mature observation, so it cannot be ${verdict}; use inconclusive.` };
      }
      assessments.push({ decisionId: item.decisionId, verdict, justification: notExecuted ? notExecutedJustification(decision.funnel) : item.justification });
    }
    const missing = [...expected.values()].filter((d) => !assessed.has(d.id)).map((d) => d.ref);
    if (missing.length > 0) return { ok: false, message: `${name}: assess every decision that is not a drop; missing ${missing.join(", ")}.` };
    findings.push({ cycleId: cycle.cycleId as Id<"strategicCycles">, digest: cycle.digest, markdown: entry.markdown, decisionAssessments: assessments });
  }
  const missing = evaluated.filter((cycle) => !seen.has(cycle.cycleId)).map((cycle) => `Cycle #${cycle.number}`);
  if (missing.length > 0) return { ok: false, message: `cycleFindings must have a finding for every cycle to evaluate; missing ${missing.join(", ")}.` };
  return { ok: true, value: findings };
}

/** Validates the Agent's envelope against the Cycle Report its Run was pinned to; the reason is meant to be read by the user. */
export function parseEnvelope(raw: unknown, report: readonly ReportCycle[]): { ok: true; value: ParsedEnvelope } | { ok: false; message: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, message: "The result must be an object." };
  const input = raw as Record<string, unknown>;
  if (typeof input.report !== "string" || input.report.trim() === "") return { ok: false, message: "The report must be a non-empty string." };
  if (input.report.length > STRATEGIC_REVIEW_LIMITS.reportChars) {
    return { ok: false, message: `The report is over ${STRATEGIC_REVIEW_LIMITS.reportChars} characters.` };
  }
  if (typeof input.consolidatedMemory !== "string") return { ok: false, message: "The consolidated memory must be a string (empty allowed)." };
  if (input.consolidatedMemory.length > STRATEGIC_REVIEW_LIMITS.memoryChars) {
    return { ok: false, message: `The consolidated memory is over ${STRATEGIC_REVIEW_LIMITS.memoryChars} characters.` };
  }
  if (typeof input.references !== "object" || input.references === null || Array.isArray(input.references)) {
    return { ok: false, message: "The references must be an object." };
  }
  const given = input.references as Record<string, unknown>;
  const references = {} as ReferenceIds;
  for (const key of REFERENCE_KEYS) {
    const list = given[key] ?? [];
    if (!Array.isArray(list) || list.some((id) => typeof id !== "string")) {
      return { ok: false, message: `references.${key} must be a list of ids.` };
    }
    if (list.length > STRATEGIC_REVIEW_LIMITS.referencesPerType) {
      return { ok: false, message: `references.${key} has more than ${STRATEGIC_REVIEW_LIMITS.referencesPerType} ids.` };
    }
    references[key] = [...new Set(list as string[])];
  }
  const findings = parseCycleFindings(input.cycleFindings, report);
  if (!findings.ok) return findings;
  return { ok: true, value: { report: input.report, consolidatedMemory: input.consolidatedMemory, references, cycleFindings: findings.value } };
}

/** The text compared to decide `memoryChanged`: line endings unified, trailing whitespace dropped. */
export const normalizeMemory = (text: string): string => text.replace(/\r\n/g, "\n").trimEnd();
