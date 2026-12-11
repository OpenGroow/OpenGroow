import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import type { AgentTemplate } from "@opengroow/agent-templates";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import { collectTemplateWorkspaceFiles } from "../project_agents/template_workspace_files";
import { insertInstance } from "./instance_fixture";
import { fixtureTemplate, inMemoryRegistry, installTemplateRegistry, loadFixtureTemplate, repoPackageTemplate } from "./helpers/template_registry.helpers";
import { setTemplateRegistryForTests } from "../template_registry";

// The publication Source types of the Source Agent, written by Templates that do
// not declare them (ADR-095, #342).

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../commands.ts": () => import("../commands.js"),
  "../commands_node.ts": () => import("../commands_node.js"),
  "../events.ts": () => import("../events.js"),
  "../instances.ts": () => import("../instances.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../runs.ts": () => import("../runs.js"),
  "../sources.ts": () => import("../sources.js"),
  "../source_jobs.ts": () => import("../source_jobs.js"),
  "../source_enrichment_jobs.ts": () => import("../source_enrichment_jobs.js"),
  "../jobs.ts": () => import("../jobs.js"),
  "../source_platforms.ts": () => import("../source_platforms.js"),
  "../mission_dispatcher.ts": () => import("../mission_dispatcher.js"),
  "../mission_dispatcher_node.ts": () => import("../mission_dispatcher_node.js"),
  "../manual_source_intake.ts": () => import("../manual_source_intake.js"),
};

const INSTANCE = "project-shared-sources";
const WRITER = "shared-writer-fixture";
const SOURCE_AGENT = "@opengroow/source";
const OWNER = { name: "Owner", email: "owner@example.com", tokenIdentifier: "test|shared-owner", subject: "shared-owner" };
const NOW = 1_800_000_000_000;
const REEL_URL = "https://www.instagram.com/reel/SharedPost123/";

type Harness = ReturnType<typeof convexTest>;
let restoreRegistry: () => void;

function install(...templates: AgentTemplate[]) {
  restoreRegistry?.();
  restoreRegistry = installTemplateRegistry([INSTANCE], templates);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  install(repoPackageTemplate("source"), loadFixtureTemplate(WRITER));
});
afterEach(() => {
  vi.useRealTimers();
  restoreRegistry();
});

async function seed(t: Harness) {
  const now = new Date().toISOString();
  await t.run((ctx) => insertInstance(ctx, {
    jobId: "job-shared", status: "running", runtimeStatus: "linked", runtimeReady: true,
    createdAt: now, openclawId: INSTANCE, updatedAt: now, userId: OWNER.subject,
  }));
}

/** Activates the writer, runs its SourceJob once and completes the execution with `sources`. */
async function ingest(t: Harness, sources: unknown[], templateId = WRITER) {
  await t.mutation(internal.project_agents.upsert, { instanceId: INSTANCE, templateId, status: "active", workspaceKey: `ws-${templateId}`, openclawAgentName: templateId });
  const job = await t.run(async (ctx) => (await ctx.db.query("jobs").collect()).find((row) => row.type === "source_ingestion" && row.templateId === templateId)!);
  await t.run((ctx) => ctx.db.patch(job._id, { nextRunAt: Date.now() - 1 }));
  await t.mutation(internal.source_jobs.tick, {});
  const runId = await t.run(async (ctx) => (await ctx.db.query("runs").collect()).find((run) => run.templateId === templateId && run.status === "pending")!._id);
  await t.run((ctx) => ctx.db.patch(runId, { status: "running" }));
  await t.mutation(internal.runs.markCompleted, { runId, result: { status: "success", summary: "ok" }, sources });
  const run = await t.run((ctx) => ctx.db.get(runId));
  return { runId, run: run! };
}

const reel = (overrides: Record<string, unknown> = {}, origin = REEL_URL) => ({
  templateId: WRITER,
  sourceId: "instagram-reel",
  common: { origin, capturedAt: NOW - 1000, marketing: { topics: ["video"] } },
  analysis: { postUrl: origin },
  ...overrides,
});

const allSources = (t: Harness) => t.run((ctx) => ctx.db.query("sources").collect());

describe("writing a Source type the Source Agent declares", () => {
  it("stores it under the writer, with the Source Agent's label, family and platform, waiting for its analysis", async () => {
    const t = convexTest(schema, modules);
    await seed(t);
    const { run } = await ingest(t, [reel()]);

    expect(run.result).toMatchObject({ status: "success" });
    expect(await allSources(t)).toMatchObject([{
      templateId: WRITER, sourceId: "instagram-reel", ownerId: OWNER.subject, instanceId: INSTANCE,
      label: "Instagram Reel", family: "social-video", status: "processing", originKey: "instagram/SharedPost123",
    }]);
  });

  it("validates it against the Source Agent's declaration: only the publication URL is required", async () => {
    const t = convexTest(schema, modules);
    await seed(t);
    const { run } = await ingest(t, [reel({ analysis: {} }), reel({ analysis: { postUrl: REEL_URL, unknownField: 1 } })]);

    const message = (run.result as { error: { message: string } }).error.message;
    expect(message).toContain("analysis.postUrl");
    expect(message).toContain("analysis.unknownField: not allowed");
    expect(await allSources(t)).toEqual([]);
  });

  it("refuses a shared type the writer does not name", async () => {
    const t = convexTest(schema, modules);
    await seed(t);
    const writer = loadFixtureTemplate(WRITER);
    install(repoPackageTemplate("source"), {
      ...writer,
      manifest: { ...writer.manifest, sharedSources: writer.manifest.sharedSources!.filter((s) => s.type === "tiktok-post") },
    });
    const { run } = await ingest(t, [reel()]);

    expect(run.result).toMatchObject({ error: { message: expect.stringContaining(`Template "${WRITER}" does not declare Source "instagram-reel"`) } });
    expect(await allSources(t)).toEqual([]);
  });

  it("says to update the Source Agent when the installed one declares no publication type", async () => {
    const t = convexTest(schema, modules);
    await seed(t);
    install(fixtureTemplate(SOURCE_AGENT), loadFixtureTemplate(WRITER));
    const { run } = await ingest(t, [reel()]);

    expect(run.result).toMatchObject({ error: { message: expect.stringContaining("Update the Source Agent") } });
    expect(await allSources(t)).toEqual([]);
  });

  it("keeps one Source per publication across the Project, whichever Template brought it first", async () => {
    const t = convexTest(schema, modules);
    await seed(t);
    const writer = loadFixtureTemplate(WRITER);
    const other = { ...writer, manifest: { ...writer.manifest, id: "other-writer" } };
    install(repoPackageTemplate("source"), writer, other);
    await ingest(t, [reel()]);
    const { run } = await ingest(t, [reel({ templateId: "other-writer" }, "https://instagram.com/p/SharedPost123/?share=x")], "other-writer");

    expect(run.result).toMatchObject({ status: "success" });
    expect((await allSources(t)).map((s) => s.templateId)).toEqual([WRITER]);
  });

  it.each([
    ["no platform", undefined],
    ["a platform under another name", { name: "Own platform", pageHosts: ["instagram.com"], originPattern: "^instagram\\.com/(?:reel|p)/([^/]+)" }],
  ])("identifies the publication by the Source Agent's platform for a writer declaring the type with %s", async (_, platform) => {
    const writer = loadFixtureTemplate(WRITER);
    const { sharedSources: _shared, ...manifest } = writer.manifest;
    const legacy: AgentTemplate = {
      ...writer,
      manifest: {
        ...manifest,
        id: "legacy-writer",
        jobTypes: [{ type: "source_ingestion", sourceTypes: ["instagram-reel"] }],
        sources: [{
          type: "instagram-reel", label: "Reel", family: "social-video", agentsMd: "sources/reel-ingest.md",
          analysisSchema: { type: "object", properties: { postUrl: { type: "string" } } },
          ...(platform ? { platform } : {}),
        }],
      },
    };
    install(repoPackageTemplate("source"), writer, legacy);
    const t = convexTest(schema, modules);
    await seed(t);
    await ingest(t, [reel({ templateId: "legacy-writer" })], "legacy-writer");
    await ingest(t, [reel({}, "https://instagram.com/p/SharedPost123/?share=x")]);

    expect(await allSources(t)).toMatchObject([{ templateId: "legacy-writer", originKey: "instagram/SharedPost123" }]);
  });
});

describe("a large result", () => {
  /** How many times the Templates are resolved while the execution completes with `count` publications. */
  async function resolvesFor(count: number): Promise<number> {
    const t = convexTest(schema, modules);
    await seed(t);
    await t.mutation(internal.project_agents.upsert, { instanceId: INSTANCE, templateId: WRITER, status: "active", workspaceKey: `ws-${WRITER}`, openclawAgentName: WRITER });
    const job = await t.run(async (ctx) => (await ctx.db.query("jobs").collect()).find((row) => row.type === "source_ingestion" && row.templateId === WRITER)!);
    await t.run((ctx) => ctx.db.patch(job._id, { nextRunAt: Date.now() - 1 }));
    await t.mutation(internal.source_jobs.tick, {});
    const runId = await t.run(async (ctx) => (await ctx.db.query("runs").collect()).find((run) => run.status === "pending")!._id);
    await t.run((ctx) => ctx.db.patch(runId, { status: "running" }));
    const registry = inMemoryRegistry([INSTANCE], [repoPackageTemplate("source"), loadFixtureTemplate(WRITER)]);
    let resolves = 0;
    setTemplateRegistryForTests({ ...registry, resolve: (...args) => { resolves += 1; return registry.resolve(...args); } });
    const sources = Array.from({ length: count }, (_, index) => reel({}, `https://www.instagram.com/reel/Post${index}/`));
    await t.mutation(internal.runs.markCompleted, { runId, result: { status: "success", summary: "ok" }, sources });
    expect(await allSources(t)).toHaveLength(count);
    return resolves;
  }

  it("reads the Templates once for the whole result, so dozens of Sources stay one cheap mutation", async () => {
    expect(await resolvesFor(30)).toBe(await resolvesFor(1));
  });
});

describe("reading Sources", () => {
  const stored = (templateId: string, sourceId: string) => ({
    instanceId: INSTANCE, ownerId: OWNER.subject, templateId, sourceId, label: "Reel", family: "social-video",
    status: "ready" as const, origin: REEL_URL, capturedAt: NOW, createdAt: NOW, marketing: {}, analysis: { postUrl: REEL_URL },
  });
  const OWN_SCHEMA = { type: "object" as const, properties: { own: { type: "string" } } };
  const declaring = fixtureTemplate("declaring-writer", {
    sources: [{
      type: "instagram-reel", label: "Own reel", family: "social-video", agentsMd: "sources/own.md", analysisSchema: OWN_SCHEMA,
      platform: { name: "Own platform", pageHosts: ["instagram.com"] },
    }],
  });

  async function read(templateId: string) {
    const t = convexTest(schema, modules);
    await seed(t);
    const id = await t.run(async (ctx) => {
      await ctx.db.insert("projectAgents", { instanceId: INSTANCE, templateId, status: "active", mcpServerKeys: [], createdAt: 0, updatedAt: 0 });
      return await ctx.db.insert("sources", stored(templateId, "instagram-reel"));
    });
    const owner = t.withIdentity(OWNER);
    return {
      detail: (await owner.query(api.sources.get, { sourceId: id }))!,
      platforms: await owner.query(api.source_platforms.forInstance, { instanceId: INSTANCE }),
    };
  }

  it("shows a shared type with the Source Agent's fields and platform, without any Agent of it", async () => {
    const { detail, platforms } = await read(WRITER);
    expect(detail.analysisSchema).toMatchObject({ required: ["postUrl"] });
    expect(platforms).toContainEqual(expect.objectContaining({ shared: true, sourceId: "instagram-reel", name: "Instagram" }));
  });

  it("keeps a Template's own declaration of the same type", async () => {
    install(repoPackageTemplate("source"), declaring);
    const { detail, platforms } = await read("declaring-writer");
    expect(detail.analysisSchema).toEqual(OWN_SCHEMA);
    expect(platforms).toContainEqual({ templateId: "declaring-writer", sourceId: "instagram-reel", name: "Own platform" });
  });
});

describe("manual submission of a publication of a shared type", () => {
  const submit = (t: Harness, url: string) => t.withIdentity(OWNER).mutation(api.manual_source_intake.submitManualUrl, { instanceId: INSTANCE, url });

  it.each([
    ["instagram-reel", REEL_URL, "instagram/SharedPost123"],
    ["tiktok-post", "https://www.tiktok.com/@example/video/7300000000000000000", "tiktok/7300000000000000000"],
  ])("recognizes a %s URL with no producing Agent installed", async (sourceId, url, originKey) => {
    const base = loadFixtureTemplate("enrichment-fixture");
    const enricher = { ...base, manifest: { ...base.manifest, externalJobsBySource: { [sourceId]: base.manifest.externalJobsBySource!["instagram-reel"]! } } };
    install(repoPackageTemplate("source"), enricher);
    const t = convexTest(schema, modules);
    await seed(t);
    // The Source Agent is activated in every Project: it never runs the intake itself.
    await t.mutation(internal.project_agents.upsert, { instanceId: INSTANCE, templateId: SOURCE_AGENT, status: "active", workspaceKey: "ws-source", openclawAgentName: "source" });
    await t.mutation(internal.project_agents.upsert, { instanceId: INSTANCE, templateId: "enrichment-fixture", status: "active", workspaceKey: "ws-enricher", openclawAgentName: "enricher" });

    const first = await submit(t, url);
    const again = await submit(t, url);

    expect(again).toEqual({ sourceId: first.sourceId, duplicate: true });
    expect(await allSources(t)).toMatchObject([{ templateId: SOURCE_AGENT, sourceId, originKey, status: "processing", manualIntake: true }]);
    expect(await t.run((ctx) => ctx.db.query("runs").collect())).toMatchObject([{ templateId: "enrichment-fixture" }]);
  });

  it("says to update the Source Agent when the installed one declares no publication type", async () => {
    install(fixtureTemplate(SOURCE_AGENT));
    const t = convexTest(schema, modules);
    await seed(t);
    await expect(submit(t, REEL_URL)).rejects.toThrow(/Update the Source Agent/);
    expect(await allSources(t)).toEqual([]);
  });
});

describe("a SourceJob of a Template writing shared types", () => {
  async function dispatch(t: Harness, seeded = true) {
    if (seeded) await seed(t);
    await t.mutation(internal.project_agents.upsert, { instanceId: INSTANCE, templateId: WRITER, status: "active", workspaceKey: "ws-writer", openclawAgentName: WRITER });
    await t.run(async (ctx) => {
      const job = (await ctx.db.query("jobs").collect()).find((row) => row.type === "source_ingestion")!;
      await ctx.db.patch(job._id, { nextRunAt: Date.now() - 1 });
    });
    await t.mutation(internal.source_jobs.tick, {});
    await t.action(internal.mission_dispatcher_node.tick, {});
    return await t.run(async (ctx) => (await ctx.db.query("runs").collect())[0]!);
  }

  it("is given the Source Agent's schema with the writer's own instruction file", async () => {
    const run = await dispatch(convexTest(schema, modules));
    expect(run.contextMdSnapshot).toContain('### "instagram-reel" — Instagram Reel');
    expect(run.contextMdSnapshot).toContain("Instruction file: sources/reel-ingest.md");
    expect(run.contextMdSnapshot).toContain('"postUrl"');
  });

  it("is told the Enrichment Agent analyses them, and offered no handoff", async () => {
    const run = await dispatch(convexTest(schema, modules));
    expect(run.contextMdSnapshot).toContain("analysed by the Enrichment Agent");
    expect(run.contextMdSnapshot).not.toContain('"in_progress"');
    expect(run.contextMdSnapshot).not.toContain("## Sources awaiting enrichment");
  });

  it("keeps the handoff for the Template's other Sources, and no longer retries a shared one", async () => {
    const base = loadFixtureTemplate(WRITER);
    install(repoPackageTemplate("source"), {
      ...base,
      manifest: {
        ...base.manifest,
        sources: [{ type: "keyword", label: "Keyword", family: "search", agentsMd: "sources/keyword.md", analysisSchema: { type: "object", properties: {} } }],
      },
    });
    const t = convexTest(schema, modules);
    await seed(t);
    const flagged = await t.run((ctx) => ctx.db.insert("sources", {
      instanceId: INSTANCE, ownerId: OWNER.subject, templateId: WRITER, sourceId: "instagram-reel", label: "Reel", family: "social-video",
      status: "processing", retryRequested: true, origin: REEL_URL, capturedAt: NOW, createdAt: NOW, marketing: {}, analysis: { postUrl: REEL_URL },
    }));
    const run = await dispatch(t, false);

    expect(run.contextMdSnapshot).toContain('"in_progress"');
    expect(run.contextMdSnapshot).toContain("analysed by the Enrichment Agent");
    expect(run.contextMdSnapshot).not.toContain(flagged);
  });

  it("fails with what to update when the installed Source Agent declares no publication type", async () => {
    install(fixtureTemplate(SOURCE_AGENT), loadFixtureTemplate(WRITER));
    const run = await dispatch(convexTest(schema, modules));
    expect(run).toMatchObject({ status: "failed", errorMessage: expect.stringContaining("Update the Source Agent") });
  });

  it("gets the writer's instruction files in its workspace", () => {
    const files = collectTemplateWorkspaceFiles(loadFixtureTemplate(WRITER));
    expect(files.get("sources/reel-ingest.md")).toBe("# Ingest a reel\n");
    expect(files.get("sources/tiktok-ingest.md")).toBe("# Ingest a TikTok post\n");
  });
});
