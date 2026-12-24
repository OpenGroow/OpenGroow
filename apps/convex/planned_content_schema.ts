import { START_FIXES, type StartFix } from "@opengroow/protocol/marketing-loop";
import { v } from "convex/values";

// The Production Start fields of a Planned Content (ADR-100, PRD marketing-loop-v1 section 5).

const startFields = {
  startedAt: v.number(),
  // May point to a deleted Mission: the record outlives it, so the content is never started automatically again.
  missionId: v.id("missions"),
  trigger: v.union(v.literal("automatic"), v.literal("manual")),
};

/** The production record: the latest start, and the former ones (each replaced after its Mission was deleted), oldest first. */
export const productionRecordV = v.object({ ...startFields, previous: v.optional(v.array(v.object(startFields))) });

/** Why the last start was refused, and where the user fixes it. */
export const startErrorV = v.object({
  message: v.string(),
  fix: v.optional(v.union(...(Object.keys(START_FIXES) as StartFix[]).map((fix) => v.literal(fix)))),
});

/**
 * The Feasibility Check of a Planned Content (ADR-111), absent when its Mission type declares none: `pending` until
 * claimed, `checking` with the `attempt` its result must carry, then `feasible` with what production reuses, or
 * `unchecked` with why. `infeasible` lasts only while its plan is hidden: the content is dropped before the draft.
 */
export const feasibilityV = v.object({
  status: v.union(v.literal("pending"), v.literal("checking"), v.literal("feasible"), v.literal("unchecked"), v.literal("infeasible")),
  key: v.optional(v.string()),
  // One claim of the check; the same `key` is checked again when the text comes back.
  attempt: v.optional(v.string()),
  runId: v.optional(v.string()),
  summary: v.optional(v.string()),
  reason: v.optional(v.string()),
  payload: v.optional(v.record(v.string(), v.any())),
});

/** A content left out of its plan because it cannot be produced, kept with the reason on the planning Run. */
export const droppedContentV = v.object({ title: v.string(), reason: v.string() });

/** A refused content the Strategy Agent is asked to replace, as the replacement Run is pinned with it. */
export const refusedContentV = v.object({
  // What the Agent names it by (`r1`, `r2`...).
  ref: v.string(),
  title: v.string(),
  brief: v.string(),
  reason: v.string(),
  // What the replacement keeps.
  decisionId: v.string(),
  contentType: v.string(),
  cycleDay: v.number(),
  plannedTime: v.string(),
  // What it was to be produced with.
  missionType: v.string(),
  recipeId: v.id("productionRecipes"),
  sourceId: v.optional(v.id("sources")),
});

/** What one Feasibility Check concluded. */
export const feasibilityVerdictV = v.union(
  v.object({ outcome: v.literal("feasible"), summary: v.string(), payload: v.optional(v.record(v.string(), v.any())) }),
  v.object({ outcome: v.literal("infeasible"), summary: v.string() }),
  v.object({ outcome: v.literal("unchecked"), reason: v.string() }),
);

/** A Strategic decision of a Content Plan (issue #419, PRD §11): at most 10 per plan, so kept on the plan itself. */
export const strategicDecisionV = v.object({
  id: v.string(),
  kind: v.union(v.literal("maintain"), v.literal("adapt"), v.literal("explore"), v.literal("drop")),
  statement: v.string(),
  rationale: v.string(),
  // References of the earlier decisions it derives from (`C4-d2`).
  follows: v.array(v.string()),
});
