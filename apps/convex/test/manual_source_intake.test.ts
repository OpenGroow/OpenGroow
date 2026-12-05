import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { insertInstance } from "./instance_fixture";
import { installTemplateRegistry, loadFixtureTemplate, repoPackageTemplate } from "./helpers/template_registry.helpers";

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
  "../manual_source_runs.ts": () => import("../manual_source_runs.js"),
  "../source_jobs.ts": () => import("../source_jobs.js"),
  "../runs.ts": () => import("../runs.js"),
  "../recipe_generation.ts": () => import("../recipe_generation.js"),
  "../score_jobs.ts": () => import("../score_jobs.js"),
  "../source_scoring.ts": () => import("../source_scoring.js"),
};

const INSTANCE = "project-manual-source";
const OTHER_INSTANCE = "project-other-owner";
const TEMPLATE = "sources-fixture";
const OWNER = { name: "Owner", email: "owner@example.com", tokenIdentifier: "test|manual-owner", subject: "manual-owner" };
const STRANGER = { name: "Stranger", email: "stranger@example.com", tokenIdentifier: "test|manual-stranger", subject: "manual-stranger" };
const NOW = 1_800_000_000_000;
const URL = "https://www.instagram.com/reel/ManualPost123/";
const modulesForTest = modules;
let restoreRegistry: () => void;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  restoreRegistry = installTemplateRegistry([INSTANCE, OTHER_INSTANCE], [loadFixtureTemplate(TEMPLATE)]);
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

function customEnrichmentTemplate() {
  const base = loadFixtureTemplate(TEMPLATE);
  return {
    ...base,
    manifest: {
      ...base.manifest,
      sources: base.manifest.sources?.map((row) => {
        const { platform: _platform, ...rest } = row;
        return row.type === "reel"
          ? { ...row, platform: { name: "Instagram", pageHosts: ["instagram.com"], originPattern: "^instagram\\.com/(?:[^/]+/)?(?:p|reels?|tv)/([A-Za-z0-9_-]+)" } }
          : rest;
      }),
    },
  } as typeof base;
}

describe("manual Source URL intake", () => {
  it("creates one Processing Source and a Mission-free standalone Run", async () => {
    const t = convexTest(schema, modulesForTest);
    await seedInstance(t);
    await activate(t);

    const submitted = await t.withIdentity(OWNER).mutation(api.manual_source_intake.submitManualUrl, { instanceId: INSTANCE, url: URL });
    const source = (await allSources(t))[0]!;
    const runId = source.runId as Id<"runs">;
    const run = await t.run((ctx) => ctx.db.get(runId));

    expect(submitted).toEqual({ sourceId: source._id, duplicate: false });
    expect(source).toMatchObject({ status: "processing", manualIntake: true, origin: URL, templateId: TEMPLATE, sourceId: "post" });
    expect(run).toMatchObject({ status: "pending", manualSourceIntake: { sourceId: source._id, declarationId: "post", url: URL, capturedAt: NOW } });
    expect(run).not.toHaveProperty("missionId");
    expect(run).not.toHaveProperty("jobId");
    expect(await t.run((ctx) => ctx.db.query("missions").take(10))).toEqual([]);
    const runs = await t.run((ctx) => ctx.db.query("runs").collect());
    expect(runs.filter((row) => "jobId" in row)).toHaveLength(0);
    const dispatch = await t.query(internal.manual_source_runs.loadDispatchInputs, { runId });
    expect(dispatch?.runFile).toContain(URL);
    expect(dispatch?.runFile).toContain("Instruction file: sources/post.md");
    expect(dispatch?.runFile).toContain('"const": "post"');
  });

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

  it("recognizes a TikTok video URL declared by a Project Agent", async () => {
    const t = convexTest(schema, modulesForTest);
    const base = loadFixtureTemplate(TEMPLATE);
    const tiktok = {
      ...base,
      manifest: {
        ...base.manifest,
        sources: base.manifest.sources?.map((row) => row.type === "post" ? {
          ...row,
          platform: { name: "TikTok", pageHosts: ["tiktok.com"], originPattern: "^tiktok\\.com/@[A-Za-z0-9._-]+/video/([0-9]+)$" },
        } : row),
      },
    } as typeof base;
    restoreRegistry();
    restoreRegistry = installTemplateRegistry([INSTANCE], [tiktok]);
    await seedInstance(t);
    await activate(t);

    const submitted = await t.withIdentity(OWNER).mutation(api.manual_source_intake.submitManualUrl, {
      instanceId: INSTANCE,
      url: "https://www.tiktok.com/@example/video/1234567890",
    });

    expect(submitted.duplicate).toBe(false);
    expect(await t.run((ctx) => ctx.db.get(submitted.sourceId))).toMatchObject({
      status: "processing",
      manualIntake: true,
      origin: "https://www.tiktok.com/@example/video/1234567890",
      originKey: "tiktok/1234567890",
    });
  });

  it("makes an inactive matching Agent submission Failed and retryable", async () => {
    const t = convexTest(schema, modulesForTest);
    await seedInstance(t);
    await t.mutation(internal.project_agents.upsert, {
      instanceId: INSTANCE,
      templateId: TEMPLATE,
      status: "inactive",
      workspaceKey: "workspace-example",
      openclawAgentName: "agent-example",
    });

    const submitted = await t.withIdentity(OWNER).mutation(api.manual_source_intake.submitManualUrl, { instanceId: INSTANCE, url: URL });
    expect(await t.run((ctx) => ctx.db.get(submitted.sourceId))).toMatchObject({
      status: "failed",
      manualIntake: true,
      ingestionError: "This Source needs an active Agent with a connected workspace before it can be processed.",
    });

    await activate(t);
    await t.withIdentity(OWNER).mutation(api.manual_source_intake.retry, { sourceId: submitted.sourceId });
    expect(await t.run((ctx) => ctx.db.get(submitted.sourceId))).toMatchObject({ status: "processing", manualIntake: true });
  });

  it("deduplicates across the Project, including a Source written by another Agent", async () => {
    const t = convexTest(schema, modulesForTest);
    await seedInstance(t);
    await activate(t);
    const existingId = await t.run((ctx) => ctx.db.insert("sources", {
      instanceId: INSTANCE,
      ownerId: OWNER.subject,
      templateId: "automated-agent",
      sourceId: "post",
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

  it("validates the Agent result before making the Source Ready", async () => {
    const t = convexTest(schema, modulesForTest);
    await seedInstance(t);
    await activate(t);
    const submitted = await t.withIdentity(OWNER).mutation(api.manual_source_intake.submitManualUrl, { instanceId: INSTANCE, url: URL });
    const source = (await allSources(t))[0]!;
    const runId = source.runId!;
    await t.run((ctx) => ctx.db.patch(runId, { status: "running" }));
    await t.mutation(internal.runs.markCompleted, {
      runId,
      result: { status: "success", summary: "Publication analyzed" },
      sources: [{
        id: submitted.sourceId,
        templateId: TEMPLATE,
        sourceId: "post",
        common: { origin: URL, capturedAt: NOW, marketing: { summary: "A useful example" } },
        analysis: { hook: "A clear opening" },
      }],
    });
    const ready = await t.run((ctx) => ctx.db.get(submitted.sourceId));
    expect(ready).toMatchObject({ status: "ready", marketing: { summary: "A useful example" }, analysis: { hook: "A clear opening" } });
  });

  it("includes a Ready manual Source in the existing Project scoring Job", async () => {
    const t = convexTest(schema, modulesForTest);
    restoreRegistry();
    restoreRegistry = installTemplateRegistry([INSTANCE], [loadFixtureTemplate(TEMPLATE), repoPackageTemplate("source")]);
    await seedInstance(t);
    await activate(t);
    const submitted = await t.withIdentity(OWNER).mutation(api.manual_source_intake.submitManualUrl, { instanceId: INSTANCE, url: URL });
    const source = (await allSources(t))[0]!;
    await t.run((ctx) => ctx.db.patch(source.runId!, { status: "running" }));
    await t.mutation(internal.runs.markCompleted, {
      runId: source.runId!,
      result: { status: "success", summary: "Publication analyzed" },
      sources: [{
        id: submitted.sourceId,
        templateId: TEMPLATE,
        sourceId: "post",
        common: { origin: URL, capturedAt: NOW, marketing: { summary: "A useful example" } },
        analysis: { hook: "A clear opening" },
      }],
    });
    await activate(t, "@opengroow/source");

    const job = await t.run(async (ctx) => (await ctx.db.query("jobs").collect()).find((row) => row.type === "source_scoring") ?? null);
    expect(job).not.toBeNull();
    await t.withIdentity(OWNER).mutation(api.score_jobs.runNow, { jobId: job!._id });
    const scored = await t.run(async (ctx) => ({
      run: (await ctx.db.query("runs").collect()).find((row) => "jobId" in row && row.jobId === job!._id),
      job: await ctx.db.get(job!._id),
    }));
    expect(scored.run && "jobId" in scored.run && scored.run.jobId).toBe(job!._id);
    expect((scored.job?.runtime as { inFlightBatch?: { sourceIds: Id<"sources">[] } }).inFlightBatch?.sourceIds).toEqual([submitted.sourceId]);
  });

  it("makes an inaccessible publication visibly Failed with the Agent's reason", async () => {
    const t = convexTest(schema, modulesForTest);
    await seedInstance(t);
    await activate(t);
    const submitted = await t.withIdentity(OWNER).mutation(api.manual_source_intake.submitManualUrl, { instanceId: INSTANCE, url: URL });
    const source = (await allSources(t))[0]!;
    await t.run((ctx) => ctx.db.patch(source.runId!, { status: "running" }));
    await t.mutation(internal.runs.markCompleted, {
      runId: source.runId!,
      result: { status: "failed", summary: "Publication is inaccessible", error: { code: "publication_unavailable", message: "The publication is private or deleted." } },
    });
    expect(await t.run((ctx) => ctx.db.get(submitted.sourceId))).toMatchObject({ status: "failed", ingestionError: "publication_unavailable: The publication is private or deleted." });
  });

  it("retries a failed manual Source immediately on the same row", async () => {
    const t = convexTest(schema, modulesForTest);
    await seedInstance(t);
    await activate(t);
    const owner = t.withIdentity(OWNER);
    const submitted = await owner.mutation(api.manual_source_intake.submitManualUrl, { instanceId: INSTANCE, url: URL });
    const original = (await allSources(t))[0]!;
    const originalRunId = original.runId!;
    await t.run((ctx) => ctx.db.patch(originalRunId, { status: "running" }));
    await t.mutation(internal.runs.markCompleted, {
      runId: originalRunId,
      result: { status: "failed", summary: "Publication is inaccessible", error: { code: "publication_unavailable", message: "The publication is private or deleted." } },
    });

    await owner.mutation(api.manual_source_intake.retry, { sourceId: submitted.sourceId });

    const [retried] = await allSources(t);
    expect(await allSources(t)).toHaveLength(1);
    expect(retried).toMatchObject({ _id: submitted.sourceId, status: "processing", manualIntake: true, origin: URL });
    expect(retried.ingestionError).toBeUndefined();
    expect(retried.runId).not.toBe(originalRunId);
    expect(await t.run((ctx) => ctx.db.get(retried.runId!))).toMatchObject({
      status: "pending",
      manualSourceIntake: { sourceId: submitted.sourceId, declarationId: "post", url: URL, capturedAt: NOW },
    });
    expect(await t.run((ctx) => ctx.db.query("missions").take(10))).toEqual([]);
  });

  it("resumes the same Source through the declared asynchronous enrichment", async () => {
    const t = convexTest(schema, { ...modulesForTest, "../manual_source_intake.ts": () => import("../manual_source_intake.js") });
    restoreRegistry();
    restoreRegistry = installTemplateRegistry([INSTANCE], [customEnrichmentTemplate()]);
    await seedInstance(t);
    await activate(t);
    const submitted = await t.withIdentity(OWNER).mutation(api.manual_source_intake.submitManualUrl, { instanceId: INSTANCE, url: URL });
    const source = (await allSources(t))[0]!;
    const firstRunId = source.runId!;
    await t.run((ctx) => ctx.db.patch(firstRunId, { status: "running" }));
    await t.mutation(internal.runs.markAwaitingJob, {
      runId: firstRunId,
      job: { serverName: "analysis-mcp", jobId: "job-1", summary: "Enriching publication", reviewQuestions: [], jobType: "analyze", sourceRef: submitted.sourceId },
    });
    expect(await t.run((ctx) => ctx.db.get(submitted.sourceId))).toMatchObject({ status: "processing" });
    await t.mutation(internal.source_jobs.resumeAfterEnrichment, {
      runId: firstRunId,
      sourceRef: submitted.sourceId,
      jobType: "analyze",
      outcome: { kind: "completed", output: { transcript: "A useful transcript" } },
    });
    const runs = await t.run((ctx) => ctx.db.query("runs").collect());
    const resumed = runs.find((row) => row.resumedFromRunId === firstRunId)!;
    expect(resumed).toMatchObject({ status: "pending", manualSourceIntake: { sourceId: submitted.sourceId, declarationId: "reel", enrichmentResumes: 1 } });
    const inputs = await t.query(internal.manual_source_runs.loadDispatchInputs, { runId: resumed._id });
    expect(inputs?.runFile).toContain("A useful transcript");
    expect(inputs?.runFile).toContain(submitted.sourceId);
  });

  it("marks an asynchronous enrichment failure on the Source", async () => {
    const t = convexTest(schema, modulesForTest);
    restoreRegistry();
    restoreRegistry = installTemplateRegistry([INSTANCE], [customEnrichmentTemplate()]);
    await seedInstance(t);
    await activate(t);
    const submitted = await t.withIdentity(OWNER).mutation(api.manual_source_intake.submitManualUrl, { instanceId: INSTANCE, url: URL });
    const source = (await allSources(t))[0]!;
    const runId = source.runId!;
    await t.run((ctx) => ctx.db.patch(runId, { status: "running" }));
    await t.mutation(internal.runs.markAwaitingJob, {
      runId,
      job: { serverName: "analysis-mcp", jobId: "job-1", summary: "Enriching publication", reviewQuestions: [], jobType: "analyze", sourceRef: submitted.sourceId },
    });
    await t.mutation(internal.source_jobs.resumeAfterEnrichment, {
      runId,
      sourceRef: submitted.sourceId,
      jobType: "analyze",
      outcome: { kind: "failed", sourceStatus: "failed", message: "Transcript provider unavailable" },
    });
    expect(await t.run((ctx) => ctx.db.get(submitted.sourceId))).toMatchObject({ status: "failed", ingestionError: "Transcript provider unavailable" });
  });
});
