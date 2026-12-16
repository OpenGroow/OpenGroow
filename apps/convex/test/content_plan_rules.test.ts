import { describe, expect, it } from "vitest";
import { CONTENT_PLAN_LIMITS, parseContentPlanEnvelope } from "../content_plan_rules";
import { D1 } from "./helpers/decisions.helpers";

// Issue #176, #416: the shape and limits of what a Content Planning Run returns, in cycle days (ADR-086, ADR-108),
// without any database.

const PERIOD = { cycleDurationDays: 7 };
const item = (over: Record<string, unknown> = {}) => ({
  missionType: "make_video", recipeId: "recipe-1", title: "A title", brief: "A brief", cycleDay: 2, plannedTime: "09:00", decision: "d1", rationale: "Why", ...over,
});
const envelope = (over: Record<string, unknown> = {}) => ({ rationale: "Plan", decisions: [D1], items: [item()], ...over });

describe("parseContentPlanEnvelope", () => {
  it("accepts a well-formed result and an empty items list", () => {
    expect(parseContentPlanEnvelope(envelope(), PERIOD)).toMatchObject({ ok: true, value: { rationale: "Plan", decisions: [D1], items: [{ title: "A title", decision: "d1" }] } });
    expect(parseContentPlanEnvelope(envelope({ decisions: [], items: [] }), PERIOD)).toMatchObject({ ok: true, value: { items: [] } });
  });

  it("rejects what is not an object, or lacks a rationale or items", () => {
    expect(parseContentPlanEnvelope("x", PERIOD)).toMatchObject({ ok: false });
    expect(parseContentPlanEnvelope(envelope({ rationale: " " }), PERIOD)).toMatchObject({ ok: false, errors: [expect.stringContaining("rationale")] });
    expect(parseContentPlanEnvelope({ rationale: "r", decisions: [] }, PERIOD)).toMatchObject({ ok: false, errors: [expect.stringContaining("items")] });
  });

  it("names every faulty item with its position", () => {
    const result = parseContentPlanEnvelope(
      envelope({ items: [item(), item({ title: "" }), item({ decision: "d9" }), item({ cycleDay: 8 }), item({ cycleDay: "2030-03-06" })] }),
      PERIOD,
    );
    expect(result.ok).toBe(false);
    const errors = (result as { errors: string[] }).errors;
    expect(errors).toHaveLength(4);
    expect(errors[0]).toMatch(/items\[1\].*title/);
    expect(errors[1]).toMatch(/items\[2\].*decision/);
    expect(errors[2]).toBe("items[3]: cycleDay must be a day of the cycle, from 1 to 7.");
    expect(errors[3]).toBe("items[4]: cycleDay must be a day of the cycle, from 1 to 7.");
  });

  it("refuses a date where a cycle day is expected: the cycle has no dates before approval", () => {
    const { cycleDay: _left, ...undated } = item();
    expect(parseContentPlanEnvelope(envelope({ items: [{ ...undated, plannedAt: "2030-03-06" }] }), PERIOD)).toMatchObject({
      ok: false, errors: ["items[0]: cycleDay must be a day of the cycle, from 1 to 7."],
    });
    expect(parseContentPlanEnvelope(envelope({ items: [item({ cycleDay: 1 }), item({ cycleDay: 7 })] }), PERIOD)).toMatchObject({
      ok: true, value: { items: [{ cycleDay: 1 }, { cycleDay: 7 }] },
    });
  });

  it("refuses an item without a time: no content silently falls on a fallback time", () => {
    const { plannedTime: _left, ...untimed } = item();
    expect(parseContentPlanEnvelope(envelope({ items: [untimed] }), PERIOD)).toMatchObject({
      ok: false, errors: [expect.stringMatching(/items\[0\]: plannedTime is required/)],
    });
  });

  it("takes the time the Agent chose, and refuses one not written HH:MM", () => {
    expect(parseContentPlanEnvelope(envelope({ items: [item({ plannedTime: "18:30" }), item()] }), PERIOD)).toMatchObject({
      ok: true, value: { items: [{ plannedTime: "18:30" }, { title: "A title" }] },
    });
    expect(parseContentPlanEnvelope(envelope({ items: [item({ plannedTime: "6pm" })] }), PERIOD)).toMatchObject({
      ok: false, errors: [expect.stringContaining("plannedTime")],
    });
  });

  it("enforces the size limits and the item ceiling", () => {
    const over = (n: number) => "a".repeat(n + 1);
    const errors = (raw: unknown) => (parseContentPlanEnvelope(raw, PERIOD) as { errors: string[] }).errors;
    expect(errors(envelope({ rationale: over(CONTENT_PLAN_LIMITS.rationaleChars) }))[0]).toMatch(/rationale/);
    expect(errors(envelope({ items: [item({ brief: over(CONTENT_PLAN_LIMITS.briefChars) })] }))[0]).toMatch(/brief/);
    expect(errors(envelope({ items: [item({ rationale: over(CONTENT_PLAN_LIMITS.itemRationaleChars) })] }))[0]).toMatch(/rationale/);
    expect(errors(envelope({ items: [item({ title: over(CONTENT_PLAN_LIMITS.titleChars) })] }))[0]).toMatch(/title/);
    expect(errors(envelope({ items: Array.from({ length: CONTENT_PLAN_LIMITS.items + 1 }, () => item()) }))[0]).toMatch(/100/);
  });

  it("ignores any status, project, date or publish target the Agent adds", () => {
    const parsed = parseContentPlanEnvelope(envelope({ status: "approved", instanceId: "x", items: [item({ publishTargets: ["a:b"], status: "approved" })] }), PERIOD);
    expect(parsed).toMatchObject({ ok: true });
    expect(JSON.stringify(parsed)).not.toMatch(/approved|publishTargets|instanceId/);
  });
});
