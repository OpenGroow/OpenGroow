/** @vitest-environment edge-runtime */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LoopPhase } from "@opengroow/protocol/marketing-loop";
import { api, internal } from "../_generated/api";
import { completeReview, DAY, draftPlan, HOUR, INSTANCE, manualReview, MONDAY, NEXT_MONDAY, owner, cycleReview, setUpLoop, startPlanning, t, tearDownLoop } from "./helpers/planning_cycle.helpers";

// What each Loop phase accomplished, for the Marketing Loop page (ADR-097).

beforeEach(setUpLoop);
afterEach(tearDownLoop);

const outcomes = async () => (await owner().query(api.loop_outcomes.get, { instanceId: INSTANCE }))!;
const valuesOf = async (phase: LoopPhase) => Object.fromEntries((await outcomes()).metrics[phase].map((metric) => [metric.label, metric.value]));

describe("the outcomes of the loop", () => {
  it("starts empty, over the rolling last 30 days", async () => {
    const result = await outcomes();
    expect(result.window).toEqual({ from: Date.now() - 30 * DAY, days: 30 });
    expect(result.learn).toBeNull();
    expect(Object.values(result.metrics).flat().every((metric) => metric.value === 0)).toBe(true);
  });

  it("shows the Production targets of the strategic configuration", async () => {
    expect((await outcomes()).plan.targets).toEqual([{ format: "video", quantity: 3 }]);
    await owner().mutation(api.strategic_configuration.save, { instanceId: INSTANCE, cycleDurationDays: 7, observationDays: 30, productionTargets: [] });
    expect((await outcomes()).plan.targets).toEqual([]);
  });

  it("counts the Review and what waits for an approval", async () => {
    await completeReview(await cycleReview(), "# Memory\n\n- First Review, covering 2030-01-01 → 2030-01-31.\n- Short videos perform best. Twelve of them were read.\n- Tutorials bring clicks.");
    await startPlanning();
    await draftPlan();

    const result = await outcomes();
    expect(result.learn).toMatchObject({ reviewedAt: expect.any(Number), learnings: ["Short videos perform best.", "Tutorials bring clicks."] });
    expect(result.plan.period).toMatchObject({ status: "draft" });
    expect((await valuesOf("plan"))["Awaiting approval"]).toBeGreaterThan(0);
  });

  it("keeps the rolling 30 days whatever the Reviews, and learns from the Review of the latest cycle preparation", async () => {
    await completeReview(await cycleReview(), "- Cycle learning.");
    const openedAt = Date.now();
    // A Review of a preparation no longer opens a window: the indicators are always the last 30 days.
    expect((await outcomes()).window).toEqual({ from: openedAt - 30 * DAY, days: 30 });

    await completeReview(await manualReview(MONDAY + HOUR), "- Manual learning.");
    await t.mutation(internal.runs.markFailed, { runId: await cycleReview(NEXT_MONDAY), code: "runtime_error", message: "No answer." });
    const kept = await outcomes();
    expect(kept.window).toEqual({ from: Date.now() - 30 * DAY, days: 30 });
    expect(kept.learn).toEqual({ reviewedAt: openedAt, learnings: ["Cycle learning."] });
  });

  it("learns from the latest Review while only manual Reviews exist", async () => {
    await completeReview(await manualReview(MONDAY - HOUR), "- Manual learning.");

    const result = await outcomes();
    expect(result.window).toMatchObject({ days: 30 });
    expect(result.learn?.learnings).toEqual(["Manual learning."]);
  });

  it("counts what the last 30 days brought, and keeps the current states whatever their age", async () => {
    const source = (capturedAt: number, status: "ready" | "processing") =>
      t.run((ctx) =>
        ctx.db.insert("sources", {
          instanceId: INSTANCE, ownerId: "owner-cycle", templateId: "strategy-capable", sourceId: "s", label: "S", family: "social_video",
          status, origin: `https://example.com/${capturedAt}-${status}`, capturedAt, createdAt: capturedAt, marketing: {}, analysis: {},
          ...(status === "ready" ? { analyzedAt: capturedAt } : {}),
        } as never),
      );
    await source(Date.now(), "ready");
    await source(Date.now(), "processing");
    await completeReview(await cycleReview(), "- Learning.");
    await startPlanning();
    await draftPlan();
    await source(Date.now(), "ready");

    expect((await valuesOf("discover"))["New sources"]).toBe(3);
    expect((await valuesOf("discover"))).toMatchObject({ "Sources analyzed": 2, "Awaiting analysis": 1 });
    const planned = await valuesOf("plan");
    expect(planned).toMatchObject({ Planned: 1, "Not approved yet": 1, "Awaiting approval": 1 });

    // A later Review changes no window: what waits for an approval is still there.
    await completeReview(await cycleReview(NEXT_MONDAY), "- Learning.");
    expect(await valuesOf("plan")).toMatchObject({ "Awaiting approval": 1 });
    expect((await valuesOf("discover"))["Awaiting analysis"]).toBe(1);
  });

  it("dates analyses by when they ended, and says when the window holds undated ones", async () => {
    await completeReview(await cycleReview(), "- Learning.");
    const from = Date.now() - 30 * DAY;
    let origin = 0;
    const source = (status: "ready" | "failed", capturedAt: number, dates: { analyzedAt?: number; analysisFailedAt?: number }) =>
      t.run((ctx) =>
        ctx.db.insert("sources", {
          instanceId: INSTANCE, ownerId: "owner-cycle", templateId: "strategy-capable", sourceId: "s", label: "S", family: "social_video",
          status, origin: `https://example.com/${(origin += 1)}`, capturedAt, createdAt: capturedAt, marketing: {}, analysis: {}, ...dates,
        } as never),
      );
    // Collected before the window and concluded in it; an undated one from before the window proves nothing.
    await source("ready", from - DAY, { analyzedAt: from + 1 });
    await source("failed", from - DAY, { analysisFailedAt: from + 1 });
    await source("ready", from - DAY, {});
    const analyses = async () => (await outcomes()).metrics.discover.filter((metric) => metric.short !== "new" && metric.short !== "feeds");
    const complete = await analyses();
    expect(complete.map((metric) => [metric.label, metric.value, metric.partial])).toEqual([
      ["Sources analyzed", 1, undefined], ["Awaiting analysis", 0, undefined], ["Failed analyses", 1, undefined],
    ]);

    await source("ready", from + 1, {});
    await source("failed", from + 1, {});
    const partial = await analyses();
    expect(partial.map((metric) => [metric.value, metric.partial])).toEqual([[1, true], [0, undefined], [1, true]]);
  });

  it("keeps the recent analyses past the read cap", async () => {
    await completeReview(await cycleReview(), "- Learning.");
    const from = Date.now() - 30 * DAY;
    await t.run(async (ctx) => {
      const source = (index: number, status: "failed" | "processing", at: number) =>
        ctx.db.insert("sources", {
          instanceId: INSTANCE, ownerId: "owner-cycle", templateId: "strategy-capable", sourceId: "s", label: "S", family: "social_video",
          status, origin: `https://example.com/${status}-${index}`, capturedAt: at, createdAt: at, marketing: {}, analysis: {},
          ...(status === "failed" ? { analysisFailedAt: at } : {}),
        } as never);
      for (let index = 0; index < 1001; index++) {
        await source(index, "failed", from - DAY);
        await source(index, "processing", from - DAY);
      }
      await source(1001, "failed", from + 1);
      await source(1001, "processing", from + 1);
    });

    expect((await valuesOf("discover"))["Failed analyses"]).toBe(1);
    expect((await valuesOf("discover"))["New sources"]).toBe(2);
  });

  it("counts in Create the outputs approved in the last 30 days, published or not", async () => {
    await completeReview(await cycleReview(), "- Learning.");
    const from = Date.now() - 30 * DAY;
    const output = (status: "to_validate" | "approved" | "done", approvedAt: number | null) =>
      t.run(async (ctx) => {
        const missionId = await ctx.db.insert("missions", {
          instanceId: INSTANCE, ownerId: "owner-cycle", templateId: "producer-capable", type: "make_video", payload: {}, status, createdAt: from, updatedAt: from + 1,
        } as never);
        if (approvedAt !== null) {
          await ctx.db.insert("events", { instanceId: INSTANCE, eventId: `ReviewApproved:${missionId}`, type: "ReviewApproved", payload: {}, ts: approvedAt, createdAt: approvedAt });
        }
      });
    await output("approved", from + 1);
    await output("done", from + 1);
    // Approved before the window and published in it; published without a recorded approval; not approved yet.
    await output("done", from - DAY);
    await output("done", null);
    await output("to_validate", null);

    expect(await valuesOf("create")).toMatchObject({ Approved: 2, "To validate": 1 });
    expect((await outcomes()).create.byFormat).toEqual([{ label: "video", value: 2 }]);
  });

  it("is null for a Project the caller does not own", async () => {
    expect(await owner().query(api.loop_outcomes.get, { instanceId: "someone-else" })).toBeNull();
  });
});
