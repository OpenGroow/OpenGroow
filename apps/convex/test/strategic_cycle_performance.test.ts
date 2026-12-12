import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api } from "../_generated/api";
import schema from "../schema";
import type { Id } from "../_generated/dataModel";
import { insertInstance } from "./instance_fixture";
import { installAnalyticsAdapter, POSTIZ_ANALYTICS } from "./analytics_fixture";

// Cycle performance, trends and comparison (ADR-108, PRD strategic-cycles §9, issue #427): derived on read from the
// cycle's published Publications and their readings, by adapter, channel, metric and Recipe, never summed across
// channels, never zero when missing. Rows are seeded directly: how readings are taken is issue #425's.

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../strategic_cycle_performance.ts": () => import("../strategic_cycle_performance.js"),
};

const INSTANCE = "openclaw-performance";
const OWNER = { name: "Owner", email: "o@example.com", tokenIdentifier: "test|performance", subject: "performance-owner" };
const STRANGER = { name: "Other", email: "x@example.com", tokenIdentifier: "test|stranger", subject: "stranger" };
const DAY = 86_400_000;
const START = Date.UTC(2030, 0, 1);
const ADAPTER = POSTIZ_ANALYTICS.id;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START + 200 * DAY);
});
afterEach(() => {
  vi.useRealTimers();
});

async function seed() {
  const t = convexTest(schema, modules);
  await installAnalyticsAdapter(t, POSTIZ_ANALYTICS);
  await t.run((ctx) => {
    const now = new Date().toISOString();
    return insertInstance(ctx, { jobId: "job-performance", status: "running", createdAt: now, openclawId: INSTANCE, updatedAt: now, userId: OWNER.subject });
  });
  const recipes = await t.run(async (ctx) => ({
    a: await ctx.db.insert("productionRecipes", { instanceId: INSTANCE, templateId: "t", missionType: "x", name: "Recipe A", description: "d" }),
    b: await ctx.db.insert("productionRecipes", { instanceId: INSTANCE, templateId: "t", missionType: "x", name: "Recipe B", description: "d" }),
  }));
  let number = 0;

  /** A cycle starting at `start` (a day offset from START), with its Configuration series. */
  const cycle = async (opts: { duration?: number; observation?: number; status?: "active" | "closed" | "cancelled"; start?: number } = {}) => {
    const duration = opts.duration ?? 7;
    const start = START + (opts.start ?? 0) * DAY;
    number += 1;
    return await t.run(async (ctx) =>
      ctx.db.insert("strategicCycles", {
        ownerId: OWNER.subject, instanceId: INSTANCE, number, status: (opts.status ?? "closed") as never, createdAt: 1, approvedAt: 2, startedAt: start,
        expectedEndAt: start + duration * DAY, endedAt: start + duration * DAY,
        configuration: { cycleDurationDays: duration, observationDays: opts.observation ?? 14, productionTargets: [], timezone: "UTC" },
      }),
    );
  };

  /** A published Publication of the cycle, read by the stub adapter: `readings` maps an age in days to the metrics read then. */
  const publish = async (
    cycleId: Id<"strategicCycles">,
    opts: { channel?: string; recipe?: "a" | "b" | null; readings?: Record<number, Record<string, number>>; adapter?: string | null; at?: number } = {},
  ) =>
    await t.run(async (ctx) => {
      const cycleDoc = (await ctx.db.get(cycleId))!;
      const publishedAt = (cycleDoc.startedAt ?? START) + (opts.at ?? 1) * DAY;
      const recipe = opts.recipe === undefined ? "a" : opts.recipe;
      const missionId = await ctx.db.insert("missions", {
        ownerId: OWNER.subject, instanceId: INSTANCE, templateId: "t", type: "x", status: "done", payload: {}, strategicCycleId: cycleId, createdAt: 1, updatedAt: 1,
        ...(recipe ? { recipeSnapshot: { recipeId: recipes[recipe], recipeName: recipe === "a" ? "Recipe A" : "Recipe B", version: 1, instructions: "i", constraints: [] } } : {}),
      } as never);
      const publicationId = await ctx.db.insert("publications", {
        missionId, instanceId: INSTANCE, target: opts.channel ?? "instagram:example", status: "published", publishedAt, createdAt: publishedAt, updatedAt: publishedAt,
      } as never);
      const adapter = opts.adapter === null ? undefined : (opts.adapter ?? ADAPTER);
      if (adapter !== undefined) {
        await ctx.db.insert("publicationAnalytics", {
          publicationId, postSeries: 0, instanceId: INSTANCE, adapter, publisherAdapter: "postiz", publishedAt, delays: [], taken: 0, state: "complete", nextAt: 0, done: true, updatedAt: publishedAt,
        });
        for (const [age, metrics] of Object.entries(opts.readings ?? {})) {
          await ctx.db.insert("performanceSnapshots", {
            publicationId, postSeries: 0, instanceId: INSTANCE, delayMs: Number(age) * DAY, takenAt: publishedAt + Number(age) * DAY + 1000, metrics, adapter, source: "adapter",
          });
        }
      }
      return publicationId;
    });

  const owner = t.withIdentity(OWNER);
  return { t, owner, cycle, publish, stranger: t.withIdentity(STRANGER), recipes };
}

type Seed = Awaited<ReturnType<typeof seed>>;
const group = (view: { ages: Array<{ ageDays: number; groups: Array<{ channel: string; recipe: { name: string } | null }> }> } | null, ageDays: number, channel: string, recipe: string | null = "Recipe A") =>
  (view!.ages.find((a) => a.ageDays === ageDays)?.groups ?? []).find((g) => g.channel === channel && (g.recipe?.name ?? null) === recipe) as never as {
    adapter: string; published: number; measured: number; metrics: Record<string, { measured: number; total?: number; average: number }>;
  };

describe("Performance of a cycle (issue #427)", () => {
  it("gives the performance at day 7 and at the Observation period, by adapter, channel, metric and Recipe", async () => {
    const s = await seed();
    const cycleId = await s.cycle();
    await s.publish(cycleId, { readings: { 7: { views: 100, engagement: 0.1 }, 14: { views: 200, engagement: 0.2 } } });
    await s.publish(cycleId, { readings: { 7: { views: 50 }, 14: { views: 100 } } });
    const view = await s.owner.query(api.strategic_cycle_performance.forCycle, { cycleId });
    expect(view!.ages.map((a) => [a.ageDays, a.label])).toEqual([[7, "provisional"], [14, "mature"]]);
    const mature = group(view, 14, "instagram:example");
    expect(mature).toMatchObject({ adapter: ADAPTER, published: 2, measured: 2 });
    // A counter is summed within one channel and Recipe, and averaged per measured Publication.
    expect(mature.metrics.views).toEqual({ measured: 2, total: 300, average: 150 });
    // A level has no total; a Publication whose reading lacks the metric is missing, not zero.
    expect(mature.metrics.engagement).toEqual({ measured: 1, average: 0.2 });
    expect(group(view, 7, "instagram:example").metrics.views).toEqual({ measured: 2, total: 150, average: 75 });
    expect(view).toMatchObject({ mature: true, coverage: { measured: 2, published: 2 }, series: { cycleDurationDays: 7, observationDays: 14 } });
    expect(view!.adapters.find((a) => a.id === ADAPTER)?.metrics.map((m) => m.key)).toContain("views");
  });

  it("never sums across channels or Recipes", async () => {
    const s = await seed();
    const cycleId = await s.cycle();
    await s.publish(cycleId, { channel: "instagram:example", readings: { 14: { views: 100 } } });
    await s.publish(cycleId, { channel: "tiktok:example", readings: { 14: { views: 40 } } });
    await s.publish(cycleId, { channel: "instagram:example", recipe: "b", readings: { 14: { views: 7 } } });
    const view = await s.owner.query(api.strategic_cycle_performance.forCycle, { cycleId });
    expect(view!.ages[1].groups).toHaveLength(3);
    expect(group(view, 14, "instagram:example").metrics.views.total).toBe(100);
    expect(group(view, 14, "tiktok:example").metrics.views.total).toBe(40);
    expect(group(view, 14, "instagram:example", "Recipe B").metrics.views.total).toBe(7);
  });

  it("shows a Publication without reading as missing, never as zero, with its coverage", async () => {
    const s = await seed();
    const cycleId = await s.cycle();
    await s.publish(cycleId, { readings: { 14: { views: 100 } } });
    await s.publish(cycleId, { readings: {} });
    const view = await s.owner.query(api.strategic_cycle_performance.forCycle, { cycleId });
    const mature = group(view, 14, "instagram:example");
    expect(mature).toMatchObject({ published: 2, measured: 1 });
    expect(mature.metrics.views).toEqual({ measured: 1, total: 100, average: 100 });
    expect(view!.coverage).toEqual({ measured: 1, published: 2 });
  });

  it("keeps a group with no reading at all, without any metric", async () => {
    const s = await seed();
    const cycleId = await s.cycle();
    await s.publish(cycleId, { readings: {} });
    const view = await s.owner.query(api.strategic_cycle_performance.forCycle, { cycleId });
    expect(group(view, 14, "instagram:example")).toMatchObject({ published: 1, measured: 0, metrics: {} });
  });

  it("ignores a reading outside the observation window", async () => {
    const s = await seed();
    const cycleId = await s.cycle();
    await s.publish(cycleId, { readings: { 10: { views: 999 }, 30: { views: 5000 } } });
    const view = await s.owner.query(api.strategic_cycle_performance.forCycle, { cycleId });
    expect(group(view, 14, "instagram:example")).toMatchObject({ measured: 0, metrics: {} });
  });

  it("reports no performance data for a cycle without Publication, and the planned and published counts beside it", async () => {
    const s = await seed();
    const cycleId = await s.cycle();
    const view = await s.owner.query(api.strategic_cycle_performance.forCycle, { cycleId });
    expect(view).toMatchObject({ coverage: null, ages: [{ groups: [] }, { groups: [] }], execution: { planned: 0, published: 0 } });
  });

  it("makes day 7 the mature age of a 7-day Observation period", async () => {
    const s = await seed();
    const cycleId = await s.cycle({ observation: 7 });
    await s.publish(cycleId, { readings: { 7: { views: 10 } } });
    const view = await s.owner.query(api.strategic_cycle_performance.forCycle, { cycleId });
    expect(view!.ages.map((a) => [a.ageDays, a.label])).toEqual([[7, "mature"]]);
  });

  it("is not readable by another user", async () => {
    const s = await seed();
    const cycleId = await s.cycle();
    expect(await s.stranger.query(api.strategic_cycle_performance.forCycle, { cycleId })).toBeNull();
  });
});

async function threeSeries(s: Seed) {
  const a1 = await s.cycle({ start: 0 });
  const a2 = await s.cycle({ start: 10 });
  const cancelled = await s.cycle({ start: 20, status: "cancelled" });
  const other = await s.cycle({ start: 30, duration: 14, observation: 30 });
  await s.publish(a1, { readings: { 14: { views: 100 } } });
  await s.publish(a2, { readings: { 14: { views: 300 } } });
  await s.publish(cancelled, { readings: { 14: { views: 9999 } } });
  await s.publish(other, { readings: { 7: { views: 1 }, 30: { views: 2 } } });
  return { a1, a2, cancelled, other };
}

describe("Trends over comparable cycles (issue #427)", () => {
  it("follows the series of the latest cycle, oldest first, without cancelled cycles", async () => {
    const s = await seed();
    const ids = await threeSeries(s);
    const view = (await s.owner.query(api.strategic_cycle_performance.trends, { instanceId: INSTANCE }))!;
    expect(view.series).toEqual({ cycleDurationDays: 14, observationDays: 30 });
    expect(view.cycles.map((c) => c.cycleId)).toEqual([ids.other]);
    const sevenFourteen = (await s.owner.query(api.strategic_cycle_performance.trends, { instanceId: INSTANCE, cycleDurationDays: 7, observationDays: 14 }))!;
    expect(sevenFourteen.cycles.map((c) => c.cycleId)).toEqual([ids.a1, ids.a2]);
    expect(sevenFourteen.cycles.map((c) => group(c as never, 14, "instagram:example").metrics.views.average)).toEqual([100, 300]);
    expect(sevenFourteen.cancelled).toBe(1);
  });

  it("lists the series a Project has run, with their cycle count, cancelled cycles left out", async () => {
    const s = await seed();
    await threeSeries(s);
    const view = (await s.owner.query(api.strategic_cycle_performance.trends, { instanceId: INSTANCE }))!;
    expect(view.availableSeries).toEqual([
      { cycleDurationDays: 7, observationDays: 14, cycles: 2 },
      { cycleDurationDays: 14, observationDays: 30, cycles: 1 },
    ]);
  });

  it("keeps cycles not yet mature, with their day-7 figures, apart from the mature trend", async () => {
    const s = await seed();
    const old = await s.cycle({ start: 0 });
    await s.publish(old, { readings: { 14: { views: 100 } } });
    vi.setSystemTime(START + 100 * DAY);
    const recent = await s.cycle({ start: 95 });
    await s.t.run((ctx) => ctx.db.patch(recent, { status: "active" }));
    await s.publish(recent, { at: 0, readings: { 7: { views: 55 } } });
    vi.setSystemTime(START + 104 * DAY);
    const view = (await s.owner.query(api.strategic_cycle_performance.trends, { instanceId: INSTANCE }))!;
    expect(view.cycles.map((c) => c.cycleId)).toEqual([old]);
    expect(view.provisional.map((c) => c.cycleId)).toEqual([recent]);
    expect(view.cycles[0].ages.map((a) => a.ageDays)).toEqual([14]);
    // Only the day-7 figures of a provisional cycle are offered, labelled provisional.
    expect(view.provisional[0].ages.map((a) => [a.ageDays, a.label])).toEqual([[7, "provisional"]]);
  });

  it("says when the cycles it reads are bounded: cancelled cycles do not hide it, and a short history is not flagged", async () => {
    const s = await seed();
    await threeSeries(s);
    expect((await s.owner.query(api.strategic_cycle_performance.trends, { instanceId: INSTANCE }))!.truncated).toBe(false);
    for (let i = 0; i < 24; i++) await s.cycle({ start: 40 + i, status: "cancelled" });
    const view = (await s.owner.query(api.strategic_cycle_performance.trends, { instanceId: INSTANCE }))!;
    expect(view.truncated).toBe(true);
  });

  it("says when more cycles of the series exist than the trend shows", async () => {
    const s = await seed();
    for (let i = 0; i < 13; i++) await s.cycle({ start: i * 8 });
    const view = (await s.owner.query(api.strategic_cycle_performance.trends, { instanceId: INSTANCE }))!;
    expect(view.truncated).toBe(true);
    expect(view.cycles.length + view.provisional.length).toBe(12);
  });

  it("is not readable by another user", async () => {
    const s = await seed();
    await threeSeries(s);
    expect(await s.stranger.query(api.strategic_cycle_performance.trends, { instanceId: INSTANCE })).toBeNull();
  });
});

describe("Comparison of selected cycles (issue #427)", () => {
  it("compares raw volumes and totals within one series, at the Observation period", async () => {
    const s = await seed();
    const ids = await threeSeries(s);
    const view = (await s.owner.query(api.strategic_cycle_performance.compare, { cycleIds: [ids.a1, ids.a2] }))!;
    expect(view.comparison).toMatchObject({ rawVolumes: true, rawPerformance: true, age: { ageDays: 14 } });
    expect(view.comparison.warnings.map((w) => w.code)).toEqual([]);
    expect(view.cycles.map((c) => group(c as never, 14, "instagram:example").metrics.views.total)).toEqual([100, 300]);
    expect(view.cycles.map((c) => c.volumes?.publications)).toEqual([1, 1]);
  });

  it("says when it compared fewer cycles than asked for", async () => {
    const s = await seed();
    const ids: Id<"strategicCycles">[] = [];
    for (let i = 0; i < 7; i++) ids.push(await s.cycle({ start: i * 8 }));
    const view = (await s.owner.query(api.strategic_cycle_performance.compare, { cycleIds: ids }))!;
    expect(view.cycles).toHaveLength(6);
    expect(view.truncated).toBe(true);
    expect((await s.owner.query(api.strategic_cycle_performance.compare, { cycleIds: ids.slice(0, 2) }))!.truncated).toBe(false);
  });

  it("compares different series at day 7 through normalised figures only, under the warning", async () => {
    const s = await seed();
    const ids = await threeSeries(s);
    const view = (await s.owner.query(api.strategic_cycle_performance.compare, { cycleIds: [ids.a1, ids.other] }))!;
    expect(view.comparison.age).toEqual({ ageDays: 7, labels: { [ids.a1]: "provisional", [ids.other]: "provisional" } });
    expect(view.comparison).toMatchObject({ rawVolumes: false, rawPerformance: false });
    expect(view.comparison.warnings.map((w) => w.message)).toContain("These cycles use different evaluation conditions. Some metrics may not be directly comparable.");
    // Volumes of cycles of a different duration are withheld; the normalised figures remain.
    expect(view.cycles.every((c) => c.volumes === null)).toBe(true);
    expect(view.cycles.map((c) => c.normalised.publishedPerDay)).toEqual([1 / 7, 1 / 14]);
    // Every figure at the common age is an average per measured Publication, with no total.
    const figures = view.cycles.flatMap((c) => c.ages.flatMap((a) => a.groups.flatMap((g) => Object.values(g.metrics))));
    expect(figures.length).toBeGreaterThan(0);
    expect(figures.every((f) => f.total === undefined)).toBe(true);
  });

  it("leaves cancelled cycles out and says so", async () => {
    const s = await seed();
    const ids = await threeSeries(s);
    const view = (await s.owner.query(api.strategic_cycle_performance.compare, { cycleIds: [ids.a1, ids.cancelled, ids.a2] }))!;
    expect(view.cycles.map((c) => c.cycleId)).toEqual([ids.a1, ids.a2]);
    expect(view.excluded).toEqual([{ cycleId: ids.cancelled, reason: "cancelled" }]);
  });

  it("gives the completion rate, the Production targets and the coverage beside each cycle", async () => {
    const s = await seed();
    const ids = await threeSeries(s);
    const view = (await s.owner.query(api.strategic_cycle_performance.compare, { cycleIds: [ids.a1, ids.a2] }))!;
    expect(view.cycles[0]).toMatchObject({ coverage: { measured: 1, published: 1 }, mature: true, targets: [], normalised: { completionRate: null } });
  });

  it("is not readable by another user, nor across Projects", async () => {
    const s = await seed();
    const ids = await threeSeries(s);
    expect(await s.stranger.query(api.strategic_cycle_performance.compare, { cycleIds: [ids.a1, ids.a2] })).toBeNull();
  });
});
