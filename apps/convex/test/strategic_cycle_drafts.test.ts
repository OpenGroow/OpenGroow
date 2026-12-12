import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { buildContentPlanningRunFile } from "../content_planning_dispatch";
import {
  INSTANCE,
  MONDAY,
  approve,
  contentPlanningRuns,
  cycles,
  draftPlan,
  owner,
  pauseReview,
  prepareCycle,
  setUpLoop,
  t,
  tearDownLoop,
} from "./helpers/planning_cycle.helpers";

// The draft lifecycle of a Strategic Cycle's preparation (ADR-108, issue #418): Reject and Regenerate, each with an
// optional User note for the next Content Planning Run of the same preparation, and stale drafts.

const plans = () => t.run(async (ctx) => (await ctx.db.query("contentPlans").collect()).sort((a, b) => a.createdAt - b.createdAt));
const rejectPlan = (planId: Id<"contentPlans">, note?: string) =>
  owner().mutation(api.content_plan_decision.reject, { planId, ...(note !== undefined ? { note } : {}) });

const regenerate = (planId: Id<"contentPlans">, note?: string) =>
  owner().mutation(api.strategic_cycles.regenerate, { planId, ...(note !== undefined ? { note } : {}) });
const configure = (cycleDurationDays: number, quantity = 3) =>
  owner().mutation(api.strategic_configuration.save, {
    instanceId: INSTANCE, cycleDurationDays, observationDays: 30, productionTargets: [{ contentType: "video", quantity, publishTargets: ["blog:example"] }],
  });

beforeEach(setUpLoop);
afterEach(tearDownLoop);

describe("rejecting a draft", () => {
  it("keeps the cycle preparing without a draft and stores the User note on the rejected draft", async () => {
    await prepareCycle();
    const plan = await draftPlan();
    expect(await rejectPlan(plan._id, "  Fewer videos, more tutorials.  ")).toEqual({ ok: true });
    expect((await plans())[0]).toMatchObject({ status: "rejected", userNote: "Fewer videos, more tutorials." });
    expect((await cycles())[0]!.status).toBe("preparing");
  });

  it("generates nothing automatically: no tick plans a new draft for the cycle", async () => {
    await pauseReview();
    await prepareCycle();
    await rejectPlan((await draftPlan())._id);
    vi.setSystemTime(MONDAY + 60_000);
    await t.mutation(internal.strategic_review_jobs.tick, {});
    await t.mutation(internal.content_planning_jobs.tick, {});
    await t.mutation(internal.strategic_cycles.tick, {});
    expect(await contentPlanningRuns()).toHaveLength(1);
  });

  it("lets the user prepare the cycle again explicitly", async () => {
    await prepareCycle();
    await rejectPlan((await draftPlan())._id);
    await prepareCycle();
    const runs = await contentPlanningRuns();
    expect(runs).toHaveLength(2);
    expect(runs[1]!.contentPlanning!.strategicCycleId).toBe((await cycles())[0]!._id);
  });

  it("refuses a note that is too long", async () => {
    await prepareCycle();
    const plan = await draftPlan();
    await expect(rejectPlan(plan._id, "x".repeat(2001))).rejects.toThrow(/2000 characters/);
    expect((await plans())[0]!.status).toBe("draft");
  });
});

describe("regenerating a draft", () => {
  it("supersedes the draft, keeps its User note and plans the cycle again", async () => {
    await prepareCycle();
    const plan = await draftPlan();
    await regenerate(plan._id, "Try a tutorial.");
    await t.mutation(internal.content_planning_jobs.tick, {});

    expect((await plans())[0]).toMatchObject({ status: "superseded", userNote: "Try a tutorial." });
    const runs = await contentPlanningRuns();
    expect(runs).toHaveLength(2);
    expect(runs[1]!.contentPlanning!.strategicCycleId).toBe((await cycles())[0]!._id);
    expect((await cycles())[0]!.status).toBe("preparing");
  });

  it("never starts production from a superseded draft", async () => {
    await prepareCycle();
    const plan = await draftPlan();
    await regenerate(plan._id);
    expect(await approve(plan._id)).toMatchObject({ ok: false, reason: "not_draft" });
    const contents = await t.run((ctx) => ctx.db.query("plannedContents").collect());
    expect(contents.map((content) => [content.status, content.production])).toEqual([["rejected", undefined]]);
  });

  it("refreshes the Configuration snapshot of the cycle, and the new Run plans with it", async () => {
    await prepareCycle();
    const plan = await draftPlan();
    await configure(14, 5);
    await regenerate(plan._id);
    await t.mutation(internal.content_planning_jobs.tick, {});

    expect((await cycles())[0]!.configuration).toMatchObject({ cycleDurationDays: 14, productionTargets: [{ contentType: "video", quantity: 5 }] });
    expect((await contentPlanningRuns())[1]!.contentPlanning!.targets).toEqual([{ contentType: "video", target: 5, publishTargets: ["blog:example"] }]);
  });

  it("is refused for a plan that is no longer a draft", async () => {
    await prepareCycle();
    const plan = await draftPlan();
    await approve(plan._id);
    await expect(regenerate(plan._id)).rejects.toThrow(/only a draft/i);
    expect(await contentPlanningRuns()).toHaveLength(1);
  });
});

describe("a stale draft", () => {
  const STALE = /The strategic configuration changed since this draft was planned: cycle duration 7 → 14 days\. Regenerate the draft/;
  const current = () => owner().query(api.content_plan_review.current, { instanceId: INSTANCE });

  it("is refused at approval with a readable reason when the configuration changed after the draft", async () => {
    await prepareCycle();
    const plan = await draftPlan();
    await configure(14);
    const result = await approve(plan._id);
    expect(result).toMatchObject({ ok: false, reason: "stale" });
    expect((result as { message: string }).message).toMatch(STALE);
    expect((await cycles())[0]!.status).toBe("preparing");
    expect((await plans())[0]!.status).toBe("draft");
  });

  it("is stale when the configuration changed while its Run was in flight", async () => {
    await prepareCycle();
    await configure(7, 2);
    const plan = await draftPlan();
    const result = await approve(plan._id);
    expect(result).toMatchObject({ ok: false, reason: "stale" });
    expect((result as { message: string }).message).toContain("production targets");
  });

  it("is not stale when the configuration was saved again unchanged", async () => {
    await prepareCycle();
    const plan = await draftPlan();
    await configure(7);
    expect(await approve(plan._id)).toEqual({ ok: true });
  });

  it("is shown as stale, with the reason, on the Content Plans page", async () => {
    await prepareCycle();
    await draftPlan();
    expect((await current())!.stale).toBeNull();
    await configure(14);
    expect((await current())!.stale).toMatch(STALE);
  });

  it("can be approved once regenerated with the current configuration", async () => {
    await prepareCycle();
    const plan = await draftPlan();
    await configure(14);
    await regenerate(plan._id);
    await t.mutation(internal.content_planning_jobs.tick, {});
    expect(await approve((await draftPlan())._id)).toEqual({ ok: true });
    expect((await cycles())[0]!.configuration.cycleDurationDays).toBe(14);
  });

  it("is not produced by an explicit preparation after a Reject: it plans with the current configuration", async () => {
    await prepareCycle();
    await rejectPlan((await draftPlan())._id);
    await configure(14);
    await prepareCycle();
    expect(await approve((await draftPlan())._id)).toEqual({ ok: true });
  });
});

describe("User notes in the next planning", () => {
  const inputsOfLatestRun = async () => {
    const runs = await contentPlanningRuns();
    return (await t.query(internal.content_planning_dispatch.loadDispatchInputs, { runId: runs[runs.length - 1]!._id }))!;
  };

  it("gives the next Run of the same preparation the notes of its earlier drafts, oldest first", async () => {
    await prepareCycle();
    await rejectPlan((await draftPlan())._id, "No more reaction videos.");
    await prepareCycle();
    await regenerate((await draftPlan())._id, "Publish in the morning.");
    await t.mutation(internal.content_planning_jobs.tick, {});

    const { cycle } = await inputsOfLatestRun();
    expect(cycle.userNotes).toEqual([
      { draft: "rejected", note: "No more reaction videos." },
      { draft: "regenerated", note: "Publish in the morning." },
    ]);
    const md = buildContentPlanningRunFile(cycle);
    expect(md).toContain("## User notes");
    expect(md).toContain("- On a rejected draft: No more reaction videos.");
    expect(md).toContain("- On a regenerated draft: Publish in the morning.");
  });

  it("gives a first Run no notes, and leaves drafts without a note out", async () => {
    await prepareCycle();
    expect((await inputsOfLatestRun()).cycle.userNotes).toEqual([]);
    expect(buildContentPlanningRunFile((await inputsOfLatestRun()).cycle)).not.toContain("User notes");
    await rejectPlan((await draftPlan())._id);
    await prepareCycle();
    expect((await inputsOfLatestRun()).cycle.userNotes).toEqual([]);
  });

  it("never gives the notes of one preparation to the next cycle's", async () => {
    await prepareCycle();
    await rejectPlan((await draftPlan())._id, "Cycle 1 only.");
    await prepareCycle();
    await approve((await draftPlan())._id);
    vi.setSystemTime(Date.now() + 2 * 86_400_000);
    await prepareCycle();
    const { cycle } = await inputsOfLatestRun();
    expect(cycle.cycleNumber).toBe(2);
    expect(cycle.userNotes).toEqual([]);
  });
});

describe("history of Content Plans", () => {
  it("lists a superseded draft with its status, after the Regenerate that replaced it", async () => {
    await prepareCycle();
    const plan = await draftPlan();
    await regenerate(plan._id);
    const history = await owner().query(api.content_plan_review.history, { instanceId: INSTANCE });
    expect(history.map((entry) => [entry._id, entry.status])).toEqual([[plan._id, "superseded"]]);
  });
});
