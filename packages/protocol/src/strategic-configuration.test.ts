import { describe, expect, it } from "vitest";
import {
  COMPARABILITY_WARNING,
  configurationChangeWarnings,
  PRODUCTION_FREQUENCY_WARNING,
  strategicConfigurationOf,
  usableTargets,
  validateStrategicConfiguration,
} from "./strategic-configuration";

const both = ["social:example", "blog:example"];
const options = { formats: ["video", "image"], publishTargets: both, publishTargetsByFormat: { video: both, image: both } };
const target = (overrides: Record<string, unknown> = {}) => ({ contentType: "video", quantity: 3, publishTargets: ["social:example"], ...overrides });
const config = (overrides: Record<string, unknown> = {}) => ({ cycleDurationDays: 7, observationDays: 30, productionTargets: [target()], ...overrides });

describe("validateStrategicConfiguration", () => {
  it("accepts the default configuration (7-day cycles, 30-day observation, no target)", () => {
    expect(validateStrategicConfiguration({ cycleDurationDays: 7, observationDays: 30, productionTargets: [] }, options)).toEqual({
      ok: true,
      value: { cycleDurationDays: 7, observationDays: 30, productionTargets: [] },
    });
  });

  it("accepts a valid configuration and returns it normalized", () => {
    const result = validateStrategicConfiguration(config({ productionTargets: [target({ publishTargets: ["social:example", "social:example"] })] }), options);
    expect(result).toEqual({ ok: true, value: { cycleDurationDays: 7, observationDays: 30, productionTargets: [target()] } });
  });

  it.each([7, 14, 30])("accepts a cycle duration and an Observation period of %i days", (days) => {
    expect(validateStrategicConfiguration(config({ cycleDurationDays: days, observationDays: days }), options).ok).toBe(true);
  });

  it.each([0, 1, 10, 60, 7.5, "7", Number.NaN, undefined])("refuses a cycle duration of %j", (cycleDurationDays) => {
    const result = validateStrategicConfiguration(config({ cycleDurationDays }), options);
    expect(!result.ok && result.errors).toEqual(["The cycle duration must be 7, 14 or 30 days."]);
  });

  it.each([0, 1, 10, 60, "30", undefined])("refuses an Observation period of %j", (observationDays) => {
    const result = validateStrategicConfiguration(config({ observationDays }), options);
    expect(!result.ok && result.errors).toEqual(["The Observation period must be 7, 14 or 30 days."]);
  });

  it("refuses an unknown format", () => {
    const result = validateStrategicConfiguration(config({ productionTargets: [target({ contentType: "podcast" })] }), options);
    expect(!result.ok && result.errors.join()).toMatch(/format "podcast"/);
  });

  it("refuses an unknown Publish target", () => {
    const result = validateStrategicConfiguration(config({ productionTargets: [target({ publishTargets: ["nowhere:x"] })] }), options);
    expect(!result.ok && result.errors.join()).toMatch(/Publish target "nowhere:x"/);
  });

  it("refuses a format listed twice, a quantity that is not a positive integer and a target without destination", () => {
    expect(validateStrategicConfiguration(config({ productionTargets: [target(), target()] }), options).ok).toBe(false);
    for (const quantity of [0, -2, 1.5, "3"]) {
      expect(validateStrategicConfiguration(config({ productionTargets: [target({ quantity })] }), options).ok).toBe(false);
    }
    expect(validateStrategicConfiguration(config({ productionTargets: [target({ publishTargets: [] })] }), options).ok).toBe(false);
  });

  it("refuses a total quantity above 100 and accepts exactly 100", () => {
    const split = (a: number, b: number) => config({ productionTargets: [target({ quantity: a }), target({ contentType: "image", quantity: b })] });
    expect(validateStrategicConfiguration(split(60, 40), options).ok).toBe(true);
    const over = validateStrategicConfiguration(split(60, 41), options);
    expect(!over.ok && over.errors.join()).toMatch(/100/);
  });

  it("refuses a configuration that is not an object", () => {
    expect(validateStrategicConfiguration(null, options).ok).toBe(false);
    expect(validateStrategicConfiguration(config({ productionTargets: "x" }), options).ok).toBe(false);
  });
});

describe("strategicConfigurationOf", () => {
  it("reads the defaults when nothing is saved", () => {
    expect(strategicConfigurationOf(undefined)).toEqual({ cycleDurationDays: 7, observationDays: 30, productionTargets: [] });
  });

  it("reads a saved configuration as saved", () => {
    const saved = { cycleDurationDays: 14, observationDays: 7, productionTargets: [target()] };
    expect(strategicConfigurationOf(saved)).toEqual(saved);
  });
});

describe("configurationChangeWarnings", () => {
  const current = { cycleDurationDays: 7, observationDays: 30, productionTargets: [] };

  it("warns of nothing when only the Production targets change", () => {
    expect(configurationChangeWarnings(current, { ...current, productionTargets: [target()] })).toEqual([]);
  });

  it("warns about comparability when the Observation period changes", () => {
    expect(configurationChangeWarnings(current, { ...current, observationDays: 14 })).toEqual([COMPARABILITY_WARNING]);
  });

  it("warns about comparability and production frequency when the cycle duration changes", () => {
    expect(configurationChangeWarnings(current, { ...current, cycleDurationDays: 30 })).toEqual([COMPARABILITY_WARNING, PRODUCTION_FREQUENCY_WARNING]);
  });
});

describe("usableTargets", () => {
  it("keeps targets whose format and Publish targets still exist and reports what was ignored", () => {
    const targets = [target(), target({ contentType: "article" }), target({ contentType: "image", publishTargets: ["social:example", "gone:x"] })];
    const { usable, ignored } = usableTargets(targets, options);
    expect(usable).toEqual([target(), target({ contentType: "image", publishTargets: ["social:example"] })]);
    expect(ignored).toEqual([expect.stringContaining("article"), expect.stringContaining("gone:x")]);
  });

  it("drops a target whose Publish targets all disappeared", () => {
    expect(usableTargets([target({ publishTargets: ["gone:x"] })], options).usable).toEqual([]);
  });
});
