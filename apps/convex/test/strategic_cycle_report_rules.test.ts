import { describe, expect, it } from "vitest";
import { evaluationDigest, sameSeries } from "../strategic_cycle_report_rules";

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

describe("sameSeries", () => {
  it("compares only at equal cycle duration and Observation period", () => {
    expect(sameSeries({ cycleDurationDays: 7, observationDays: 30 }, { cycleDurationDays: 7, observationDays: 30 })).toBe(true);
    expect(sameSeries({ cycleDurationDays: 7, observationDays: 30 }, { cycleDurationDays: 14, observationDays: 30 })).toBe(false);
    expect(sameSeries({ cycleDurationDays: 7, observationDays: 30 }, { cycleDurationDays: 7, observationDays: 14 })).toBe(false);
  });
});
