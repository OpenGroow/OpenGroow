import { describe, expect, it } from "vitest";
import type { Id } from "../_generated/dataModel";
import { evaluationDigest, selectCycleReport, type ReportCandidate } from "../strategic_cycle_report_rules";

// The pure rules of the Cycle Report (ADR-108, issue #429): the digest of the data an evaluation rests on.

const ages = (observed: number, missed = 0) => [{ kind: "mature" as const, ageDays: 30, observed, pending: 0, missed, unavailable: 0, unsupported: 0 }];
const funnel = { planned: 2, created: 2, published: 2, measured: 1, provisional: 0 };
const base = { mature: true, coverage: { measured: 1, published: 2 }, ages: ages(1, 1), decisions: [{ id: "d1", ref: "C1-d1", kind: "maintain", statement: "s", rationale: "r", funnel }] };

describe("evaluationDigest", () => {
  it("is the same for the same data, whatever the wording of the decisions", () => {
    const reworded = { ...base, decisions: [{ ...base.decisions[0]!, statement: "another", rationale: "other" }] };
    expect(evaluationDigest(reworded)).toBe(evaluationDigest(base));
  });

  it("changes with an observation state or an execution count", () => {
    const turned = { ...base, ages: ages(2, 0), coverage: { measured: 2, published: 2 } };
    const lateContent = { ...base, decisions: [{ ...base.decisions[0]!, funnel: { ...funnel, published: 3 } }] };
    expect(new Set([evaluationDigest(base), evaluationDigest(turned), evaluationDigest(lateContent)]).size).toBe(3);
  });
});

describe("selectCycleReport", () => {
  const candidate = (number: number, over: Partial<ReportCandidate> = {}): ReportCandidate => {
    const own = { cycleId: `cycle-${number}` as Id<"strategicCycles">, number, status: "closed", cycleDurationDays: 7, observationDays: 30, digest: "", ...base, ...over };
    return { ...own, digest: over.digest ?? evaluationDigest(own) };
  };

  it("reads a cancelled, preparing or scheduled cycle as nothing, whatever its data", () => {
    const report = selectCycleReport([candidate(1, { status: "cancelled" }), candidate(2, { status: "preparing" }), candidate(3, { status: "scheduled" })], new Map());
    expect(report).toEqual([]);
  });

  it("puts an unevaluated mature cycle in evaluated and a cycle without a published content apart", () => {
    const report = selectCycleReport([candidate(1), candidate(2, { mature: false, coverage: null })], new Map());
    expect(report.map((c) => [c.number, c.basis])).toEqual([[1, "evaluated"]]);
  });
});
