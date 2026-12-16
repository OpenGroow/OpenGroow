import { describe, expect, it } from "vitest";
import { isIsoDate, utcDateOf } from "./content-planning-pins";

describe("UTC dates", () => {
  it("writes the UTC day of an instant", () => {
    expect(utcDateOf(Date.UTC(2030, 2, 4, 23, 59))).toBe("2030-03-04");
  });

  it.each([["2030-02-28", true], ["2030-02-30", false], ["2030-2-28", false]])("accepts %s as a date: %s", (value, expected) => {
    expect(isIsoDate(value)).toBe(expected);
  });
});
