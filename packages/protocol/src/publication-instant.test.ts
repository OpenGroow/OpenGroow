import { describe, expect, it } from "vitest";
import { publicationInstant } from "./marketing-loop.js";

const iso = (day: string, time: string, timezone: string) => new Date(publicationInstant(day, time, timezone)).toISOString();

describe("publicationInstant (ADR-100)", () => {
  it.each([
    ["UTC", "2030-03-06", "09:00", "2030-03-06T09:00:00.000Z"],
    ["Europe/Paris", "2026-07-14", "09:00", "2026-07-14T07:00:00.000Z"],
    ["America/New_York", "2026-01-15", "09:00", "2026-01-15T14:00:00.000Z"],
    ["Pacific/Auckland", "2026-01-15", "00:15", "2026-01-14T11:15:00.000Z"],
  ])("is the day at the time in %s", (timezone, day, time, expected) => {
    expect(iso(day, time, timezone)).toBe(expected);
  });

  it.each([
    ["Europe/Paris", "2026-03-29", "02:30", "2026-03-29T01:30:00.000Z"], // 03:30 local
    ["America/New_York", "2026-03-08", "02:30", "2026-03-08T07:30:00.000Z"], // 03:30 local
  ])("moves a time skipped in %s forward", (timezone, day, time, expected) => {
    expect(iso(day, time, timezone)).toBe(expected);
  });

  it.each([
    ["Europe/Paris", "2026-10-25", "02:30", "2026-10-25T00:30:00.000Z"],
    ["America/New_York", "2026-11-01", "01:30", "2026-11-01T05:30:00.000Z"],
  ])("takes the first occurrence of a time repeated in %s", (timezone, day, time, expected) => {
    expect(iso(day, time, timezone)).toBe(expected);
  });
});
