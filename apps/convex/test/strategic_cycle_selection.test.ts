import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import type { Doc, Id } from "../_generated/dataModel";
import { insertInstance } from "./instance_fixture";
import { installAnalyticsAdapter, POSTIZ_ANALYTICS } from "./analytics_fixture";
import { ADAPTER, DAY, FIRST_START, seedCycle, type SeedContent } from "./helpers/cycle_report.helpers";
import { markCycleChanged } from "../strategic_cycle_evaluation";
import { buildStrategicReviewRunFile } from "../strategic_review_jobs";

// Which cycles a Strategic Review evaluates and what its completion records on them (ADR-109): selection by the
// marker of change, first evaluations before re-evaluations, a quota of 5 that false alarms do not consume, a
// processing cap of 50, compare-and-clear at completion. Driven through Run Now, the tick and the Run completion.

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../jobs.ts": () => import("../jobs.js"),
  "../runs.ts": () => import("../runs.js"),
  "../strategic_reviews.ts": () => import("../strategic_reviews.js"),
  "../strategic_review_jobs.ts": () => import("../strategic_review_jobs.js"),
  "../strategic_cycle_history.ts": () => import("../strategic_cycle_history.js"),
};

const INSTANCE = "instance-selection";
const TEMPLATE = "example-strategy";
const OWNER = { name: "Owner", email: "owner@example.com", tokenIdentifier: "test|owner-sel", subject: "owner-sel" };
const NOW = Date.UTC(2031, 0, 1);
const SUCCESS = { status: "success" as const, summary: "Strategic Review received" };

type T = ReturnType<typeof convexTest>;
let t: T;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  t = convexTest(schema, modules);
  await installAnalyticsAdapter(t, POSTIZ_ANALYTICS);
  await t.run(async (ctx) => {
    await insertInstance(ctx, { jobId: "provisioning", status: "running", runtimeStatus: "linked", runtimeReady: true, createdAt: new Date(NOW).toISOString(), openclawId: INSTANCE, updatedAt: new Date(NOW).toISOString(), userId: OWNER.subject });
    await ctx.db.insert("projectAgents", { instanceId: INSTANCE, templateId: TEMPLATE, workspaceKey: "ws", openclawAgentName: "strategy", status: "active", mcpServerKeys: [], createdAt: NOW, updatedAt: NOW });
  });
});
afterEach(() => {
  vi.useRealTimers();
});

const cycle = (number: number, contents: SeedContent[], extra: Partial<Parameters<typeof seedCycle>[1]> = {}) => seedCycle(t, { instanceId: INSTANCE, ownerId: OWNER.subject, number, contents, ...extra });
const published = (decisionId: string, fate: SeedContent["fate"] = "observed"): SeedContent => ({ decisionId, fate });

const jobId = () =>
  t.run(async (ctx) =>
    (await ctx.db.query("jobs").collect()).find((job) => job.type === "strategic_review")?._id ??
    (await ctx.db.insert("jobs", { ownerId: OWNER.subject, instanceId: INSTANCE, templateId: TEMPLATE, type: "strategic_review", state: "active", config: {}, runtime: {}, unit: "daily", hour: 6, minute: 0, timezone: "UTC", nextRunAt: NOW + DAY, createdAt: NOW, updatedAt: NOW })),
  );

async function startReview(): Promise<Doc<"runs">> {
  const id = await jobId();
  await t.withIdentity(OWNER).mutation(api.jobs.runNow, { jobId: id });
  await t.mutation(internal.strategic_review_jobs.tick, {});
  const job = await t.run((ctx) => ctx.db.get(id));
  const runId = (job!.runtime as { inFlightRunId: Id<"runs"> }).inFlightRunId;
  await t.run((ctx) => ctx.db.patch(runId, { status: "running" }));
  return (await t.run((ctx) => ctx.db.get(runId)))!;
}
const release = () =>
  t.run(async (ctx) => {
    for (const run of await ctx.db.query("runs").collect()) if (run.status === "pending" || run.status === "running") await ctx.db.patch(run._id, { status: "cancelled" });
    for (const job of await ctx.db.query("jobs").collect()) await ctx.db.patch(job._id, { runtime: {} });
  });
const complete = (runId: Id<"runs">, envelope: unknown) => t.mutation(internal.runs.markCompleted, { runId, result: SUCCESS, strategicReviewEnvelope: envelope });
const base = { report: "Report", consolidatedMemory: "Memory", references: { recipeIds: [], publicationIds: [] } };
const findingOf = (c: { cycleId: Id<"strategicCycles"> }) => ({
  cycleId: c.cycleId, markdown: "What the cycle showed.",
  decisionAssessments: [
    { decisionId: "d1", verdict: "supported", justification: "Views at day 30." },
    { decisionId: "d2", verdict: "not_executed", justification: "Nothing was published." },
  ],
});
/** Completes a Run with a valid finding for each cycle of its report that is to be evaluated. */
const answer = (run: Doc<"runs">) => complete(run._id, { ...base, cycleFindings: run.strategicReview!.cycleReport.filter((c) => c.basis === "evaluated").map(findingOf) });
const evaluatedOf = (run: Doc<"runs">) => run.strategicReview!.cycleReport.filter((c) => c.basis === "evaluated").map((c) => c.number);
const cycleDoc = (id: Id<"strategicCycles">) => t.run((ctx) => ctx.db.get(id));
const both = [published("d1"), published("d2", "unpublished")];
/** A Late publication of the cycle's first content: its data, hence its digest, changes. */
const lateChange = (c: { missionIds: Id<"missions">[] }, day: number) =>
  t.run(async (ctx) => {
    const publishedAt = FIRST_START + day * DAY;
    await ctx.db.insert("publications", { missionId: c.missionIds[1]!, instanceId: INSTANCE, target: `late-${day}:example`, status: "published", publishedAt, createdAt: publishedAt, updatedAt: publishedAt } as never);
  });

describe("selection at Review start", () => {
  it("evaluates first evaluations strictly before re-evaluations, whatever their due", async () => {
    const olds = [];
    for (let n = 1; n <= 5; n++) olds.push(await cycle(n, both));
    await answer(await startReview());
    await release();
    // The five evaluated cycles change again, long ago; a sixth was never evaluated and changed only now.
    for (const [i, c] of olds.entries()) {
      await lateChange(c, 8 + i);
      await t.run((ctx) => markCycleChanged(ctx, c.cycleId, NOW - 100 * DAY));
    }
    const fresh = await cycle(6, both, { marked: false });
    await t.run((ctx) => markCycleChanged(ctx, fresh.cycleId, NOW - DAY));
    const run = await startReview();
    expect(evaluatedOf(run)).toEqual([1, 2, 3, 4, 6]);
  });

  it("retains at most 5 cycles per Run, oldest first, and loses none: the rest is evaluated by the next Review", async () => {
    for (let n = 1; n <= 7; n++) await cycle(n, both);
    const first = await startReview();
    expect(evaluatedOf(first)).toEqual([1, 2, 3, 4, 5]);
    await answer(first);
    await release();
    const second = await startReview();
    expect(evaluatedOf(second)).toEqual([6, 7]);
  });

  it("clears a false alarm without letting it take a place of the 5", async () => {
    const first = [];
    for (let n = 1; n <= 5; n++) first.push(await cycle(n, both));
    await answer(await startReview());
    await release();
    // Five alarms with nothing new behind them, then three real changes, all re-evaluations.
    for (const c of first) await t.run((ctx) => markCycleChanged(ctx, c.cycleId, NOW - 50 * DAY));
    const later = [];
    for (let n = 6; n <= 8; n++) later.push(await cycle(n, both));
    await answer(await startReview());
    await release();
    for (const [i, c] of later.entries()) {
      await lateChange(c, 20 + i);
      await t.run((ctx) => markCycleChanged(ctx, c.cycleId, NOW - DAY));
    }
    const run = await startReview();
    expect(evaluatedOf(run)).toEqual([6, 7, 8]);
    for (const c of first) expect((await cycleDoc(c.cycleId))!.evaluationDueAt).toBeUndefined();
  });

  it("examines at most 50 marked cycles per Run, each cleared alarm advancing the next Run", async () => {
    for (let n = 1; n <= 55; n++) {
      // No plan: nothing to evaluate, the marker is only cleared.
      const id = await t.run((ctx) => ctx.db.insert("strategicCycles", { ownerId: OWNER.subject, instanceId: INSTANCE, number: n, status: "closed", createdAt: 1, approvedAt: 2, startedAt: 3, expectedEndAt: 4, endedAt: 4, configuration: { cycleDurationDays: 7, observationDays: 30, productionTargets: [], timezone: "UTC" } }));
      await t.run((ctx) => markCycleChanged(ctx, id, NOW - (100 - n) * DAY));
    }
    const real = await cycle(56, both, { marked: false });
    await t.run((ctx) => markCycleChanged(ctx, real.cycleId, NOW - DAY));
    const first = await startReview();
    expect(evaluatedOf(first)).toEqual([]);
    await release();
    const second = await startReview();
    expect(evaluatedOf(second)).toEqual([56]);
  });

  it("treats a cycle evaluated long ago as evaluated: a re-evaluation, never a first one", async () => {
    const old = await cycle(1, both);
    await answer(await startReview());
    await release();
    expect((await cycleDoc(old.cycleId))!.evaluationRound).toBeUndefined();
    await lateChange(old, 9);
    await t.run((ctx) => markCycleChanged(ctx, old.cycleId, NOW - DAY));
    expect((await cycleDoc(old.cycleId))!.evaluationRound).toBe(1);
    const run = await startReview();
    expect(run.strategicReview!.cycleReport.map((c) => [c.number, c.basis])).toEqual([[1, "evaluated"]]);
  });

  it("keeps a future due an immature cycle needs: it is not evaluated, takes no place and its due only goes up", async () => {
    // Active, its day-30 reading still pending.
    const open = await cycle(1, [published("d1", "missed")], { start: NOW - 20 * DAY, status: "active" });
    await t.run((ctx) => markCycleChanged(ctx, open.cycleId, NOW - DAY));
    const run = await startReview();
    expect(evaluatedOf(run)).toEqual([]);
    const due = (await cycleDoc(open.cycleId))!.evaluationDueAt!;
    expect(due).toBeGreaterThan(NOW);
    // An intermediate reading never lowers it.
    await t.run((ctx) => markCycleChanged(ctx, open.cycleId, NOW));
    expect((await cycleDoc(open.cycleId))!.evaluationDueAt).toBe(due);
  });

  it("covers a missed observation, which brings no new reading, by the due computed at publication", async () => {
    const c = await cycle(1, [published("d1", "unpublished")], { marked: false });
    // Published late, once the cycle ended, with a reading to take at day 30 that never comes.
    const publishedAt = FIRST_START + 8 * DAY;
    await t.run(async (ctx) => {
      const publicationId = await ctx.db.insert("publications", { missionId: c.missionIds[0]!, instanceId: INSTANCE, target: "blog:example", status: "published", publishedAt, createdAt: publishedAt, updatedAt: publishedAt } as never);
      await ctx.db.insert("publicationAnalytics", { publicationId, postSeries: 0, instanceId: INSTANCE, adapter: ADAPTER, publisherAdapter: "postiz", publishedAt, delays: [], taken: 0, state: "waiting", nextAt: publishedAt, done: true, updatedAt: publishedAt });
      await markCycleChanged(ctx, c.cycleId, publishedAt + 32 * DAY + 1);
    });
    vi.setSystemTime(publishedAt + 32 * DAY);
    expect(evaluatedOf(await startReview())).toEqual([]);
    await release();
    vi.setSystemTime(publishedAt + 32 * DAY + 2);
    expect(evaluatedOf(await startReview())).toEqual([1]);
  });
});

describe("completion of a Review", () => {
  it("appends the evaluation to the cycle, clears its marker and keeps every earlier evaluation", async () => {
    const c = await cycle(1, both);
    const run = await startReview();
    await answer(run);
    const [review] = await t.run((ctx) => ctx.db.query("strategicReviews").collect());
    const doc = (await cycleDoc(c.cycleId))!;
    expect(doc.evaluations).toEqual([{ reviewId: review!._id, digest: run.strategicReview!.cycleReport[0]!.digest, asOf: NOW }]);
    expect(doc.evaluationDueAt).toBeUndefined();
    await release();
    await lateChange(c, 9);
    await t.run((ctx) => markCycleChanged(ctx, c.cycleId, NOW));
    const second = await startReview();
    await answer(second);
    expect((await cycleDoc(c.cycleId))!.evaluations).toHaveLength(2);
    const detail = await t.withIdentity(OWNER).query(api.strategic_cycle_history.detail, { cycleId: c.cycleId });
    expect(detail?.evaluation?.earlier).toHaveLength(1);
  });

  it("changes nothing when the Review fails", async () => {
    const c = await cycle(1, both);
    const run = await startReview();
    await complete(run._id, { ...base, cycleFindings: [] });
    expect((await t.run((ctx) => ctx.db.get(run._id)))!.errorMessage).toMatch(/missing Cycle #1/);
    const doc = (await cycleDoc(c.cycleId))!;
    expect(doc.evaluations).toBeUndefined();
    expect(doc.evaluationDueAt).toBeDefined();
  });

  it("keeps a change that happened during the Run: the marker is cleared only if it is not later than the Run's start", async () => {
    const c = await cycle(1, both);
    const run = await startReview();
    vi.setSystemTime(NOW + 1_000);
    await t.run((ctx) => markCycleChanged(ctx, c.cycleId, NOW + 1_000));
    await answer(run);
    const doc = (await cycleDoc(c.cycleId))!;
    expect(doc.evaluations).toHaveLength(1);
    expect(doc.evaluationDueAt).toBe(NOW + 1_000);
    expect(doc.evaluationRound).toBe(1);
  });
});

describe("the data of an empty or immature Cycle Report", () => {
  const fileOf = (run: Doc<"runs">) => buildStrategicReviewRunFile({ asOf: run.strategicReview!.asOf, cycleReport: run.strategicReview!.cycleReport, ...(run.strategicReview!.dataState ? { dataState: run.strategicReview!.dataState } : {}) });

  it("says there is no cycle data yet when no cycle has a Publication", async () => {
    await cycle(1, [published("d1", "unpublished")], { status: "active", start: NOW - 2 * DAY });
    const run = await startReview();
    expect(run.strategicReview!.dataState).toBe("no_cycle_data");
    expect(fileOf(run)).toMatch(/No cycle data yet/);
  });

  it("says there is no mature cycle yet when cycles have Publications but none is mature, and gives them as provisional", async () => {
    await cycle(1, [published("d1", "missed")], { start: NOW - 20 * DAY, status: "active" });
    const run = await startReview();
    expect(run.strategicReview!.dataState).toBe("no_mature_cycle");
    expect(run.strategicReview!.cycleReport.map((c) => c.basis)).toEqual(["provisional"]);
    const md = fileOf(run);
    expect(md).toMatch(/No mature cycle yet/);
    expect(md).toMatch(/never consolidate/i);
  });

  it("says neither when a cycle is evaluated", async () => {
    await cycle(1, both);
    const run = await startReview();
    expect(run.strategicReview!.dataState).toBeUndefined();
    expect(fileOf(run)).not.toMatch(/No cycle data yet|No mature cycle yet/);
  });
});
