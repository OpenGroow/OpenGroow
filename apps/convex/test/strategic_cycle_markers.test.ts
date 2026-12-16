import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import type { Id } from "../_generated/dataModel";
import { ANALYTICS_CONTRACT_VERSION, type AnalyticsAdapter, type AnalyticsResult } from "@opengroow/publisher-sdk";
import { installPostiz } from "./postiz_fixture";
import { installAnalyticsAdapter, POSTIZ_ANALYTICS } from "./analytics_fixture";
import { insertInstance } from "./instance_fixture";
import { fixtureTemplate, useTemplateRegistry } from "./helpers/template_registry.helpers";
import { markCycleChanged } from "../strategic_cycle_evaluation";

// Which writes tell a Strategic Cycle that its evaluation may be due (ADR-109): one test per call site of
// `markCycleChanged`, driven through the real functions with the simulated clock.

const stub = vi.hoisted(() => ({ adapter: null as unknown }));
vi.mock("../analytics/load_node.js", () => ({ loadAnalyticsAdapter: async () => stub.adapter }));
vi.mock("../publisher/load_node.js", async () => (await import("./postiz_fixture")).postizLoaderModule);

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../analytics.ts": () => import("../analytics.js"),
  "../analytics_adapters.ts": () => import("../analytics_adapters.js"),
  "../analytics_node.ts": () => import("../analytics_node.js"),
  "../analytics_thumbnails.ts": () => import("../analytics_thumbnails.js"),
  "../analytics_thumbnails_node.ts": () => import("../analytics_thumbnails_node.js"),
  "../analytics_connections.ts": () => import("../analytics_connections.js"),
  "../instances.ts": () => import("../instances.js"),
  "../missions.ts": () => import("../missions.js"),
  "../publications.ts": () => import("../publications.js"),
  "../publication_notifications.ts": () => import("../publication_notifications.js"),
  "../publishers.ts": () => import("../publishers.js"),
  "../commands.ts": () => import("../commands.js"),
  "../events.ts": () => import("../events.js"),
  "../runs.ts": () => import("../runs.js"),
  "../schedules.ts": () => import("../schedules.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../strategic_cycles.ts": () => import("../strategic_cycles.js"),
};

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const INSTANCE_ID = "openclaw-markers";
const TARGET = "instagram:example";
const TEMPLATE = fixtureTemplate("@test/marked", {
  missionTypes: [{ type: "make_short", label: "Short", payload: "{}", agentsMd: "a.md", publish: { kind: "image" }, analytics: { collect: [1] } }],
} as never);
useTemplateRegistry([INSTANCE_ID], [TEMPLATE]);
const OWNER = { name: "Owner", email: "o@example.com", tokenIdentifier: "test|markers", subject: "markers-owner" };

let answer: () => AnalyticsResult;
const taken: AnalyticsResult = { ok: true, reading: { status: "taken", metrics: { views: 100 } } };
const gone: AnalyticsResult = { ok: true, reading: { status: "unavailable", reason: "Post not found at the service" } };
const stubAdapter = (): AnalyticsAdapter => ({
  id: "stub", name: "Stub", contractVersion: ANALYTICS_CONTRACT_VERSION, needs: "externalId", earliestDelayMs: 0,
  async read() {
    return answer();
  },
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-01T10:00:00Z"));
  stub.adapter = stubAdapter();
  answer = () => taken;
});
afterEach(() => {
  vi.useRealTimers();
});

async function setup(options: { adapter?: boolean } = {}) {
  const t = convexTest(schema, modules);
  await installPostiz(t);
  if (options.adapter !== false) await installAnalyticsAdapter(t, POSTIZ_ANALYTICS);
  await t.run(async (ctx) => {
    const now = new Date().toISOString();
    await insertInstance(ctx, { jobId: `job-${INSTANCE_ID}`, status: "running", createdAt: now, openclawId: INSTANCE_ID, updatedAt: now, userId: OWNER.tokenIdentifier });
  });
  const owner = t.withIdentity(OWNER);
  await owner.mutation(api.publishers.save, { instanceId: INSTANCE_ID, adapter: "postiz", url: "https://postiz.example.com", apiKey: "secret" });
  await owner.mutation(api.publishers.addChannel, { adapter: "postiz", instanceId: INSTANCE_ID, channelId: "ch-1", channelName: "Example", channelService: "instagram", channelProfile: "example" });

  const cycle = async (observationDays = 7, status: "active" | "closed" = "active") =>
    await t.run(async (ctx) =>
      ctx.db.insert("strategicCycles", {
        ownerId: OWNER.subject, instanceId: INSTANCE_ID, number: 1, status, createdAt: Date.now(), startedAt: Date.now() - 10 * DAY, expectedEndAt: Date.now() - DAY,
        configuration: { cycleDurationDays: 7, observationDays, productionTargets: [], timezone: "UTC" },
      }),
    );
  const publication = async (cycleId?: Id<"strategicCycles">) => {
    const now = Date.now();
    return await t.run(async (ctx) => {
      const missionId = await ctx.db.insert("missions", {
        ownerId: OWNER.subject, instanceId: INSTANCE_ID, templateId: "@test/marked", type: "make_short", payload: { publishTargets: [TARGET] }, status: "approved",
        ...(cycleId ? { strategicCycleId: cycleId } : {}), createdAt: now, updatedAt: now,
      } as never);
      const publicationId = await ctx.db.insert("publications", {
        missionId, instanceId: INSTANCE_ID, target: TARGET, status: "pending", externalId: `post-${now}`,
        attemptContext: { adapter: "postiz", url: "https://postiz.example.com", channelId: "ch-1", publishable: { kind: "image", caption: "hi" } }, createdAt: now, updatedAt: now,
      });
      return { missionId, publicationId };
    });
  };
  const publish = (publicationId: Id<"publications">) => t.mutation(internal.publications.finish, { publicationId, status: "published" });
  const marker = async (cycleId: Id<"strategicCycles">) => {
    const c = (await t.run((ctx) => ctx.db.get(cycleId)))!;
    return { due: c.evaluationDueAt, round: c.evaluationRound };
  };
  const clearMarker = (cycleId: Id<"strategicCycles">) => t.run((ctx) => ctx.db.patch(cycleId, { evaluationDueAt: undefined, evaluationRound: undefined }));
  const tick = () => t.action(internal.analytics_node.collectDue, {});
  return { t, owner, cycle, publication, publish, marker, clearMarker, tick };
}

describe("markCycleChanged: the call sites", () => {
  it("a Publication finishing is due once its mature observation is settled, as the adapter can read at that age", async () => {
    const s = await setup();
    const cycleId = await s.cycle(7);
    const p = await s.publication(cycleId);
    await s.publish(p.publicationId);
    const publishedAt = (await s.t.run((ctx) => ctx.db.get(p.publicationId)))!.publishedAt!;
    // Observation period + the 2-day tolerance, and one millisecond: the instant the observation can no longer be pending.
    expect(await s.marker(cycleId)).toEqual({ due: publishedAt + 9 * DAY + 1, round: 0 });
  });

  it("a Publication nothing can measure is settled as soon as it is published", async () => {
    const s = await setup({ adapter: false });
    const cycleId = await s.cycle(7);
    const p = await s.publication(cycleId);
    await s.publish(p.publicationId);
    const publishedAt = (await s.t.run((ctx) => ctx.db.get(p.publicationId)))!.publishedAt!;
    expect((await s.marker(cycleId)).due).toBe(publishedAt);
  });

  it("a reading written marks the cycle now, and an intermediate one never lowers a later due", async () => {
    const s = await setup();
    const cycleId = await s.cycle(30);
    const p = await s.publication(cycleId);
    await s.publish(p.publicationId);
    const later = (await s.marker(cycleId)).due!;
    vi.advanceTimersByTime(DAY);
    await s.tick();
    expect((await s.marker(cycleId)).due).toBe(later);
    await s.clearMarker(cycleId);
    vi.advanceTimersByTime(7 * DAY);
    await s.tick();
    expect((await s.marker(cycleId)).due).toBe(Date.now());
  });

  it("a post the service no longer knows marks the cycle now", async () => {
    const s = await setup();
    const cycleId = await s.cycle(7);
    const p = await s.publication(cycleId);
    await s.publish(p.publicationId);
    await s.clearMarker(cycleId);
    answer = () => gone;
    vi.advanceTimersByTime(DAY);
    await s.tick();
    expect((await s.marker(cycleId)).due).toBe(Date.now());
  });

  it("a reading the owner asks for marks the cycle now", async () => {
    const s = await setup();
    const cycleId = await s.cycle(7);
    const p = await s.publication(cycleId);
    await s.publish(p.publicationId);
    await s.clearMarker(cycleId);
    const row = await s.t.run(async (ctx) => (await ctx.db.query("publicationAnalytics").first())!);
    vi.advanceTimersByTime(HOUR);
    await s.t.mutation(internal.analytics.recordRefreshed, { readings: [{ id: row._id, metrics: { views: 5 } }], misses: [] });
    expect((await s.marker(cycleId)).due).toBe(Date.now());
  });

  it("a refresh that finds the post gone leaves its observation unavailable, as a scheduled reading does", async () => {
    const s = await setup();
    const cycleId = await s.cycle(7);
    const p = await s.publication(cycleId);
    await s.publish(p.publicationId);
    const row = await s.t.run(async (ctx) => (await ctx.db.query("publicationAnalytics").first())!);
    vi.advanceTimersByTime(HOUR);
    await s.t.mutation(internal.analytics.recordRefreshed, { readings: [], misses: [{ id: row._id, kind: "post_unknown" }] });
    expect(await s.t.run((ctx) => ctx.db.get(row._id))).toMatchObject({ state: "post_unknown", done: true });
  });

  it("a publication confirmed late keeps one publication instant: its readings count from when it went out", async () => {
    const s = await setup();
    const cycleId = await s.cycle(7);
    const p = await s.publication(cycleId);
    const scheduledAt = Date.now() - 3 * DAY;
    await s.t.mutation(internal.publications.finish, { publicationId: p.publicationId, status: "published", scheduledAt });
    const row = await s.t.run(async (ctx) => (await ctx.db.query("publicationAnalytics").first())!);
    expect(row.publishedAt).toBe(scheduledAt);
    // No reading is left to take under a delay that passed long ago.
    expect(row.delays.every((delay) => scheduledAt + delay > Date.now() - 2 * DAY)).toBe(true);
    expect(await s.marker(cycleId)).toMatchObject({ due: scheduledAt + 9 * DAY + 1 });
  });

  it("a Mission becoming done marks its cycle now", async () => {
    const s = await setup();
    const cycleId = await s.cycle(7);
    const p = await s.publication(cycleId);
    await s.t.mutation(internal.missions.markDone, { missionId: p.missionId });
    expect(await s.marker(cycleId)).toEqual({ due: Date.now(), round: 0 });
  });

  it("a Mission outside any cycle marks nothing and breaks nothing", async () => {
    const s = await setup();
    const p = await s.publication();
    await s.t.mutation(internal.missions.markDone, { missionId: p.missionId });
    await s.publish(p.publicationId);
  });

  it("the closure of a cycle marks it now, so a cycle without any Publication is evaluated on its execution", async () => {
    const s = await setup();
    const cycleId = await s.cycle(7);
    await s.t.mutation(internal.strategic_cycles.close, { cycleId });
    expect(await s.marker(cycleId)).toEqual({ due: Date.now(), round: 0 });
  });

  it("cancelling a cycle clears its marker, and a cancelled cycle is never marked again", async () => {
    const s = await setup();
    const cycleId = await s.cycle(7);
    await s.t.run((ctx) => markCycleChanged(ctx, cycleId, Date.now()));
    expect((await s.marker(cycleId)).due).toBeDefined();
    await s.t.run((ctx) => ctx.db.patch(cycleId, { startedAt: Date.now() - DAY, expectedEndAt: Date.now() + 5 * DAY }));
    await s.owner.mutation(api.strategic_cycles.cancel, { cycleId });
    expect(await s.marker(cycleId)).toEqual({ due: undefined, round: undefined });
    await s.t.run((ctx) => markCycleChanged(ctx, cycleId, Date.now()));
    expect((await s.marker(cycleId)).due).toBeUndefined();
  });

  it("a marker only goes up, and a cycle still being prepared is never marked", async () => {
    const s = await setup();
    const cycleId = await s.cycle(7);
    await s.t.run((ctx) => markCycleChanged(ctx, cycleId, 5_000));
    await s.t.run((ctx) => markCycleChanged(ctx, cycleId, 1_000));
    expect((await s.marker(cycleId)).due).toBe(5_000);
    const preparing = await s.t.run((ctx) => ctx.db.insert("strategicCycles", { ownerId: OWNER.subject, instanceId: INSTANCE_ID, number: 2, status: "preparing", createdAt: 1, configuration: { cycleDurationDays: 7, observationDays: 7, productionTargets: [], timezone: "UTC" } }));
    await s.t.run((ctx) => markCycleChanged(ctx, preparing, 5_000));
    expect((await s.marker(preparing)).due).toBeUndefined();
  });
});
