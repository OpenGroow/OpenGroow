import { describe, expect, it } from "vitest";
import { cycleDayInstant, cycleEndAt, isCycleDay, localDateOf, nextLocalMidnight, renewalAt } from "./strategic-cycle.js";

const iso = (instant: number) => new Date(instant).toISOString();
const HOUR = 3_600_000;

describe("Strategic Cycle boundaries in local calendar days (ADR-108)", () => {
  it.each([
    ["UTC", "2030-03-04T10:00:00Z", "2030-03-05T00:00:00.000Z"],
    ["Europe/Paris", "2026-07-14T10:00:00Z", "2026-07-14T22:00:00.000Z"],
    // 23:30 local in New York is already the next day in UTC: midnight is the next local day's.
    ["America/New_York", "2026-01-16T04:30:00Z", "2026-01-16T05:00:00.000Z"],
    // Just after local midnight: the next midnight is a whole day later, never the one just passed.
    ["Pacific/Auckland", "2026-01-14T11:05:00Z", "2026-01-15T11:00:00.000Z"],
  ])("starts at the next local midnight in %s", (timezone, now, expected) => {
    expect(iso(nextLocalMidnight(Date.parse(now), timezone))).toBe(expected);
  });

  it("starts the next day when approved exactly at midnight", () => {
    expect(iso(nextLocalMidnight(Date.parse("2030-03-05T00:00:00Z"), "UTC"))).toBe("2030-03-06T00:00:00.000Z");
  });

  it("counts local days across a spring-forward change: a 7-day cycle lasts 7 calendar days, 167 hours", () => {
    const start = Date.parse("2026-03-23T23:00:00Z"); // Tuesday 2026-03-24 00:00 in Paris (UTC+1)
    const end = cycleEndAt(start, 7, "Europe/Paris");
    expect(iso(end)).toBe("2026-03-30T22:00:00.000Z"); // 2026-03-31 00:00 in Paris (UTC+2)
    expect((end - start) / HOUR).toBe(167);
  });

  it("counts local days across a fall-back change: 169 hours in New York", () => {
    const start = Date.parse("2026-10-27T04:00:00Z"); // 2026-10-27 00:00 EDT
    const end = cycleEndAt(start, 7, "America/New_York");
    expect(iso(end)).toBe("2026-11-03T05:00:00.000Z"); // 2026-11-03 00:00 EST
    expect((end - start) / HOUR).toBe(169);
  });

  it("ends a 30-day cycle in UTC thirty days later", () => {
    expect(iso(cycleEndAt(Date.parse("2030-12-15T00:00:00Z"), 30, "UTC"))).toBe("2031-01-14T00:00:00.000Z");
  });

  it("resolves a cycle day and local time into the planned publication time", () => {
    const start = Date.parse("2026-03-23T23:00:00Z"); // day 1 = 2026-03-24 in Paris
    expect(iso(cycleDayInstant(start, 1, "09:00", "Europe/Paris"))).toBe("2026-03-24T08:00:00.000Z");
    // Day 7 falls after the clock change: 09:00 is now UTC+2.
    expect(iso(cycleDayInstant(start, 7, "09:00", "Europe/Paris"))).toBe("2026-03-30T07:00:00.000Z");
  });

  it("gives the local date of an instant", () => {
    expect(localDateOf(Date.parse("2026-01-16T04:30:00Z"), "America/New_York")).toBe("2026-01-15");
    expect(localDateOf(Date.parse("2026-01-16T04:30:00Z"), "UTC")).toBe("2026-01-16");
  });

  it.each([
    [1, 7, true],
    [7, 7, true],
    [0, 7, false],
    [8, 7, false],
    [2.5, 7, false],
    ["3", 7, false],
  ])("accepts %s as a day of a %s-day cycle: %s", (day, duration, expected) => {
    expect(isCycleDay(day, duration)).toBe(expected);
  });

  it("prepares the next cycle two local days before the end: J−2 at local midnight", () => {
    expect(iso(renewalAt(Date.parse("2030-03-12T00:00:00Z"), "UTC"))).toBe("2030-03-10T00:00:00.000Z");
  });

  it("counts J−2 in local days across a clock change, not as 48 hours", () => {
    const end = Date.parse("2026-03-30T22:00:00Z"); // 2026-03-31 00:00 in Paris (UTC+2)
    expect(iso(renewalAt(end, "Europe/Paris"))).toBe("2026-03-28T23:00:00.000Z"); // 2026-03-29 00:00 in Paris (UTC+1)
    expect((end - renewalAt(end, "Europe/Paris")) / HOUR).toBe(47);
  });
});
