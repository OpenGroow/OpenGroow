import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import type { Id } from "../_generated/dataModel";
import { ANALYTICS_CONTRACT_VERSION, type AnalyticsAdapter, type AnalyticsResult } from "@opengroow/publisher-sdk";
import { installPostiz } from "./postiz_fixture";
import { installAnalyticsAdapter, POSTIZ_ANALYTICS, type AnalyticsAdapterData } from "./analytics_fixture";
import { insertInstance } from "./instance_fixture";
import { fixtureTemplate, useTemplateRegistry } from "./helpers/template_registry.helpers";

// Observation by age (ADR-108, PRD strategic-cycles §7, issue #425): every Publication of a Strategic Cycle is read
// at 7 days and at the cycle's Observation period, whatever its Template declares; the cycle derives its maturity and
// its Measurement coverage from the observations. Driven with the simulated clock, the collection tick and a stub
// Analytics Adapter whose answers each test chooses.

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
  "../strategic_cycle_observations.ts": () => import("../strategic_cycle_observations.js"),
};

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const INSTANCE_ID = "openclaw-observation";
const TARGET = "instagram:example";
const TEMPLATE = fixtureTemplate("@test/observed", {
  missionTypes: [
    // The Template asks for a single reading at day 1: a cycle Publication is still read at 7 days and its Observation period.
    { type: "make_short", label: "Short", payload: "{}", agentsMd: "a.md", publish: { kind: "image" }, analytics: { collect: [1] } },
    { type: "make_week", label: "Week", payload: "{}", agentsMd: "b.md", publish: { kind: "image" }, analytics: { collect: [7] } },
    { type: "make_plain", label: "Plain", payload: "{}", agentsMd: "c.md", publish: { kind: "image" } },
  ],
} as never);
useTemplateRegistry([INSTANCE_ID], [TEMPLATE]);

const OWNER = { name: "Owner", email: "o@example.com", tokenIdentifier: "test|observation", subject: "observation-owner" };

/** What the stub adapter answers on the next readings. */
let answer: () => AnalyticsResult;
const taken = (views: number): AnalyticsResult => ({ ok: true, reading: { status: "taken", metrics: { views } } });
const failing: AnalyticsResult = { ok: false, error: "Service answered 503" };
const gone: AnalyticsResult = { ok: true, reading: { status: "unavailable", reason: "Post not found at the service" } };

function stubAdapter(): AnalyticsAdapter {
  return {
    id: "stub",
    name: "Stub",
    contractVersion: ANALYTICS_CONTRACT_VERSION,
    needs: "externalId",
    earliestDelayMs: 0,
    async read() {
      return answer();
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-01T10:00:00Z"));
  stub.adapter = stubAdapter();
  answer = () => taken(100);
});

afterEach(() => {
  vi.useRealTimers();
});

async function setup(options: { adapter?: AnalyticsAdapterData | null } = {}) {
  const t = convexTest(schema, modules);
  await installPostiz(t);
  if (options.adapter !== null) await installAnalyticsAdapter(t, options.adapter ?? POSTIZ_ANALYTICS);
  await t.run(async (ctx) => {
    const now = new Date().toISOString();
    await insertInstance(ctx, { jobId: `job-${INSTANCE_ID}`, status: "running", createdAt: now, openclawId: INSTANCE_ID, updatedAt: now, userId: OWNER.tokenIdentifier });
  });
  const owner = t.withIdentity(OWNER);
  await owner.mutation(api.publishers.save, { instanceId: INSTANCE_ID, adapter: "postiz", url: "https://postiz.example.com", apiKey: "secret" });
  await owner.mutation(api.publishers.addChannel, {
    adapter: "postiz",
    instanceId: INSTANCE_ID,
    channelId: "ch-1",
    channelName: "Example",
    channelService: "instagram",
    channelProfile: "example",
  });

  const cycle = async (observationDays: number, status: "active" | "closed" = "active") =>
    await t.run(async (ctx) =>
      ctx.db.insert("strategicCycles", {
        ownerId: OWNER.subject,
        instanceId: INSTANCE_ID,
        number: 1,
        status,
        configuration: { cycleDurationDays: 7, observationDays, productionTargets: [], timezone: "UTC" },
        createdAt: Date.now(),
      }),
    );

  /** A Publication of a Mission (of `cycleId` when given), pending until `publish`. */
  const publication = async (opts: { cycleId?: Id<"strategicCycles">; type?: string } = {}) => {
    const now = Date.now();
    const publicationId = await t.run(async (ctx) => {
      const missionId = await ctx.db.insert("missions", {
        ownerId: OWNER.subject,
        instanceId: INSTANCE_ID,
        templateId: "@test/observed",
        type: opts.type ?? "make_short",
        payload: { publishTargets: [TARGET] },
        status: "approved",
        ...(opts.cycleId ? { strategicCycleId: opts.cycleId } : {}),
        createdAt: now,
        updatedAt: now,
      } as never);
      return await ctx.db.insert("publications", {
        missionId,
        instanceId: INSTANCE_ID,
        target: TARGET,
        status: "pending",
        externalId: `post-${now}`,
        attemptContext: { adapter: "postiz", url: "https://postiz.example.com", channelId: "ch-1", publishable: { kind: "image", caption: "hi" } },
        createdAt: now,
        updatedAt: now,
      });
    });
    const publish = () => t.mutation(internal.publications.finish, { publicationId, status: "published" });
    const delays = async () => (await owner.query(api.analytics.forPublication, { publicationId }))!.snapshots.map((s) => s.delayMs);
    return { publicationId, publish, delays };
  };

  const tick = () => t.action(internal.analytics_node.collectDue, {});
  /** Advances the simulated clock in steps, ticking the collection like the cron. */
  const advance = async (ms: number, step = 6 * HOUR) => {
    for (let elapsed = 0; elapsed < ms; elapsed += step) {
      vi.advanceTimersByTime(Math.min(step, ms - elapsed));
      await tick();
    }
  };
  const observations = (cycleId: Id<"strategicCycles">) => owner.query(api.strategic_cycle_observations.forCycle, { cycleId });
  const setStatus = (cycleId: Id<"strategicCycles">, status: "active" | "closed") => t.run(async (ctx) => ctx.db.patch(cycleId, { status }));
  return { t, owner, cycle, publication, advance, observations, setStatus };
}

describe("Readings of cycle Publications (issue #425)", () => {
  it("reads a cycle Publication at 7 days and at the Observation period despite the Template's delays", async () => {
    const s = await setup();
    const cycleId = await s.cycle(14);
    const p = await s.publication({ cycleId });
    await p.publish();
    await s.advance(15 * DAY);
    expect(await p.delays()).toEqual([1 * DAY, 7 * DAY, 14 * DAY]);
  });

  it("reads once when the Template already reads at day 7 and the Observation period is 7", async () => {
    const s = await setup();
    const cycleId = await s.cycle(7);
    const p = await s.publication({ cycleId, type: "make_week" });
    await p.publish();
    await s.advance(15 * DAY);
    expect(await p.delays()).toEqual([7 * DAY]);
  });

  it("keeps the Template's delays for a Publication outside any cycle", async () => {
    const s = await setup();
    const p = await s.publication();
    await p.publish();
    await s.advance(15 * DAY);
    expect(await p.delays()).toEqual([1 * DAY]);
  });
});

describe("Observations of a cycle (issue #425)", () => {
  it("observes a cycle Publication at day 7 (provisional) and at its Observation period (mature)", async () => {
    const s = await setup();
    const cycleId = await s.cycle(14);
    const p = await s.publication({ cycleId });
    await p.publish();
    const publishedAt = Date.now();
    await s.advance(17 * DAY, HOUR);
    const view = (await s.observations(cycleId))!;
    expect(view.publications).toHaveLength(1);
    const [observed] = view.publications;
    expect(observed.publicationId).toBe(p.publicationId);
    expect(observed.provisional?.state).toBe("observed");
    expect(observed.mature.state).toBe("observed");
    if (observed.mature.state === "observed") expect(observed.mature.takenAt - publishedAt).toBeLessThan(14 * DAY + HOUR);
  });

  it("makes the day-7 reading mature when the Observation period is 7", async () => {
    const s = await setup();
    const cycleId = await s.cycle(7, "closed");
    const p = await s.publication({ cycleId });
    await p.publish();
    await s.advance(10 * DAY);
    const view = (await s.observations(cycleId))!;
    expect(view.publications[0].provisional).toBeUndefined();
    expect(view.publications[0].mature.state).toBe("observed");
    expect(view).toMatchObject({ mature: true, coverage: { measured: 1, published: 1 } });
  });

  it("is pending, and the cycle not mature, while the window is open", async () => {
    const s = await setup();
    const cycleId = await s.cycle(14, "closed");
    const p = await s.publication({ cycleId });
    await p.publish();
    await s.advance(8 * DAY);
    const view = (await s.observations(cycleId))!;
    expect(view.publications[0].provisional?.state).toBe("observed");
    expect(view.publications[0].mature.state).toBe("pending");
    expect(view).toMatchObject({ mature: false, coverage: { measured: 0, published: 1 } });
  });

  it("is missed when the readings fail past the window, and a later success is not the observation", async () => {
    const s = await setup();
    const cycleId = await s.cycle(7, "closed");
    const p = await s.publication({ cycleId });
    await p.publish();
    answer = () => failing;
    await s.advance(10 * DAY);
    answer = () => taken(500);
    await s.advance(1 * DAY);
    expect(await p.delays()).toContain(7 * DAY);
    const view = (await s.observations(cycleId))!;
    expect(view.publications[0].mature.state).toBe("missed");
    expect(view).toMatchObject({ mature: true, coverage: { measured: 0, published: 1 } });
  });

  it("is unavailable when the service no longer knows the post", async () => {
    const s = await setup();
    const cycleId = await s.cycle(14, "closed");
    const p = await s.publication({ cycleId });
    await p.publish();
    answer = () => gone;
    await s.advance(2 * DAY);
    const view = (await s.observations(cycleId))!;
    expect(view.publications[0].provisional?.state).toBe("unavailable");
    expect(view.publications[0].mature.state).toBe("unavailable");
    expect(view.mature).toBe(true);
  });

  it("is unsupported when no adapter measures the channel, or the Mission type is not measured", async () => {
    const s = await setup({ adapter: null });
    const cycleId = await s.cycle(14, "closed");
    const unlinked = await s.publication({ cycleId });
    await unlinked.publish();
    const plain = await s.publication({ cycleId, type: "make_plain" });
    await plain.publish();
    const view = (await s.observations(cycleId))!;
    expect(view.publications.map((x) => [x.provisional?.state, x.mature.state])).toEqual([
      ["unsupported", "unsupported"],
      ["unsupported", "unsupported"],
    ]);
    expect(view).toMatchObject({ mature: true, coverage: { measured: 0, published: 2 } });
  });

  it("is unsupported at an age the adapter cannot read yet", async () => {
    const s = await setup({ adapter: { ...POSTIZ_ANALYTICS, earliestDelayMs: 10 * DAY } });
    const cycleId = await s.cycle(14, "closed");
    const p = await s.publication({ cycleId });
    await p.publish();
    await s.advance(17 * DAY);
    const view = (await s.observations(cycleId))!;
    expect(view.publications[0].provisional?.state).toBe("unsupported");
    expect(view.publications[0].mature.state).toBe("observed");
  });

  it("reads no performance data for a cycle without Publication", async () => {
    const s = await setup();
    const cycleId = await s.cycle(7, "closed");
    // A Publication never published is not one of the cycle's published Publications.
    await s.publication({ cycleId });
    const view = (await s.observations(cycleId))!;
    expect(view.publications).toEqual([]);
    expect(view.coverage).toBeNull();
  });

  it("only counts the Publications of the cycle's Missions", async () => {
    const s = await setup();
    const cycleId = await s.cycle(7, "closed");
    const outside = await s.publication();
    await outside.publish();
    const other = await s.publication({ cycleId: await s.cycle(7, "closed") });
    await other.publish();
    expect((await s.observations(cycleId))!.publications).toEqual([]);
  });

  it("is reopened by a Late publication, then mature again once it is observed", async () => {
    const s = await setup();
    const cycleId = await s.cycle(7, "active");
    const first = await s.publication({ cycleId });
    await first.publish();
    await s.advance(10 * DAY);
    expect((await s.observations(cycleId))!.mature).toBe(false);
    await s.setStatus(cycleId, "closed");
    expect((await s.observations(cycleId))!).toMatchObject({ mature: true, coverage: { measured: 1, published: 1 } });
    const late = await s.publication({ cycleId });
    await late.publish();
    expect((await s.observations(cycleId))!).toMatchObject({ mature: false, coverage: { measured: 1, published: 2 } });
    await s.advance(10 * DAY);
    expect((await s.observations(cycleId))!).toMatchObject({ mature: true, coverage: { measured: 2, published: 2 } });
  });

  it("is not readable by another user", async () => {
    const s = await setup();
    const cycleId = await s.cycle(7);
    const stranger = s.t.withIdentity({ ...OWNER, tokenIdentifier: "test|stranger", subject: "stranger" });
    expect(await stranger.query(api.strategic_cycle_observations.forCycle, { cycleId })).toBeNull();
  });
});
