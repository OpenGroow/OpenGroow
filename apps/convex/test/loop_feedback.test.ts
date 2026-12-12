/** @vitest-environment edge-runtime */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import { scheduleReadings } from "../analytics";
import { SCAN_LIMIT } from "../analytics_window";
import { installAnalyticsAdapter, POSTIZ_ANALYTICS, WEB_ANALYTICS } from "./analytics_fixture";
import { setProductionTargets } from "./helpers/strategic_configuration.helpers";
import { INSTANCE, mission, NOW, OWNER, owner, serve, setUpProduction, t, tearDownProduction, TEMPLATE } from "./helpers/production.helpers";

// Feedback coverage and the closed loop (PRD marketing-loop-v1 §7, issue #362).

const stub = vi.hoisted(() => ({ result: { ok: false, error: "Service answered 500" } as unknown }));
vi.mock("../analytics/load_node.js", () => ({
  loadAnalyticsAdapter: async () => ({ needs: "externalId", earliestDelayMs: 0, read: async () => stub.result }),
}));

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const TARGET = "social:example";

const MEASURED_TYPE = mission("make_video", { analytics: { collect: [1, 3] } });
const SILENT_TYPE = mission("make_silent");
const OTHER_TYPE = mission("make_other", { analytics: { collect: [1] } });

const channel = (extra: Record<string, unknown> = {}) => ({ target: TARGET, channelId: "c1", channelService: "social", ...extra });
const publisher = (patch: Record<string, unknown>) =>
  t.run(async (ctx) => ctx.db.patch((await ctx.db.query("publishers").first())!._id, patch));
const planningTargets = (productionTargets: Parameters<typeof setProductionTargets>[2]) => setProductionTargets(t, INSTANCE, productionTargets);
const reviewJob = (config: Record<string, unknown>) =>
  t.run(async (ctx) => {
    const { _id, _creationTime, ...rest } = (await ctx.db.query("jobs").first())!;
    await ctx.db.insert("jobs", { ...rest, type: "strategic_review", config });
  });

beforeEach(async () => {
  await setUpProduction();
  serve([MEASURED_TYPE]);
  await publisher({ adapter: "postiz", apiKey: "key", targets: [channel()] });
  await installAnalyticsAdapter(t, POSTIZ_ANALYTICS);
  await planningTargets([{ contentType: "video", quantity: 1, publishTargets: [TARGET] }]);
});
afterEach(tearDownProduction);

const view = async () => (await owner().query(api.loop_phases.get, { instanceId: INSTANCE }))!;
const coverage = async () => (await view()).coverage;
const state = async () => (await coverage())[0]!.state;
const measureView = async () => (await view()).phases.find((entry) => entry.phase === "measure")!;

/** A Publication of a Mission of `type`, published now with its readings scheduled. */
async function publish(type = "make_video") {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const missionId = await ctx.db.insert("missions", { ownerId: OWNER.subject, instanceId: INSTANCE, templateId: TEMPLATE, type, payload: {}, status: "done", createdAt: now, updatedAt: now } as never);
    const publicationId = await ctx.db.insert("publications", { missionId, instanceId: INSTANCE, target: TARGET, status: "published", externalId: "post-1", createdAt: now, updatedAt: now });
    await scheduleReadings(ctx, (await ctx.db.get(publicationId))!);
    return publicationId;
  });
}

const rowsOf = (publicationId: string) =>
  t.run(async (ctx) => (await ctx.db.query("publicationAnalytics").collect()).filter((row) => row.publicationId === publicationId));

type Outcome = { kind: "taken"; metrics: Record<string, number> } | { kind: "no_data" } | { kind: "failed"; error: string } | { kind: "post_unknown"; reason: string };
const taken = (views = 10): Outcome => ({ kind: "taken", metrics: { views } });
const failed: Outcome = { kind: "failed", error: "Service answered 500" };

async function read(publicationId: string, outcome: Outcome, adapter?: string) {
  const row = (await rowsOf(publicationId)).find((entry) => adapter === undefined || entry.adapter === adapter)!;
  await t.mutation(internal.analytics.recordMany, { outcomes: [{ id: row._id, outcome }] });
}

const after = (ms: number) => vi.setSystemTime(Date.now() + ms);

describe("the Feedback coverage of a format and destination", () => {
  it("awaits data until a reading, and a zero is a measure", async () => {
    expect(await coverage()).toEqual([{ format: "video", target: TARGET, destination: expect.any(String), state: "awaiting_data" }]);
    const publication = await publish();
    expect(await state()).toBe("awaiting_data");

    after(DAY);
    await read(publication, taken(0));
    expect(await coverage()).toEqual([expect.objectContaining({ state: "measured", lastAttemptAt: NOW + DAY })]);
  });

  it("is not measurable without an `analytics` declaration, a linked adapter or its connection", async () => {
    serve([SILENT_TYPE]);
    expect(await state()).toBe("not_measurable");

    serve([MEASURED_TYPE]);
    await publisher({ targets: [channel({ analyticsAdapter: [] })] });
    expect(await state()).toBe("not_measurable");

    await publisher({ targets: [channel()], apiKey: undefined });
    expect(await state()).toBe("not_measurable");
  });

  it("is failing after earlier measures, dated by the failed attempt, and the next successful reading clears it", async () => {
    const first = await publish();
    after(DAY);
    await read(first, taken());
    const second = await publish();
    after(DAY);
    await read(second, failed);
    expect(await coverage()).toEqual([expect.objectContaining({ state: "failing", lastAttemptAt: NOW + 2 * DAY })]);
    expect(await measureView()).toMatchObject({ activity: "blocked", blockers: [{ message: expect.not.stringContaining("Service answered 500"), path: "analytics" }] });

    after(HOUR);
    await read(second, taken());
    expect(await state()).toBe("measured");
    expect(await measureView()).toMatchObject({ activity: null });
  });

  it("is not failing on a post the service no longer knows: it was deleted there", async () => {
    const gone = await publish();
    after(DAY);
    await read(gone, { kind: "post_unknown", reason: "Post not found" });
    expect(await state()).toBe("awaiting_data");

    const next = await publish();
    after(DAY);
    await read(next, failed);
    expect(await state()).toBe("failing");
  });

  it("awaits data on an empty answer, however late, and a failed reading after it fails", async () => {
    const publication = await publish();
    after(DAY);
    await read(publication, { kind: "no_data" });
    after(30 * DAY);
    expect(await coverage()).toEqual([expect.objectContaining({ state: "awaiting_data", lastAttemptAt: NOW + DAY })]);
    await read(publication, failed);
    expect(await state()).toBe("failing");
  });

  it("awaits data again when the latest reading tried holds no Metric, even after a measure", async () => {
    const measured = await publish();
    after(DAY);
    await read(measured, taken());
    const empty = await publish();
    after(DAY);
    await read(empty, { kind: "no_data" });
    expect(await coverage()).toEqual([expect.objectContaining({ state: "awaiting_data", lastAttemptAt: NOW + 2 * DAY })]);
  });

  it("is partial once a scan reaches its limit, however old the readings", async () => {
    const publication = await publish();
    expect((await view()).coveragePartial).toBe(false);
    await t.run(async (ctx) => {
      for (let index = 0; index < SCAN_LIMIT; index++) {
        await ctx.db.insert("performanceSnapshots", {
          publicationId: publication as never, postSeries: 0, instanceId: INSTANCE, delayMs: DAY, takenAt: NOW - 365 * DAY, metrics: { views: 1 }, source: "adapter",
        });
      }
    });
    expect((await view()).coveragePartial).toBe(true);
  });

  it("does not count a Publication that was never tried", async () => {
    // Backfill of a post older than every delay: `no_data`, with nothing to read.
    const publication = await publish();
    await t.run(async (ctx) => {
      const [row] = await ctx.db.query("publicationAnalytics").collect();
      await ctx.db.patch(row!._id, { state: "no_data", delays: [], done: true, publishedAt: NOW - 90 * DAY });
    });
    expect((await rowsOf(publication))[0]!.state).toBe("no_data");
    expect(await state()).toBe("awaiting_data");
  });

  it("counts a reading the owner asked for that fails", async () => {
    await publish();
    after(HOUR);
    await owner().action(api.analytics_node.refresh, { instanceId: INSTANCE });
    expect(await state()).toBe("failing");
  });

  it("reads Measured long after the last reading with its date, then Failing with the date of a later failed attempt", async () => {
    const first = await publish();
    after(DAY);
    await read(first, taken());
    after(90 * DAY);
    expect(await coverage()).toEqual([expect.objectContaining({ state: "measured", lastAttemptAt: NOW + DAY })]);

    const second = await publish();
    after(DAY);
    await read(second, failed);
    expect(await coverage()).toEqual([expect.objectContaining({ state: "failing", lastAttemptAt: NOW + 92 * DAY })]);
  });

  it("takes the best of the adapters of a channel", async () => {
    await installAnalyticsAdapter(t, WEB_ANALYTICS);
    await t.run((ctx) => ctx.db.insert("analyticsConnections", { instanceId: INSTANCE, adapter: WEB_ANALYTICS.id, url: "https://stats.example.com", apiKey: "key", updatedAt: NOW }));
    await publisher({ targets: [channel({ analyticsAdapter: [POSTIZ_ANALYTICS.id, WEB_ANALYTICS.id] })] });
    const publication = await publish();
    after(DAY);
    await read(publication, failed, POSTIZ_ANALYTICS.id);
    // A configured adapter with no reading is never Measured.
    expect(await state()).toBe("failing");

    after(DAY);
    await read(publication, taken(), WEB_ANALYTICS.id);
    expect(await state()).toBe("measured");
  });

  it("takes the worst of the Mission types published, with no time window, else the best of the producible ones", async () => {
    serve([MEASURED_TYPE, OTHER_TYPE, SILENT_TYPE]);
    expect(await state()).toBe("awaiting_data");

    const measured = await publish();
    after(DAY);
    await read(measured, taken());
    expect(await state()).toBe("measured");

    await publish("make_other");
    expect(await state()).toBe("awaiting_data");
    await publish("make_silent");
    expect(await state()).toBe("not_measurable");

    after(90 * DAY);
    expect(await state()).toBe("not_measurable");
  });
});

describe("the closed loop", () => {
  async function closedLoop() {
    await reviewJob({});
    const publication = await publish();
    after(DAY);
    await read(publication, taken());
    return publication;
  }

  it("is closed once every required phase is ready and every target and destination is measured, automation off", async () => {
    expect((await view()).closed).toBe(false);
    await closedLoop();
    expect(await view()).toMatchObject({ readiness: "ready", closed: true });
  });

  it("stays closed on a Project with more readings than the bounded scan: the newest ones decide (PRD strategic-cycles §8)", async () => {
    const publication = await closedLoop();
    await t.run(async (ctx) => {
      for (let index = 0; index < SCAN_LIMIT; index++) {
        await ctx.db.insert("performanceSnapshots", {
          publicationId: publication as never, postSeries: 0, instanceId: INSTANCE, delayMs: DAY, takenAt: NOW - 365 * DAY - index, metrics: { views: 1 }, source: "adapter",
        });
      }
    });
    expect(await view()).toMatchObject({ readiness: "ready", coveragePartial: true, closed: true });
  });

  it("is not closed while a destination is not measured", async () => {
    await closedLoop();
    await publisher({ targets: [channel(), channel({ target: "social:other", channelId: "c2" })] });
    await planningTargets([{ contentType: "video", quantity: 1, publishTargets: [TARGET, "social:other"] }]);
    expect((await view()).coverage.map((entry) => entry.state)).toEqual(["measured", "awaiting_data"]);
    expect((await view()).closed).toBe(false);
  });

  it("is not closed without a Production target", async () => {
    await closedLoop();
    await planningTargets([]);
    expect(await view()).toMatchObject({ coverage: [], closed: false });
  });

  it("is not closed while a required phase is not ready or is blocked", async () => {
    await closedLoop();
    await t.run(async (ctx) => {
      const review = (await ctx.db.query("jobs").collect()).find((job) => job.type === "strategic_review")!;
      await ctx.db.patch(review._id, { lastOutcome: "failed", lastError: "x" });
    });
    expect(await view()).toMatchObject({ readiness: "ready", closed: false });
  });
});
