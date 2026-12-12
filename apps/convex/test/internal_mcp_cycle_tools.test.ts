import { beforeEach, describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import { api } from "../_generated/api";
import schema from "../schema";
import type { Id } from "../_generated/dataModel";
import { generateAgentToken } from "../internal_mcp/agent_token";
import { insertInstance } from "./instance_fixture";
import { installPostiz } from "./postiz_fixture";
import { installAnalyticsAdapter, POSTIZ_ANALYTICS } from "./analytics_fixture";
import { fixtureTemplate, useTemplateRegistry } from "./helpers/template_registry.helpers";

// Issue #428: the cycle-aware analytics tools of the Strategy Agent, called the way the Agent calls them (over the
// Internal MCP, with a Run in progress). They read as of the Run's start and filter by Strategic Cycle.

process.env.DASHBOARD_URL = "http://localhost:3001";
process.env.BETTER_AUTH_SECRET = "test-better-auth-secret";
process.env.BROKER_URL = "http://localhost:4000";
process.env.BROKER_KEY_ID = "test-broker-key";
process.env.BROKER_SECRET = "test-broker-secret";
process.env.OPENCLAW_CONTROL_URL = "http://localhost:4001";
process.env.OPENCLAW_CONTROL_KEY_ID = "test-control-key";
process.env.OPENCLAW_CONTROL_SECRET = "test-control-secret";

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../http.ts": () => import("../http.js"),
  "../internal_mcp/server.ts": () => import("../internal_mcp/server.js"),
  "../internal_mcp/http.ts": () => import("../internal_mcp/http.js"),
  "../publishers.ts": () => import("../publishers.js"),
  "../instances.ts": () => import("../instances.js"),
};

const PROJECT = "project-a";
const OTHER_PROJECT = "project-b";
const STRATEGIST = "example/strategist";
const OWNER = { name: "Owner", email: "o@e.com", tokenIdentifier: "test|owner", subject: "owner" };
const DAY = 24 * 3_600_000;
const TARGET = "instagram:me";

useTemplateRegistry(
  [PROJECT, OTHER_PROJECT],
  [fixtureTemplate(STRATEGIST, { mcpServers: [{ name: "opengroow", transport: "streamable-http", url: "", internal: { tools: ["get_analytics_summary", "list_publications", "list_production_recipes"] } }] })],
);

let t: ReturnType<typeof convexTest>;
beforeEach(() => {
  t = convexTest(schema, modules);
});

/** The Strategy Agent of a Project with a Run that started `runStartedDaysAgo` days ago. */
async function seedAgent(projectId: string, runStartedDaysAgo = 0) {
  const token = generateAgentToken(projectId, STRATEGIST);
  await t.run(async (ctx) => {
    const now = Date.now();
    await insertInstance(ctx, { jobId: `job-${projectId}`, status: "running", runtimeStatus: "linked", runtimeReady: true, createdAt: new Date().toISOString(), openclawId: projectId, updatedAt: new Date().toISOString(), userId: OWNER.tokenIdentifier });
    await ctx.db.insert("projectAgents", { instanceId: projectId, templateId: STRATEGIST, status: "active", mcpServerKeys: ["opengroow"], config: { apiKey: token }, createdAt: now, updatedAt: now });
    const missionId = await ctx.db.insert("missions", { ownerId: "owner", instanceId: projectId, templateId: STRATEGIST, type: "report", payload: {}, status: "doing", createdAt: now, updatedAt: now });
    await ctx.db.insert("runs", { missionId, ownerId: "owner", instanceId: projectId, templateId: STRATEGIST, agentName: "a", sessionKey: `s-${projectId}`, status: "running", createdAt: now - runStartedDaysAgo * DAY, updatedAt: now } as never);
  });
  return token;
}

async function seedPublishing() {
  await installPostiz(t);
  await installAnalyticsAdapter(t, POSTIZ_ANALYTICS);
  const owner = t.withIdentity(OWNER);
  await owner.mutation(api.publishers.save, { instanceId: PROJECT, adapter: "postiz", url: "https://postiz.example.com", apiKey: "secret" });
  await owner.mutation(api.publishers.addChannel, { adapter: "postiz", instanceId: PROJECT, channelId: "ch-1", channelName: "My IG", channelService: "instagram", channelProfile: "me" });
}

async function seedCycle(opts: { number?: number; status?: "active" | "closed" | "cancelled"; observationDays?: number; instanceId?: string } = {}) {
  return await t.run(async (ctx) =>
    ctx.db.insert("strategicCycles", {
      ownerId: "owner",
      instanceId: opts.instanceId ?? PROJECT,
      number: opts.number ?? 1,
      status: opts.status ?? "closed",
      configuration: { cycleDurationDays: 7, observationDays: opts.observationDays ?? 14, productionTargets: [], timezone: "UTC" },
      createdAt: Date.now() - 60 * DAY,
    } as never),
  );
}

/** A published Publication `ageDays` old, with Snapshots taken `readings[i].afterDays` after publication. */
async function seedPublication(o: { ageDays: number; cycleId?: Id<"strategicCycles">; readings?: { afterDays: number; metrics: Record<string, number> }[]; name?: string }) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const publishedAt = now - o.ageDays * DAY;
    const missionId = await ctx.db.insert("missions", {
      ownerId: "owner", instanceId: PROJECT, templateId: "example/writer", type: "make_image", name: o.name ?? "Post",
      payload: {}, lastArtifact: { publishable: { kind: "video", videoUrl: "https://cdn.example.com/v.mp4", caption: "c", title: o.name ?? "Post" } },
      status: "done", createdAt: publishedAt, updatedAt: publishedAt, ...(o.cycleId ? { strategicCycleId: o.cycleId } : {}),
    } as never);
    const publicationId = await ctx.db.insert("publications", { missionId, instanceId: PROJECT, target: TARGET, status: "published", externalId: "p", externalUrl: "https://example.com/p/1", createdAt: publishedAt, updatedAt: publishedAt } as never);
    await ctx.db.insert("publicationAnalytics", { publicationId, postSeries: 0, instanceId: PROJECT, adapter: "postiz-analytics", publisherAdapter: "postiz", publishedAt, delays: [7 * DAY, 14 * DAY], taken: 0, state: "waiting", nextAt: publishedAt + 7 * DAY, done: false, updatedAt: now });
    for (const reading of o.readings ?? []) {
      await ctx.db.insert("performanceSnapshots", { publicationId, postSeries: 0, instanceId: PROJECT, delayMs: reading.afterDays * DAY, takenAt: publishedAt + reading.afterDays * DAY, metrics: reading.metrics, adapter: "postiz-analytics", source: "adapter" });
    }
    return { publicationId, missionId };
  });
}

async function result(token: string, name: string, args: unknown = {}) {
  const response = await t.fetch("/internal-mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const body = await response.json();
  return { isError: body.result.isError as boolean, text: body.result.content[0].text as string, json: () => JSON.parse(body.result.content[0].text) };
}

describe("Tools read as of the Run's start", () => {
  it("ignores a Publication published after the Run started", async () => {
    const token = await seedAgent(PROJECT, 2);
    await seedPublishing();
    await seedPublication({ ageDays: 5, name: "Before", readings: [{ afterDays: 1, metrics: { views: 10 } }] });
    await seedPublication({ ageDays: 1, name: "After", readings: [] });
    const out = (await result(token, "list_publications")).json();
    expect(out.publications.map((p: { missionName: string }) => p.missionName)).toEqual(["Before"]);
  });

  it("ignores a reading taken after the Run started, in the list and in the summary", async () => {
    const token = await seedAgent(PROJECT, 2);
    await seedPublishing();
    await seedPublication({ ageDays: 5, readings: [{ afterDays: 1, metrics: { views: 10 } }, { afterDays: 4, metrics: { views: 999 } }] });
    const list = (await result(token, "list_publications")).json();
    expect(list.publications[0].measurements[0].metrics.views).toBe(10);
    const summary = (await result(token, "get_analytics_summary")).json();
    expect(summary.adapters[0].groups[0].metrics.views).toBe(10);
  });

  it("ages Publications as of the Run's start, not as of the read", async () => {
    const token = await seedAgent(PROJECT, 2);
    await seedPublishing();
    await seedPublication({ ageDays: 5.5, readings: [] });
    expect((await result(token, "list_publications")).json().publications[0].ageDays).toBe(3);
  });

  it("clamps an explicit period to the Run's start", async () => {
    const token = await seedAgent(PROJECT, 2);
    await seedPublishing();
    await seedPublication({ ageDays: 1, readings: [] });
    const out = (await result(token, "list_publications", { from: Date.now() - 5 * DAY, to: Date.now() })).json();
    expect(out.publications).toEqual([]);
    expect(out.to).toBeLessThanOrEqual(Date.now() - 2 * DAY + 1000);
  });
});

describe("Cycle filter", () => {
  async function cycleWithTwoPosts() {
    const cycleId = await seedCycle({ observationDays: 14 });
    await seedPublishing();
    await seedPublication({ ageDays: 30, cycleId, name: "In cycle", readings: [{ afterDays: 7.5, metrics: { views: 100 } }, { afterDays: 14.5, metrics: { views: 300 } }] });
    await seedPublication({ ageDays: 30, name: "Outside", readings: [{ afterDays: 7.5, metrics: { views: 5000 } }] });
    return cycleId;
  }

  it("lists only the Publications of the cycle, each with its provisional and mature observations", async () => {
    const token = await seedAgent(PROJECT);
    const cycleId = await cycleWithTwoPosts();
    const out = (await result(token, "list_publications", { cycleId })).json();
    expect(out.cycle).toMatchObject({ number: 1, status: "closed", observationDays: 14 });
    expect(out.publications).toHaveLength(1);
    const [post] = out.publications;
    expect(post.missionName).toBe("In cycle");
    expect(post.observations.provisional).toMatchObject({ ageDays: 7, state: "observed", measurements: [{ adapter: "postiz-analytics", metrics: { views: 100 } }] });
    expect(post.observations.mature).toMatchObject({ ageDays: 14, state: "observed", measurements: [{ adapter: "postiz-analytics", metrics: { views: 300 } }] });
  });

  it("summarizes the cycle by age, adapter and platform, with its maturity and coverage", async () => {
    const token = await seedAgent(PROJECT);
    const cycleId = await cycleWithTwoPosts();
    const out = (await result(token, "get_analytics_summary", { cycleId })).json();
    expect(out.cycle).toMatchObject({ number: 1, status: "closed" });
    expect(out.maturity).toEqual({ mature: true, coverage: { measured: 1, published: 1 } });
    expect(out.ages.map((a: { kind: string; ageDays: number }) => [a.kind, a.ageDays])).toEqual([["provisional", 7], ["mature", 14]]);
    const mature = out.ages[1];
    expect(mature.observations).toMatchObject({ observed: 1, pending: 0, missed: 0 });
    expect(mature.adapters[0].platforms[0]).toMatchObject({ platform: "instagram", publications: 1, measured: 1 });
    expect(mature.adapters[0].platforms[0].metrics.views.sum).toBe(300);
    expect(out.ages[0].adapters[0].platforms[0].metrics.views.sum).toBe(100);
  });

  it("does not use a cumulative reading taken after the observation window as the observation", async () => {
    const token = await seedAgent(PROJECT);
    const cycleId = await seedCycle({ observationDays: 14 });
    await seedPublishing();
    await seedPublication({ ageDays: 30, cycleId, readings: [{ afterDays: 7.5, metrics: { views: 100 } }, { afterDays: 20, metrics: { views: 9000 } }] });
    const [post] = (await result(token, "list_publications", { cycleId })).json().publications;
    expect(post.observations.mature.state).toBe("missed");
    expect(post.observations.mature.measurements).toEqual([]);
  });

  it("sees a cycle as of the Run's start: a later reading is invisible and the window is still pending", async () => {
    const token = await seedAgent(PROJECT, 20);
    const cycleId = await seedCycle({ observationDays: 14, status: "active" });
    await seedPublishing();
    await seedPublication({ ageDays: 30.5, cycleId, readings: [{ afterDays: 7.5, metrics: { views: 100 } }, { afterDays: 14.5, metrics: { views: 300 } }] });
    const [post] = (await result(token, "list_publications", { cycleId })).json().publications;
    // At the Run's start the Publication was 10 days old.
    expect(post.ageDays).toBe(10);
    expect(post.observations.provisional.state).toBe("observed");
    expect(post.observations.mature.state).toBe("pending");
    const summary = (await result(token, "get_analytics_summary", { cycleId })).json();
    expect(summary.maturity.mature).toBe(false);
  });

  it("ignores a Publication of the cycle published after the Run started", async () => {
    const token = await seedAgent(PROJECT, 2);
    const cycleId = await seedCycle({ status: "active" });
    await seedPublishing();
    await seedPublication({ ageDays: 1, cycleId, readings: [] });
    expect((await result(token, "list_publications", { cycleId })).json().publications).toEqual([]);
    expect((await result(token, "get_analytics_summary", { cycleId })).json().maturity.coverage).toBeNull();
  });

  it("says a cancelled cycle is cancelled", async () => {
    const token = await seedAgent(PROJECT);
    const cycleId = await seedCycle({ status: "cancelled" });
    expect((await result(token, "get_analytics_summary", { cycleId })).json().cycle.status).toBe("cancelled");
  });

  it("refuses a cycle of another Project and an unknown identifier", async () => {
    const token = await seedAgent(PROJECT);
    const foreign = await seedCycle({ instanceId: OTHER_PROJECT });
    for (const cycleId of [foreign, "nonsense"]) {
      const out = await result(token, "list_publications", { cycleId });
      expect(out.isError).toBe(true);
      expect(out.text).toMatch(/cycle/i);
    }
  });

  it("does not combine a cycle with a period or a recipe grouping", async () => {
    const token = await seedAgent(PROJECT);
    const cycleId = await seedCycle();
    expect((await result(token, "get_analytics_summary", { cycleId, days: 7 })).isError).toBe(true);
    expect((await result(token, "get_analytics_summary", { cycleId, groupBy: "recipe" })).isError).toBe(true);
    expect((await result(token, "list_publications", { cycleId, from: 1, to: 2 })).isError).toBe(true);
  });

  it("keeps the period arguments without a cycle", async () => {
    const token = await seedAgent(PROJECT);
    await seedPublishing();
    await seedPublication({ ageDays: 20, readings: [] });
    expect((await result(token, "list_publications", { days: 7 })).json().publications).toEqual([]);
    expect((await result(token, "list_publications", { days: 30 })).json().publications).toHaveLength(1);
  });
});
