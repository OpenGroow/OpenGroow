import { v, type Infer } from "convex/values";

// The shapes of the Cycle Report a Strategic Review Run is pinned to and of the findings it returns (ADR-108, PRD
// strategic-cycles §8). Shared by the schema and the pure rules, so a Run, a Review and the rules agree.

export const CYCLE_BASES = ["evaluated", "comparison", "provisional"] as const;
export const ASSESSMENT_VERDICTS = ["supported", "contradicted", "inconclusive", "not_executed"] as const;

export const cycleBasisV = v.union(v.literal("evaluated"), v.literal("comparison"), v.literal("provisional"));
export const verdictV = v.union(v.literal("supported"), v.literal("contradicted"), v.literal("inconclusive"), v.literal("not_executed"));

export const decisionAssessmentV = v.object({ decisionId: v.string(), verdict: verdictV, justification: v.string() });

/** What a Review concluded about one cycle, with the digest of the data it rested on. */
export const cycleFindingV = v.object({
  cycleId: v.id("strategicCycles"),
  digest: v.string(),
  markdown: v.string(),
  decisionAssessments: v.array(decisionAssessmentV),
});

/** The cycles a Review was given and on which basis. */
export const cycleInputV = v.object({ cycleId: v.id("strategicCycles"), basis: cycleBasisV, digest: v.string() });

const ageV = v.object({
  kind: v.union(v.literal("provisional"), v.literal("mature")),
  ageDays: v.number(),
  observed: v.number(),
  pending: v.number(),
  missed: v.number(),
  unavailable: v.number(),
  unsupported: v.number(),
});

/** One cycle of the Cycle Report, as of the Run's start. */
export const reportCycleV = v.object({
  cycleId: v.id("strategicCycles"),
  number: v.number(),
  status: v.string(),
  basis: cycleBasisV,
  digest: v.string(),
  cycleDurationDays: v.number(),
  observationDays: v.number(),
  mature: v.boolean(),
  coverage: v.union(v.null(), v.object({ measured: v.number(), published: v.number() })),
  ages: v.array(ageV),
  decisions: v.array(
    v.object({
      id: v.string(),
      ref: v.string(),
      kind: v.string(),
      statement: v.string(),
      rationale: v.string(),
      funnel: v.object({ planned: v.number(), created: v.number(), published: v.number(), measured: v.number(), provisional: v.number() }),
    }),
  ),
  // The latest evaluation of a `comparison` cycle: what the Review concluded then.
  evaluation: v.optional(v.object({ markdown: v.string(), decisionAssessments: v.array(decisionAssessmentV) })),
});

export type ReportCycle = Infer<typeof reportCycleV>;
export type CycleFinding = Infer<typeof cycleFindingV>;
export type DecisionAssessment = Infer<typeof decisionAssessmentV>;
export type CycleBasis = Infer<typeof cycleBasisV>;
