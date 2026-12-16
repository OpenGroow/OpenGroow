import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import type { Doc, Id } from "../_generated/dataModel";
import { insertInstance } from "./instance_fixture";
import { installAnalyticsAdapter, POSTIZ_ANALYTICS } from "./analytics_fixture";
import { ADAPTER, DAY, FIRST_START, seedCycle, type SeedContent } from "./helpers/cycle_report.helpers";
import { STRATEGIC_REVIEW_LIMITS } from "../strategic_review_rules";
import { REPORT_CONTENT_BUDGET } from "../strategic_cycle_report";
import { markCycleChanged } from "../strategic_cycle_evaluation";

// Cycle-based Strategic Intelligence (ADR-108, issue #429): the Cycle Report a Review Run is pinned to when it starts
// (evaluated, comparison and provisional cycles, eligibility by digest), and the findings its result must carry.
// Driven through Run Now, the Job tick and the Run completion, with the simulated clock.

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../jobs.ts": () => import("../jobs.js"),
  "../runs.ts": () => import("../runs.js"),
  "../strategic_reviews.ts": () => import("../strategic_reviews.js"),
  "../strategic_review_jobs.ts": () => import("../strategic_review_jobs.js"),
  "../strategic_cycle_history.ts": () => import("../strategic_cycle_history.js"),
};

const INSTANCE = "instance-cycle-report";
const TEMPLATE = "example-strategy";
const OWNER = { name: "Owner", email: "owner@example.com", tokenIdentifier: "test|owner-cr", subject: "owner-cr" };
// Long after every seeded cycle, so their observation windows are closed.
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
    await insertInstance(ctx, {
      jobId: "provisioning", status: "running", runtimeStatus: "linked", runtimeReady: true,
      createdAt: new Date(NOW).toISOString(), openclawId: INSTANCE, updatedAt: new Date(NOW).toISOString(), userId: OWNER.subject,
    });
    await ctx.db.insert("projectAgents", { instanceId: INSTANCE, templateId: TEMPLATE, workspaceKey: "ws", openclawAgentName: "strategy", status: "active", mcpServerKeys: [], createdAt: NOW, updatedAt: NOW });
  });
});
afterEach(() => {
  vi.useRealTimers();
});

const cycle = (number: number, contents: SeedContent[], extra: Partial<Parameters<typeof seedCycle>[1]> = {}) =>
  seedCycle(t, { instanceId: INSTANCE, ownerId: OWNER.subject, number, contents, ...extra });

const published = (decisionId: string, fate: SeedContent["fate"] = "observed"): SeedContent => ({ decisionId, fate });

const jobId = () =>
  t.run(async (ctx) =>
    (await ctx.db.query("jobs").collect()).find((job) => job.type === "strategic_review")?._id ??
    (await ctx.db.insert("jobs", {
      ownerId: OWNER.subject, instanceId: INSTANCE, templateId: TEMPLATE, type: "strategic_review", state: "active", config: {}, runtime: {},
      unit: "daily", hour: 6, minute: 0, timezone: "UTC", nextRunAt: NOW + DAY, createdAt: NOW, updatedAt: NOW,
    })),
  );

/** Starts a Review Run now (Run Now, then the tick), marks it running and returns it. */
async function startReview(): Promise<Doc<"runs">> {
  const id = await jobId();
  await t.withIdentity(OWNER).mutation(api.jobs.runNow, { jobId: id });
  await t.mutation(internal.strategic_review_jobs.tick, {});
  const job = await t.run((ctx) => ctx.db.get(id));
  const runId = (job!.runtime as { inFlightRunId: Id<"runs"> }).inFlightRunId;
  await t.run((ctx) => ctx.db.patch(runId, { status: "running" }));
  return (await t.run((ctx) => ctx.db.get(runId)))!;
}

const reportOf = (run: Doc<"runs">) =>
  (run.strategicReview?.cycleReport ?? []).map((c) => [c.number, c.basis]);

const complete = (runId: Id<"runs">, envelope: unknown) => t.mutation(internal.runs.markCompleted, { runId, result: SUCCESS, strategicReviewEnvelope: envelope });
const base = { report: "Report", consolidatedMemory: "Memory", references: { recipeIds: [], publicationIds: [] } };
const reviews = () => t.run((ctx) => ctx.db.query("strategicReviews").order("asc").collect());
const getRun = (id: Id<"runs">) => t.run((ctx) => ctx.db.get(id));

/** Ends whatever the Job has in flight without a result, so that the next Review can start. */
const release = () =>
  t.run(async (ctx) => {
    for (const run of await ctx.db.query("runs").collect()) if (run.status === "pending" || run.status === "running") await ctx.db.patch(run._id, { status: "cancelled" });
    for (const job of await ctx.db.query("jobs").collect()) await ctx.db.patch(job._id, { runtime: {} });
  });

/** A finding that is valid for a cycle of D1 (maintain), D2 (explore) and D3 (drop) with the given verdicts. */
const finding = (cycleId: Id<"strategicCycles">, verdicts: { d1: string; d2: string }) => ({
  cycleId, markdown: "What the cycle showed.",
  decisionAssessments: [
    { decisionId: "d1", verdict: verdicts.d1, justification: "Views at day 30." },
    { decisionId: "d2", verdict: verdicts.d2, justification: "Nothing was published." },
  ],
});

describe("the Cycle Report pinned when the Run starts", () => {
  it("evaluates a mature closed cycle, with its decisions and their funnel, and pins the instant", async () => {
    await cycle(1, [published("d1"), published("d1", "missed"), published("d2", "unpublished")]);
    const run = await startReview();
    expect(run.strategicReview).toMatchObject({ asOf: NOW });
    expect(reportOf(run)).toEqual([[1, "evaluated"]]);
    const [c] = run.strategicReview!.cycleReport;
    expect(c).toMatchObject({ mature: true, status: "closed", cycleDurationDays: 7, observationDays: 30, coverage: { measured: 1, published: 2 } });
    expect(c!.decisions.find((d) => d.id === "d1")).toMatchObject({ ref: "C1-d1", kind: "maintain", funnel: { planned: 2, created: 2, published: 2, measured: 1 } });
    expect(c!.decisions.find((d) => d.id === "d2")!.funnel).toMatchObject({ planned: 1, created: 1, published: 0, measured: 0 });
  });

  it("evaluates a mature cycle without any successful observation on its execution, and a cycle with no publication", async () => {
    await cycle(1, [published("d1", "unsupported")]);
    await cycle(2, [published("d1", "unpublished")]);
    expect(reportOf(await startReview())).toEqual([[1, "evaluated"], [2, "evaluated"]]);
  });

  it("leaves out cancelled cycles, cycles still preparing and cycles not yet mature, which are provisional", async () => {
    await cycle(1, [published("d1")], { status: "cancelled" });
    // Still inside its observation window: its day-30 reading is pending.
    await cycle(2, [published("d1", "missed")], { start: NOW - 20 * DAY, status: "active" });
    await t.run((ctx) => ctx.db.insert("strategicCycles", { ownerId: OWNER.subject, instanceId: INSTANCE, number: 3, status: "preparing", createdAt: 1, configuration: { cycleDurationDays: 7, observationDays: 30, productionTargets: [], timezone: "UTC" } }));
    expect(reportOf(await startReview())).toEqual([[2, "provisional"]]);
  });

  it("does not evaluate a cycle again while its data is unchanged, and compares to it", async () => {
    const first = await cycle(1, [published("d1")]);
    const run1 = await startReview();
    await complete(run1._id, { ...base, cycleFindings: [finding(first.cycleId, { d1: "supported", d2: "not_executed" })] });
    await cycle(2, [published("d1")]);
    const run2 = await startReview();
    expect(reportOf(run2)).toEqual([[2, "evaluated"], [1, "comparison"]]);
    const earlier = run2.strategicReview!.cycleReport.find((c) => c.basis === "comparison")!;
    expect(earlier.evaluation).toMatchObject({ markdown: "What the cycle showed." });
  });

  it("compares only to earlier cycles of the same series, at most three", async () => {
    const ids = [];
    for (let n = 1; n <= 5; n++) ids.push((await cycle(n, [published("d1")])).cycleId);
    const run1 = await startReview();
    await complete(run1._id, { ...base, cycleFindings: ids.map((id) => finding(id, { d1: "supported", d2: "not_executed" })) });
    await release();
    // A cycle of another series (14 days), evaluated by a second Review.
    const other = await cycle(6, [published("d1")], { cycleDurationDays: 14 });
    const run2 = await startReview();
    await complete(run2._id, { ...base, cycleFindings: [finding(other.cycleId, { d1: "supported", d2: "not_executed" })] });
    await release();
    await cycle(7, [published("d1")]);
    const run3 = await startReview();
    expect(reportOf(run3)).toEqual([[7, "evaluated"], [5, "comparison"], [4, "comparison"], [3, "comparison"]]);
  });

  it("evaluates a cycle again when a Late publication changes its data, not before", async () => {
    const first = await cycle(1, [published("d1"), published("d1", "unpublished")]);
    const run1 = await startReview();
    await complete(run1._id, { ...base, cycleFindings: [finding(first.cycleId, { d1: "supported", d2: "not_executed" })] });
    const unchanged = await startReview();
    expect(reportOf(unchanged)).toEqual([]);
    await release();
    // The second content is published late, and the reading of its day 30 is missed.
    await t.run(async (ctx) => {
      const publishedAt = FIRST_START + 8 * DAY;
      const publicationId = await ctx.db.insert("publications", { missionId: first.missionIds[1]!, instanceId: INSTANCE, target: "blog:example", status: "published", publishedAt, createdAt: publishedAt, updatedAt: publishedAt } as never);
      await ctx.db.insert("publicationAnalytics", { publicationId, postSeries: 0, instanceId: INSTANCE, adapter: ADAPTER, publisherAdapter: "postiz", publishedAt, delays: [], taken: 0, state: "waiting", nextAt: publishedAt, done: true, updatedAt: publishedAt });
      await markCycleChanged(ctx, first.cycleId, publishedAt + 32 * DAY + 1);
    });
    expect(reportOf(await startReview())).toEqual([[1, "evaluated"]]);
  });

  it("the Run carries the Report as of its start: a Publication made afterwards is not in it", async () => {
    const first = await cycle(1, [published("d1")]);
    const run = await startReview();
    await t.run(async (ctx) => {
      const publishedAt = FIRST_START + 9 * DAY;
      await ctx.db.insert("publications", { missionId: first.missionIds[0]!, instanceId: INSTANCE, target: "other:example", status: "published", publishedAt, createdAt: publishedAt, updatedAt: publishedAt } as never);
    });
    const inputs = await t.query(internal.strategic_review_jobs.loadDispatchInputs, { runId: run._id });
    expect(inputs?.pins.cycleReport).toEqual(run.strategicReview!.cycleReport);
    expect(inputs?.pins.asOf).toBe(NOW);
  });
});

describe("the work one Run start does", () => {
  it("stops taking cycles at its content budget and leaves the others marked for a later Run", async () => {
    const contents = Array.from({ length: REPORT_CONTENT_BUDGET / 2 }, () => published("d1", "unpublished"));
    const ids: Id<"strategicCycles">[] = [];
    for (let n = 1; n <= 3; n++) ids.push((await cycle(n, contents)).cycleId);

    expect(reportOf(await startReview())).toEqual([[1, "evaluated"], [2, "evaluated"]]);
    expect((await t.run((ctx) => ctx.db.get(ids[2]!)))!.evaluationDueAt).toBeDefined();
  });
});

describe("the findings a Review result must carry", () => {
  /** One evaluated cycle: d1 published and measured, d2 never published, d3 dropped. */
  async function evaluatedCycle() {
    const c = await cycle(1, [published("d1"), published("d2", "unpublished")]);
    return { ...c, run: await startReview() };
  }
  const fails = async (runId: Id<"runs">, envelope: unknown, reason: RegExp) => {
    await complete(runId, envelope);
    expect((await getRun(runId))!.errorMessage).toMatch(reason);
    expect(await reviews()).toHaveLength(0);
  };

  it("stores the findings, the inputs with their digests and keeps the Report's cycle", async () => {
    const { cycleId, run } = await evaluatedCycle();
    await complete(run._id, { ...base, cycleFindings: [finding(cycleId, { d1: "supported", d2: "not_executed" })] });
    const [review] = await reviews();
    expect(review).toMatchObject({
      cycleInputs: [{ cycleId, basis: "evaluated", digest: run.strategicReview!.cycleReport[0]!.digest }],
      cycleFindings: [{ cycleId, digest: run.strategicReview!.cycleReport[0]!.digest, markdown: "What the cycle showed.", decisionAssessments: [{ decisionId: "d1", verdict: "supported" }, { decisionId: "d2", verdict: "not_executed" }] }],
    });
  });

  it("is invalid without cycleFindings, or without a finding for each evaluated cycle", async () => {
    const { cycleId, run } = await evaluatedCycle();
    await fails(run._id, base, /cycleFindings must be a list/);
    const retry = (await t.run((ctx) => ctx.db.query("runs").order("desc").first()))!;
    expect(retry).toMatchObject({ status: "pending", resumedFromRunId: run._id });
    await t.run((ctx) => ctx.db.patch(retry._id, { status: "running" }));
    await fails(retry._id, { ...base, cycleFindings: [] }, /missing Cycle #1/);
    expect(cycleId).toBeDefined();
  });

  it("is invalid when a decision is not assessed", async () => {
    const { cycleId, run } = await evaluatedCycle();
    const one = { cycleId, markdown: "m", decisionAssessments: [{ decisionId: "d1", verdict: "supported", justification: "j" }] };
    await fails(run._id, { ...base, cycleFindings: [one] }, /missing C1-d2/);
  });

  it("refuses an assessment of a drop, a double assessment, an unknown verdict and an empty justification", async () => {
    const cases: [Record<string, unknown>[], RegExp][] = [
      [[{ decisionId: "d3", verdict: "inconclusive", justification: "j" }], /not a decision to assess/],
      [[{ decisionId: "d1", verdict: "supported", justification: "j" }, { decisionId: "d1", verdict: "supported", justification: "j" }], /assessed twice/],
      [[{ decisionId: "d1", verdict: "great", justification: "j" }], /verdict of C1-d1 must be one of/],
      [[{ decisionId: "d1", verdict: "supported", justification: "  " }], /needs a justification/],
    ];
    for (const [assessments, reason] of cases) {
      const { cycleId, run } = await evaluatedCycle();
      await fails(run._id, { ...base, cycleFindings: [{ cycleId, markdown: "m", decisionAssessments: assessments }] }, reason);
      await release();
      await t.run(async (ctx) => {
        for (const c of await ctx.db.query("strategicCycles").collect()) await ctx.db.patch(c._id, { status: "cancelled" });
      });
    }
  });

  it("imposes not_executed with its own justification when none of the decision's contents was published", async () => {
    const { cycleId, run } = await evaluatedCycle();
    // The Agent contradicts the facts, in verdict and in words: neither is kept.
    const lying = finding(cycleId, { d1: "supported", d2: "contradicted" });
    lying.decisionAssessments[1]!.justification = "Carousels performed badly.";
    await complete(run._id, { ...base, cycleFindings: [lying] });
    const [review] = await reviews();
    const [kept, imposed] = review!.cycleFindings[0]!.decisionAssessments;
    expect(kept).toEqual({ decisionId: "d1", verdict: "supported", justification: "Views at day 30." });
    expect(imposed).toMatchObject({ decisionId: "d2", verdict: "not_executed" });
    expect(imposed!.justification).toMatch(/none of its contents was published/);
    expect(imposed!.justification).not.toMatch(/performed badly/);
  });

  it("refuses supported and contradicted without a mature observation", async () => {
    await cycle(1, [published("d1", "missed"), published("d2", "unpublished")]);
    const run = await startReview();
    const cycleId = run.strategicReview!.cycleReport[0]!.cycleId;
    await fails(run._id, { ...base, cycleFindings: [finding(cycleId, { d1: "contradicted", d2: "not_executed" })] }, /C1-d1 has no mature observation, so it cannot be contradicted/);
  });

  it("refuses a finding for a cycle that is not to be evaluated, or too long", async () => {
    const { cycleId, run } = await evaluatedCycle();
    const good = finding(cycleId, { d1: "supported", d2: "not_executed" });
    await fails(run._id, { ...base, cycleFindings: [good, { ...good, cycleId: "elsewhere" }] }, /not one of the cycles to evaluate/);
    const retry = (await t.run((ctx) => ctx.db.query("runs").order("desc").first()))!;
    await t.run((ctx) => ctx.db.patch(retry._id, { status: "running" }));
    await fails(retry._id, { ...base, cycleFindings: [{ ...good, markdown: "a".repeat(STRATEGIC_REVIEW_LIMITS.findingChars + 1) }] }, /findings are over/);
  });

  it("keeps earlier evaluations, and the latest one is the one a cycle shows", async () => {
    const { cycleId, run } = await evaluatedCycle();
    await complete(run._id, { ...base, cycleFindings: [{ ...finding(cycleId, { d1: "supported", d2: "not_executed" }), markdown: "First reading" }] });
    // Its data changes (a Late publication), the cycle is evaluated again by a second Review.
    await t.run(async (ctx) => {
      const mission = (await ctx.db.query("missions").collect()).find((m) => m.strategicCycleId === cycleId && m.plannedContentId !== undefined)!;
      const publishedAt = FIRST_START + 5 * DAY;
      await ctx.db.insert("publications", { missionId: mission._id, instanceId: INSTANCE, target: "late:example", status: "published", publishedAt, createdAt: publishedAt, updatedAt: publishedAt } as never);
      await markCycleChanged(ctx, cycleId, NOW);
    });
    const second = await startReview();
    expect(reportOf(second)).toEqual([[1, "evaluated"]]);
    await complete(second._id, { ...base, cycleFindings: [{ ...finding(cycleId, { d1: "inconclusive", d2: "not_executed" }), markdown: "Second reading" }] });
    const all = await reviews();
    expect(all.map((r) => r.cycleFindings[0]?.markdown)).toEqual(["First reading", "Second reading"]);
    const detail = await t.withIdentity(OWNER).query(api.strategic_cycle_history.detail, { cycleId });
    expect(detail?.evaluation).toMatchObject({ latest: { reviewId: all[1]!._id, markdown: "Second reading" }, earlier: [{ reviewId: all[0]!._id }] });
  });
});
