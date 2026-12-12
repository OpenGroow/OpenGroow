import { describe, expect, it } from "vitest";
import { combineObservations, cycleMeasurement, observationAges, observationOf } from "./observation.js";

// Observation by age (ADR-108, PRD strategic-cycles §7, issue #425).

const DAY = 86_400_000;
const PUBLISHED = Date.parse("2026-11-01T10:00:00Z");
const at = (days: number) => PUBLISHED + days * DAY;
const base = { publishedAt: PUBLISHED, ageDays: 14, supported: true, readings: [] as number[] };

describe("observationAges", () => {
  it("reads at day 7 and at the Observation period", () => {
    expect(observationAges(30)).toEqual({ provisional: 7, mature: 30 });
  });
  it("makes day 7 the mature observation when the Observation period is 7", () => {
    expect(observationAges(7)).toEqual({ mature: 7 });
  });
});

describe("observationOf", () => {
  it("takes the first successful reading within two days after the age", () => {
    expect(observationOf({ ...base, readings: [at(13), at(15), at(14.5)], now: at(20) })).toEqual({ state: "observed", takenAt: at(14.5) });
  });

  it("accepts a reading at the age and one at the age plus two days", () => {
    expect(observationOf({ ...base, readings: [at(14)], now: at(20) })).toEqual({ state: "observed", takenAt: at(14) });
    expect(observationOf({ ...base, readings: [at(16)], now: at(20) })).toEqual({ state: "observed", takenAt: at(16) });
  });

  it("never takes a later cumulative value as the observation", () => {
    expect(observationOf({ ...base, readings: [at(16) + 1], now: at(20) })).toEqual({ state: "missed" });
  });

  it("never takes an earlier reading as the observation", () => {
    expect(observationOf({ ...base, readings: [at(13.9)], now: at(20) })).toEqual({ state: "missed" });
  });

  it("is pending until the window closes", () => {
    expect(observationOf({ ...base, now: at(10) })).toEqual({ state: "pending" });
    expect(observationOf({ ...base, now: at(16) })).toEqual({ state: "pending" });
    expect(observationOf({ ...base, now: at(16) + 1 })).toEqual({ state: "missed" });
  });

  it("is unsupported when nothing can take the measure, at once", () => {
    expect(observationOf({ ...base, supported: false, now: at(1) })).toEqual({ state: "unsupported" });
  });

  it("is unavailable when the service no longer knows the post before the window closes", () => {
    expect(observationOf({ ...base, unavailableAt: at(3), now: at(4) })).toEqual({ state: "unavailable" });
    expect(observationOf({ ...base, unavailableAt: at(16), now: at(20) })).toEqual({ state: "unavailable" });
  });

  it("stays missed when the post disappears after the window closed", () => {
    expect(observationOf({ ...base, unavailableAt: at(17), now: at(20) })).toEqual({ state: "missed" });
  });

  it("keeps an observation obtained before the post disappeared", () => {
    expect(observationOf({ ...base, readings: [at(14)], unavailableAt: at(15), now: at(20) })).toEqual({ state: "observed", takenAt: at(14) });
  });
});

describe("combineObservations", () => {
  it("keeps the observation of any adapter that obtained one", () => {
    expect(combineObservations([{ state: "missed" }, { state: "observed", takenAt: 5 }])).toEqual({ state: "observed", takenAt: 5 });
  });
  it("waits for an adapter still pending", () => {
    expect(combineObservations([{ state: "missed" }, { state: "pending" }])).toEqual({ state: "pending" });
  });
  it("prefers missed over unavailable over unsupported", () => {
    expect(combineObservations([{ state: "unsupported" }, { state: "missed" }, { state: "unavailable" }])).toEqual({ state: "missed" });
    expect(combineObservations([{ state: "unsupported" }, { state: "unavailable" }])).toEqual({ state: "unavailable" });
  });
  it("is unsupported with no adapter at all", () => {
    expect(combineObservations([])).toEqual({ state: "unsupported" });
  });
});

describe("cycleMeasurement", () => {
  it("reads no performance data for a cycle without Publication, never full coverage", () => {
    expect(cycleMeasurement({ ended: true, mature: [] })).toEqual({ mature: true, coverage: null });
  });

  it("is not mature while the cycle runs", () => {
    expect(cycleMeasurement({ ended: false, mature: [{ state: "observed", takenAt: 1 }] })).toEqual({ mature: false, coverage: { measured: 1, published: 1 } });
  });

  it("is mature once every expected observation reached a terminal state, whatever the coverage", () => {
    const mature = [{ state: "observed", takenAt: 1 }, { state: "missed" }, { state: "unsupported" }, { state: "unavailable" }, { state: "observed", takenAt: 2 }] as const;
    expect(cycleMeasurement({ ended: true, mature: [...mature] })).toEqual({ mature: true, coverage: { measured: 2, published: 5 } });
  });

  it("is reopened by a Publication still waiting for its observation", () => {
    expect(cycleMeasurement({ ended: true, mature: [{ state: "observed", takenAt: 1 }, { state: "pending" }] })).toEqual({ mature: false, coverage: { measured: 1, published: 2 } });
  });
});
