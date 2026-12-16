import { describe, expect, it } from "vitest";
import { compareCycles, DIFFERENT_CONDITIONS_WARNING, seriesKey, type ComparedCycle } from "./cycle-comparison.js";

// Comparability of Strategic Cycles (ADR-108, PRD strategic-cycles §9).

const cycle = (id: string, over: Partial<ComparedCycle> = {}): ComparedCycle => ({
  id,
  series: { cycleDurationDays: 7, observationDays: 14 },
  mature: true,
  coverage: { measured: 4, published: 4 },
  published: 4,
  ...over,
});
const codes = (cycles: ComparedCycle[]) => compareCycles(cycles).warnings.map((w) => w.code);

describe("seriesKey", () => {
  it("identifies a Configuration series by cycle duration and Observation period", () => {
    expect(seriesKey({ cycleDurationDays: 14, observationDays: 7 })).toBe("14:7");
  });
});

describe("compareCycles", () => {
  it("compares raw volumes and performance, at the Observation period, within one series", () => {
    const result = compareCycles([cycle("a"), cycle("b")]);
    expect(result).toMatchObject({ rawVolumes: true, rawPerformance: true, age: { ageDays: 14, labels: { a: "mature", b: "mature" } }, warnings: [] });
  });

  it("compares raw volumes only at equal duration", () => {
    const result = compareCycles([cycle("a"), cycle("b", { series: { cycleDurationDays: 14, observationDays: 14 } })]);
    expect(result.rawVolumes).toBe(false);
    expect(result.rawPerformance).toBe(false);
    expect(result.age.ageDays).toBe(14);
  });

  it("falls back to day 7 when the Observation periods differ, mature only for a 7-day series", () => {
    const result = compareCycles([cycle("a", { series: { cycleDurationDays: 7, observationDays: 7 } }), cycle("b", { series: { cycleDurationDays: 7, observationDays: 30 } })]);
    expect(result.age).toEqual({ ageDays: 7, labels: { a: "mature", b: "provisional" } });
    expect(result.rawVolumes).toBe(true);
    expect(result.rawPerformance).toBe(false);
  });

  it("warns with the PRD sentence when the series differ", () => {
    const warnings = compareCycles([cycle("a"), cycle("b", { series: { cycleDurationDays: 7, observationDays: 30 } })]).warnings;
    expect(warnings.find((w) => w.code === "different_conditions")?.message).toBe(
      "These cycles use different evaluation conditions. Some metrics may not be directly comparable.",
    );
    expect(DIFFERENT_CONDITIONS_WARNING).toContain("different evaluation conditions");
  });

  it("names each difference: durations, observation, coverage, maturity, volumes", () => {
    expect(codes([cycle("a"), cycle("b", { series: { cycleDurationDays: 14, observationDays: 14 } })])).toEqual(["different_conditions", "different_durations"]);
    expect(codes([cycle("a"), cycle("b", { series: { cycleDurationDays: 7, observationDays: 30 } })])).toEqual(["different_conditions", "different_observation"]);
    expect(codes([cycle("a"), cycle("b", { coverage: { measured: 2, published: 4 } })])).toEqual(["different_coverage"]);
    expect(codes([cycle("a"), cycle("b", { mature: false })])).toEqual(["different_maturity"]);
    expect(codes([cycle("a"), cycle("b", { published: 9, coverage: { measured: 9, published: 9 } })])).toEqual(["different_volumes"]);
  });

  it("treats a missing coverage as different from a measured one, never as full", () => {
    expect(codes([cycle("a"), cycle("b", { coverage: null, published: 0 })])).toEqual(["different_coverage", "different_volumes"]);
  });

  it("does not warn about maturity when every cycle is mature at day 7", () => {
    const seven = { cycleDurationDays: 7, observationDays: 7 };
    expect(codes([cycle("a", { series: seven }), cycle("b", { series: seven })])).toEqual([]);
  });

  it("warns when day 7 is mature for one cycle and provisional for another", () => {
    const thirty = { cycleDurationDays: 7, observationDays: 30 };
    expect(codes([cycle("a", { series: thirty }), cycle("b", { series: thirty })])).toEqual([]);
    expect(codes([cycle("a", { series: thirty }), cycle("b", { series: { cycleDurationDays: 7, observationDays: 7 } })])).toContain("different_maturity");
  });
});
