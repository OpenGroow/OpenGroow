import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { insertInstance } from "./instance_fixture";
import { fixtureTemplate, installTemplateRegistry, loadFixtureTemplate, repoPackageTemplate } from "./helpers/template_registry.helpers";

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../commands.ts": () => import("../commands.js"),
  "../commands_node.ts": () => import("../commands_node.js"),
  "../events.ts": () => import("../events.js"),
  "../instances.ts": () => import("../instances.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../sources.ts": () => import("../sources.js"),
  "../jobs.ts": () => import("../jobs.js"),
  "../manual_source_intake.ts": () => import("../manual_source_intake.js"),
  "../source_enrichment_jobs.ts": () => import("../source_enrichment_jobs.js"),
  "../source_jobs.ts": () => import("../source_jobs.js"),
  "../runs.ts": () => import("../runs.js"),
  "../recipe_generation.ts": () => import("../recipe_generation.js"),
  "../score_jobs.ts": () => import("../score_jobs.js"),
  "../source_scoring.ts": () => import("../source_scoring.js"),
};

const INSTANCE = "project-manual-source";
const OTHER_INSTANCE = "project-other-owner";
const TEMPLATE = "enrichment-fixture";
const OWNER = { name: "Owner", email: "owner@example.com", tokenIdentifier: "test|manual-owner", subject: "manual-owner" };
const STRANGER = { name: "Stranger", email: "stranger@example.com", tokenIdentifier: "test|manual-stranger", subject: "manual-stranger" };
const NOW = 1_800_000_000_000;
const URL = "https://www.instagram.com/reel/ManualPost123/";
const modulesForTest = modules;
let restoreRegistry: () => void;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  restoreRegistry = installTemplateRegistry([INSTANCE, OTHER_INSTANCE], [loadFixtureTemplate(TEMPLATE), repoPackageTemplate("source")]);
});
afterEach(() => {
  vi.useRealTimers();
  restoreRegistry();
});

async function seedInstance(t: ReturnType<typeof convexTest>, instanceId = INSTANCE, userId = OWNER.subject) {
  const now = new Date().toISOString();
  await t.run((ctx) => insertInstance(ctx, {
    jobId: `job-${instanceId}`,
    status: "running",
    runtimeStatus: "linked",
    runtimeReady: true,
    createdAt: now,
    openclawId: instanceId,
    updatedAt: now,
    userId,
  }));
}

async function activate(t: ReturnType<typeof convexTest>, templateId = TEMPLATE, instanceId = INSTANCE) {
  await t.mutation(internal.project_agents.upsert, { instanceId, templateId, status: "active", workspaceKey: "workspace-example", openclawAgentName: "agent-example" });
}

const allSources = (t: ReturnType<typeof convexTest>) => t.run((ctx) => ctx.db.query("sources").collect());

describe("manual Source URL intake", () => {
  it("rejects malformed, unsupported-host, and non-publication URLs without fetching or inserting", async () => {
    const t = convexTest(schema, modulesForTest);
    await seedInstance(t);
    await activate(t);
    const owner = t.withIdentity(OWNER);
    await expect(owner.mutation(api.manual_source_intake.submitManualUrl, { instanceId: INSTANCE, url: "not a URL" })).rejects.toThrow(/complete publication URL/i);
    await expect(owner.mutation(api.manual_source_intake.submitManualUrl, { instanceId: INSTANCE, url: "https://example.com/post/1" })).rejects.toThrow(/supported publication URL/i);
    await expect(owner.mutation(api.manual_source_intake.submitManualUrl, { instanceId: INSTANCE, url: "https://instagram.com/example-profile/" })).rejects.toThrow(/supported publication URL/i);
    expect(await allSources(t)).toHaveLength(0);
  });

  // Only a `ConvexError` reaches the user in production: other messages are redacted.
  it("refuses with a message the user receives", async () => {
    const t = convexTest(schema, modulesForTest);
    await seedInstance(t);
    await activate(t);
    const refusal = (url: string) =>
      t.withIdentity(OWNER).mutation(api.manual_source_intake.submitManualUrl, { instanceId: INSTANCE, url }).then(
        () => "accepted",
        (error: unknown) => (error instanceof ConvexError ? String(error.data) : "redacted"),
      );
    expect(await refusal("not a URL")).toMatch(/complete publication URL/);
    expect(await refusal("http://instagram.com/reel/ManualPost123/")).toMatch(/HTTPS/);
    expect(await refusal("https://example.com/post/1")).toMatch(/supported publication URL/);
    restoreRegistry();
    restoreRegistry = installTemplateRegistry([INSTANCE], [loadFixtureTemplate(TEMPLATE), fixtureTemplate("@opengroow/source")]);
    expect(await refusal(URL)).toMatch(/Update the Source Agent/);
  });

  it("deduplicates across the Project, including a Source written by another Agent", async () => {
    const t = convexTest(schema, modulesForTest);
    await seedInstance(t);
    await activate(t);
    const existingId = await t.run((ctx) => ctx.db.insert("sources", {
      instanceId: INSTANCE,
      ownerId: OWNER.subject,
      templateId: "automated-agent",
      sourceId: "instagram-reel",
      label: "Social post",
      family: "social-video",
      status: "ready",
      origin: "https://instagram.com/p/ManualPost123/",
      originKey: "instagram/ManualPost123",
      capturedAt: NOW - 10,
      createdAt: NOW - 10,
      marketing: { summary: "Collected by an Agent" },
      analysis: { hook: "Example" },
    }));
    const duplicate = await t.withIdentity(OWNER).mutation(api.manual_source_intake.submitManualUrl, { instanceId: INSTANCE, url: "https://instagram.com/p/ManualPost123/?utm_source=example" });
    expect(duplicate.duplicate).toBe(true);
    expect(duplicate.sourceId).toBe(existingId);
    expect(await allSources(t)).toHaveLength(1);
    expect(await t.run((ctx) => ctx.db.query("runs").collect())).toHaveLength(0);
  });

  it("enforces Project ownership and the HTTPS declared host boundary", async () => {
    const t = convexTest(schema, modulesForTest);
    await seedInstance(t);
    await seedInstance(t, OTHER_INSTANCE, STRANGER.subject);
    await activate(t);
    await expect(t.withIdentity(STRANGER).mutation(api.manual_source_intake.submitManualUrl, { instanceId: INSTANCE, url: URL })).rejects.toThrow();
    await expect(t.withIdentity(OWNER).mutation(api.manual_source_intake.submitManualUrl, { instanceId: INSTANCE, url: "http://instagram.com/reel/ManualPost123/" })).rejects.toThrow(/HTTPS/i);
    await expect(t.withIdentity(OWNER).mutation(api.manual_source_intake.submitManualUrl, { instanceId: INSTANCE, url: "https://instagram.com.evil.example/reel/ManualPost123/" })).rejects.toThrow(/supported publication URL/i);
    expect(await allSources(t)).toHaveLength(0);
  });

  it("includes an analysed manual Source in the existing Project scoring Job", async () => {
    const t = convexTest(schema, modulesForTest);
    await seedInstance(t);
    await activate(t);
    const submitted = await t.withIdentity(OWNER).mutation(api.manual_source_intake.submitManualUrl, { instanceId: INSTANCE, url: URL });
    await t.run((ctx) => ctx.db.patch(submitted.sourceId, { status: "ready", marketing: { summary: "A useful example" }, analysis: { postUrl: URL } }));
    await activate(t, "@opengroow/source");

    const job = await t.run(async (ctx) => (await ctx.db.query("jobs").collect()).find((row) => row.type === "source_scoring") ?? null);
    expect(job).not.toBeNull();
    await t.withIdentity(OWNER).mutation(api.score_jobs.runNow, { jobId: job!._id });
    const scored = await t.run((ctx) => ctx.db.get(job!._id));
    expect((scored?.runtime as { inFlightBatch?: { sourceIds: Id<"sources">[] } }).inFlightBatch?.sourceIds).toEqual([submitted.sourceId]);
  });
});
