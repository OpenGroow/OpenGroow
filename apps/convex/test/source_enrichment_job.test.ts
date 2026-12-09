import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { makeFunctionReference } from "convex/server";
import type { AgentTemplate } from "@opengroow/agent-templates";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import type { MarketingField } from "../source_schema";
import { insertInstance } from "./instance_fixture";
import { installTemplateRegistry, loadFixtureTemplate, repoPackageTemplate } from "./helpers/template_registry.helpers";

// The `source_enrichment` Job (ADR-095, #343), from Add source to a Ready Source, the analysis itself simulated.

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../commands.ts": () => import("../commands.js"),
  "../commands_node.ts": () => import("../commands_node.js"),
  "../events.ts": () => import("../events.js"),
  "../instances.ts": () => import("../instances.js"),
  "../jobs.ts": () => import("../jobs.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../project_agents_node.ts": () => import("../project_agents_node.js"),
  "../runs.ts": () => import("../runs.js"),
  "../sources.ts": () => import("../sources.js"),
  "../source_jobs.ts": () => import("../source_jobs.js"),
  "../source_enrichment_jobs.ts": () => import("../source_enrichment_jobs.js"),
  "../manual_source_intake.ts": () => import("../manual_source_intake.js"),
  "../mission_dispatcher.ts": () => import("../mission_dispatcher.js"),
  "../mission_dispatcher_node.ts": () => import("../mission_dispatcher_node.js"),
};

const INSTANCE = "project-enrichment";
const ENRICHER = "enrichment-fixture";
const OWNER = { name: "Owner", email: "owner@example.com", tokenIdentifier: "test|enrich-owner", subject: "enrich-owner" };
const NOW = 1_800_000_000_000;
const REEL = (id: string) => `https://www.instagram.com/reel/${id}/`;
const TIKTOK = "https://www.tiktok.com/@example/video/1234567890";

type Harness = ReturnType<typeof convexTest>;
let restoreRegistry: (() => void) | undefined;

function install(...templates: AgentTemplate[]) {
  restoreRegistry?.();
  restoreRegistry = installTemplateRegistry([INSTANCE], templates);
}

const otherEnricher = (): AgentTemplate => {
  const base = loadFixtureTemplate(ENRICHER);
  return { ...base, manifest: { ...base.manifest, id: "other-enrichment-fixture", name: "Other enrichment" } };
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  install(repoPackageTemplate("source"), loadFixtureTemplate(ENRICHER), otherEnricher());
});
afterEach(() => {
  vi.useRealTimers();
  restoreRegistry?.();
  restoreRegistry = undefined;
});

async function seed(t: Harness) {
  const now = new Date().toISOString();
  await t.run((ctx) => insertInstance(ctx, {
    jobId: "job-enrichment", status: "running", runtimeStatus: "linked", runtimeReady: true,
    createdAt: now, openclawId: INSTANCE, updatedAt: now, userId: OWNER.subject,
  }));
}

async function setAgent(t: Harness, templateId = ENRICHER, status: "active" | "inactive" = "active") {
  await t.mutation(internal.project_agents.upsert, { instanceId: INSTANCE, templateId, status, workspaceKey: `ws-${templateId}`, openclawAgentName: templateId });
}

async function harness({ enricher = true } = {}) {
  const t = convexTest(schema, modules);
  await seed(t);
  if (enricher) await setAgent(t);
  return t;
}

const add = (t: Harness, url: string) => t.withIdentity(OWNER).mutation(api.manual_source_intake.submitManualUrl, { instanceId: INSTANCE, url });
const sources = (t: Harness) => t.run((ctx) => ctx.db.query("sources").collect());
const runs = (t: Harness) => t.run((ctx) => ctx.db.query("runs").collect());
const sourceOf = (t: Harness, id: Id<"sources">) => t.run(async (ctx) => (await ctx.db.get(id))!);
const job = (t: Harness) => t.run(async (ctx) => (await ctx.db.query("jobs").collect()).find((row) => row.type === "source_enrichment")!);
const pendingRuns = async (t: Harness) => (await runs(t)).filter((run) => run.status === "pending");

/** The one Run waiting for dispatch, moved to `running`, with the run file it would receive. */
async function dispatch(t: Harness) {
  const pending = await pendingRuns(t);
  expect(pending).toHaveLength(1);
  const runId = pending[0]!._id;
  const inputs = (await t.query(internal.source_enrichment_jobs.loadDispatchInputs, { runId }))!;
  await t.run((ctx) => ctx.db.patch(runId, { status: "running" }));
  return { runId, sourceId: inputs.sourceId, runFile: inputs.runFile };
}

/** The Agent starts the analysis and hands the job off. */
async function handOff(t: Harness) {
  const run = await dispatch(t);
  await t.mutation(internal.runs.markAwaitingJob, {
    runId: run.runId,
    job: { serverName: "analysis-mcp", jobId: "job-1", jobType: "analyze", summary: "Analysing", reviewQuestions: [], sourceRef: run.sourceId },
  });
  return run;
}

type Analysis = { kind: "completed"; output: Record<string, unknown> } | { kind: "failed"; sourceStatus: "failed" | "unavailable"; message: string };

const endAnalysis = (t: Harness, runId: Id<"runs">, outcome: Analysis) =>
  t.mutation(internal.source_enrichment_jobs.resumeAfterAnalysis, { runId, outcome });

/** The resumed execution writes the analysed Source. */
async function write(t: Harness, url: string, overrides: Record<string, unknown> = {}) {
  const run = await dispatch(t);
  await t.mutation(internal.runs.markCompleted, {
    runId: run.runId,
    result: { status: "success", summary: "Analysed" },
    sources: [{ id: run.sourceId, marketing: { summary: "A useful example" }, analysis: { postUrl: url, hook: "A clear opening" }, ...overrides }],
  });
  return run;
}

async function analyse(t: Harness, url: string) {
  const first = await handOff(t);
  await endAnalysis(t, first.runId, { kind: "completed", output: { transcript: "A useful transcript" } });
  return await write(t, url);
}

describe("Add source", () => {
  it("says what to activate and creates nothing without an active Enrichment Agent", async () => {
    const t = await harness({ enricher: false });
    await expect(add(t, REEL("Missing1"))).rejects.toThrow(/Activate an Enrichment Agent/);
    await setAgent(t);
    await setAgent(t, ENRICHER, "inactive");
    await expect(add(t, REEL("Missing1"))).rejects.toThrow(/Activate an Enrichment Agent/);
    expect(await sources(t)).toHaveLength(0);
    expect(await runs(t)).toHaveLength(0);
  });

  it("creates a Processing Source and starts the Job at once", async () => {
    const t = await harness();
    const { sourceId } = await add(t, REEL("Start1"));

    expect(await sourceOf(t, sourceId)).toMatchObject({ status: "processing", origin: REEL("Start1"), sourceId: "instagram-reel", templateId: "@opengroow/source" });
    const pending = await pendingRuns(t);
    expect(pending).toMatchObject([{ templateId: ENRICHER, jobId: (await job(t))._id }]);
    const { runFile } = await dispatch(t);
    expect(runFile).toContain(REEL("Start1"));
    expect(runFile).toContain("jobs/source-enrichment.md");
    expect(runFile).toContain("analysis-mcp");
  });

  it("refuses a publication type the Enrichment Agent cannot analyse", async () => {
    const t = await harness();
    await expect(add(t, TIKTOK)).rejects.toThrow(/cannot analyse TikTok post/);
    expect(await sources(t)).toHaveLength(0);
  });

  it("ignores a platform declared only by a producing Agent", async () => {
    install(repoPackageTemplate("source"), loadFixtureTemplate(ENRICHER), loadFixtureTemplate("sources-fixture"));
    const t = await harness();
    await setAgent(t, "sources-fixture");
    const { sourceId } = await add(t, REEL("Own1"));
    expect(await sourceOf(t, sourceId)).toMatchObject({ templateId: "@opengroow/source", sourceId: "instagram-reel" });
  });

  it("refuses with the reason when the Enrichment Agent's Template is outdated", async () => {
    const base = loadFixtureTemplate(ENRICHER);
    const t = await harness();
    install(repoPackageTemplate("source"), { ...base, manifest: { ...base.manifest, schemaVersion: 1 } });
    await expect(add(t, REEL("Outdated1"))).rejects.toThrow(/outdated/);
    expect(await sources(t)).toHaveLength(0);
  });
});

describe("one Enrichment Agent per Project", () => {
  it("refuses to activate a second one", async () => {
    const t = await harness();
    await expect(setAgent(t, "other-enrichment-fixture")).rejects.toThrow(/already has an active Enrichment Agent/);
    await expect(t.mutation(internal.project_agents.claimNew, { instanceId: INSTANCE, templateId: "other-enrichment-fixture" })).rejects.toThrow(/already has an active Enrichment Agent/);
    expect(await t.run((ctx) => ctx.db.query("projectAgents").collect())).toHaveLength(1);

    await setAgent(t);
    await setAgent(t, ENRICHER, "inactive");
    await setAgent(t, "other-enrichment-fixture");
    await expect(setAgent(t)).rejects.toThrow(/already has an active Enrichment Agent/);
  });
});

describe("activating a second Enrichment Agent", () => {
  it("is refused with the reason and leaves no errored Agent behind", async () => {
    const published = (template: AgentTemplate): AgentTemplate => ({ ...template, manifest: { ...template.manifest, visibility: undefined } });
    install(repoPackageTemplate("source"), loadFixtureTemplate(ENRICHER), published(otherEnricher()));
    const t = await harness();
    const result = await t.withIdentity(OWNER).action(api.project_agents_node.activateProjectAgent, { instanceId: INSTANCE, templateId: "other-enrichment-fixture" });
    expect(result).toMatchObject({ status: "error", errorMessage: expect.stringContaining("already has an active Enrichment Agent") });
    expect(await t.run((ctx) => ctx.db.query("projectAgents").collect())).toHaveLength(1);
  });
});

describe("the source_enrichment Job", () => {
  it("is created daily for the Enrichment Agent", async () => {
    const t = await harness();
    expect(await job(t)).toMatchObject({ templateId: ENRICHER, state: "active", unit: "daily" });
  });

  it("completes the Source from the analysis, keeping what its writer stored", async () => {
    const t = await harness();
    const { sourceId } = await add(t, REEL("Ready1"));
    await t.run((ctx) => ctx.db.patch(sourceId, { marketing: { topics: ["video"] }, analysis: { accountHandle: "example", creativeFeatures: { mediaType: "video" } } }));
    const first = await handOff(t);
    await endAnalysis(t, first.runId, { kind: "completed", output: { transcript: "A useful transcript" } });
    const resumed = await dispatch(t);
    expect(resumed.runFile).toContain("A useful transcript");
    expect(resumed.runFile).toContain("give every field the schema requires");
    await t.run((ctx) => ctx.db.patch(resumed.runId, { status: "pending" }));
    await write(t, REEL("Ready1"), { analysis: { postUrl: REEL("Ready1"), creativeFeatures: { format: "demo" } } });

    const source = await sourceOf(t, sourceId);
    expect(source).toMatchObject({ status: "ready", templateId: "@opengroow/source", origin: REEL("Ready1"), capturedAt: NOW });
    expect(source.analyzedAt).toBe(Date.now());
    expect(source.marketing).toEqual({ topics: ["video"], summary: "A useful example" });
    expect(source.analysis).toEqual({ accountHandle: "example", postUrl: REEL("Ready1"), creativeFeatures: { mediaType: "video", format: "demo" } });
    expect(await job(t)).toMatchObject({ lastOutcome: "succeeded" });
    expect(await pendingRuns(t)).toHaveLength(0);
  });

  it("keeps a stored count whatever the analysis returns, fills a missing one, and derives Source Performance", async () => {
    const t = await harness();
    const { sourceId } = await add(t, REEL("Counts1"));
    await t.run((ctx) => ctx.db.patch(sourceId, { analysis: { viewCount: 1000, likeCount: 0 } }));
    const first = await handOff(t);
    await endAnalysis(t, first.runId, { kind: "completed", output: { transcript: "A useful transcript" } });
    await write(t, REEL("Counts1"), {
      analysis: { postUrl: REEL("Counts1"), viewCount: 5, likeCount: 70, commentCount: 10 },
    });

    const source = await sourceOf(t, sourceId);
    expect(source.analysis).toMatchObject({ viewCount: 1000, likeCount: 0, commentCount: 10 });
    expect(source.performance).toEqual({ views: 1000, likes: 0, comments: 10, likeRate: 0, commentRate: 0.01 });
  });

  it("stores the Performance Hypothesis the analysis states, a field the run file lists", async () => {
    const t = await harness();
    const { sourceId } = await add(t, REEL("Hypothesis1"));
    const first = await handOff(t);
    await endAnalysis(t, first.runId, { kind: "completed", output: { transcript: "A useful transcript" } });
    const resumed = await dispatch(t);
    expect(resumed.runFile).toContain("performanceHypothesis");
    await t.run((ctx) => ctx.db.patch(resumed.runId, { status: "pending" }));
    const hypothesis = "The opening question may have kept viewers watching.";
    await write(t, REEL("Hypothesis1"), { marketing: { summary: "A useful example", performanceHypothesis: hypothesis } });

    expect((await sourceOf(t, sourceId)).marketing).toEqual({ summary: "A useful example", performanceHypothesis: hypothesis });
  });

  it("refuses a Performance Hypothesis beyond 500 characters", async () => {
    const t = await harness();
    const { sourceId } = await add(t, REEL("Hypothesis2"));
    const run = await handOff(t);
    await endAnalysis(t, run.runId, { kind: "completed", output: { transcript: "t" } });
    await write(t, REEL("Hypothesis2"), { marketing: { summary: "A useful example", performanceHypothesis: "x".repeat(501) } });

    expect((await sourceOf(t, sourceId)).status).toBe("processing");
    expect((await dispatch(t)).runFile).toContain("marketing.performanceHypothesis");
  });

  it("analyses one publication at a time and chains until none is waiting", async () => {
    const t = await harness();
    const first = await add(t, REEL("Chain1"));
    vi.setSystemTime(NOW + 1);
    const second = await add(t, REEL("Chain2"));
    expect(await pendingRuns(t)).toHaveLength(1);

    expect((await analyse(t, REEL("Chain1"))).sourceId).toBe(first.sourceId);
    expect((await analyse(t, REEL("Chain2"))).sourceId).toBe(second.sourceId);

    expect((await sources(t)).map((row) => row.status)).toEqual(["ready", "ready"]);
    expect(await pendingRuns(t)).toHaveLength(0);
  });

  it("picks up on its daily run the Sources that waited", async () => {
    const t = await harness();
    const { sourceId } = await add(t, REEL("Daily1"));
    const [started] = await pendingRuns(t);
    await t.run((ctx) => ctx.db.patch(started!._id, { status: "cancelled" }));
    const { _id } = await job(t);
    await t.run((ctx) => ctx.db.patch(_id, { nextRunAt: NOW }));
    await t.mutation(internal.source_enrichment_jobs.tick, {});
    expect((await dispatch(t)).sourceId).toBe(sourceId);
  });

  it("consumes a Run Now that finds a Run in flight, and puts the paused Job back to paused", async () => {
    const t = await harness();
    await add(t, REEL("Busy1"));
    const { _id, runtime } = await job(t);
    await t.run((ctx) => ctx.db.patch(_id, { runNowAt: NOW, runtime: { ...(runtime as object), runNowRequestedAt: NOW, runNowRestorePaused: true } }));
    await t.mutation(internal.source_enrichment_jobs.tick, {});

    const after = await job(t);
    expect(after).toMatchObject({ state: "paused", lastOutcome: "skipped" });
    expect(after.runNowAt).toBeUndefined();
    expect(after.runtime).not.toHaveProperty("runNowRestorePaused");
    expect(after.runtime).toHaveProperty("inFlightRunId");
    expect(await pendingRuns(t)).toHaveLength(1);
  });

  it("retries a transient failure three times, then fails the Source with its reason", async () => {
    const t = await harness();
    const { sourceId } = await add(t, REEL("Flaky1"));
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const run = await handOff(t);
      await endAnalysis(t, run.runId, { kind: "failed", sourceStatus: "failed", message: "Provider unavailable" });
      expect((await sourceOf(t, sourceId)).status).toBe("processing");
    }
    // A failed Agent session counts like a failed analysis.
    const last = await dispatch(t);
    await t.mutation(internal.runs.markFailed, { runId: last.runId, code: "runtime", message: "Session crashed" });

    expect(await sourceOf(t, sourceId)).toMatchObject({ status: "failed", ingestionError: "runtime: Session crashed" });
    // Only the attempt that gives up is dated.
    expect((await sourceOf(t, sourceId)).analysisFailedAt).toBe(Date.now());
    expect(await pendingRuns(t)).toHaveLength(0);
    expect(await job(t)).toMatchObject({ lastOutcome: "failed" });
  });

  it("counts a success without a handoff, and an invalid result, as failed attempts", async () => {
    const t = await harness();
    const { sourceId } = await add(t, REEL("Invalid1"));
    await write(t, REEL("Invalid1"));
    expect((await sourceOf(t, sourceId)).status).toBe("processing");

    const run = await handOff(t);
    await endAnalysis(t, run.runId, { kind: "completed", output: { transcript: "t" } });
    await write(t, REEL("Invalid1"), { analysis: { postUrl: REEL("Invalid1"), unknownField: true } });
    expect((await sourceOf(t, sourceId)).status).toBe("processing");
    expect((await dispatch(t)).runFile).toContain("unknownField");
  });

  it("takes the waiting publications with the fewest attempts first", async () => {
    const t = await harness();
    const failing = await add(t, REEL("Order1"));
    vi.setSystemTime(NOW + 1);
    const waiting = await add(t, REEL("Order2"));
    const run = await handOff(t);
    await endAnalysis(t, run.runId, { kind: "failed", sourceStatus: "failed", message: "Provider unavailable" });

    expect((await analyse(t, REEL("Order2"))).sourceId).toBe(waiting.sourceId);
    expect((await dispatch(t)).sourceId).toBe(failing.sourceId);
  });

  it("is not held back by older publications it cannot analyse", async () => {
    const t = await harness();
    await t.run(async (ctx) => {
      for (let index = 0; index < 5; index += 1) {
        await ctx.db.insert("sources", {
          instanceId: INSTANCE, ownerId: OWNER.subject, templateId: "@opengroow/source", sourceId: "tiktok-post", label: "TikTok post",
          family: "social-video", status: "processing", origin: `${TIKTOK}${index}`, capturedAt: NOW - 1000, createdAt: NOW, marketing: {}, analysis: {},
        });
      }
    });
    const { sourceId } = await add(t, REEL("Behind1"));
    expect((await dispatch(t)).sourceId).toBe(sourceId);
  });

  it("makes a publication the analysis reports unavailable Unavailable at once", async () => {
    const t = await harness();
    const { sourceId } = await add(t, REEL("Private1"));
    const run = await handOff(t);
    await endAnalysis(t, run.runId, { kind: "failed", sourceStatus: "unavailable", message: "The publication is private" });
    expect(await sourceOf(t, sourceId)).toMatchObject({ status: "unavailable", ingestionError: "The publication is private" });
    expect((await sourceOf(t, sourceId)).analysisFailedAt).toBeUndefined();
    expect(await pendingRuns(t)).toHaveLength(0);
  });

  it("stops without counting an attempt when the user stops the Run", async () => {
    const t = await harness();
    const { sourceId } = await add(t, REEL("Stop1"));
    const run = await dispatch(t);
    await t.mutation(internal.runs.markCancelled, { runId: run.runId });
    expect((await sourceOf(t, sourceId)).status).toBe("processing");
    expect(await pendingRuns(t)).toHaveLength(0);
  });

  it("takes the publications a producing Agent wrote through sharedSources, whoever they are retried for", async () => {
    install(repoPackageTemplate("source"), loadFixtureTemplate(ENRICHER), loadFixtureTemplate("shared-writer-fixture"));
    const t = await harness();
    const sourceId = await t.run((ctx) => ctx.db.insert("sources", {
      instanceId: INSTANCE, ownerId: OWNER.subject, templateId: "shared-writer-fixture", sourceId: "instagram-reel",
      label: "Instagram Reel", family: "social-video", status: "failed", origin: REEL("Written1"), capturedAt: NOW, createdAt: NOW,
      marketing: {}, analysis: { postUrl: REEL("Written1"), decision: "liked" },
    }));

    await t.withIdentity(OWNER).mutation(api.sources.retry, { sourceId });
    expect((await analyse(t, REEL("Written1"))).sourceId).toBe(sourceId);
    expect(await sourceOf(t, sourceId)).toMatchObject({ status: "ready", templateId: "shared-writer-fixture", analysis: { decision: "liked", hook: "A clear opening" } });
  });

  it("goes on when the Source is deleted while it is analysed", async () => {
    const t = await harness();
    const first = await add(t, REEL("Gone1"));
    vi.setSystemTime(NOW + 1);
    const second = await add(t, REEL("Gone2"));
    const run = await handOff(t);
    await t.withIdentity(OWNER).mutation(api.sources.removeMany, { sourceIds: [first.sourceId] });
    await endAnalysis(t, run.runId, { kind: "completed", output: { transcript: "t" } });
    expect((await dispatch(t)).sourceId).toBe(second.sourceId);
  });

  it("retries a Failed publication Source from the start", async () => {
    const t = await harness();
    const { sourceId } = await add(t, REEL("Retry1"));
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const run = await handOff(t);
      await endAnalysis(t, run.runId, { kind: "failed", sourceStatus: "failed", message: "Provider unavailable" });
    }
    expect((await sourceOf(t, sourceId)).status).toBe("failed");

    await t.withIdentity(OWNER).mutation(api.sources.retry, { sourceId });
    const retried = await sourceOf(t, sourceId);
    expect(retried.status).toBe("processing");
    expect(retried.ingestionError).toBeUndefined();
    const run = await handOff(t);
    await endAnalysis(t, run.runId, { kind: "failed", sourceStatus: "failed", message: "Provider unavailable" });
    expect((await sourceOf(t, sourceId)).status).toBe("processing");
  });

  it("refuses a retry without an active Enrichment Agent", async () => {
    const t = await harness();
    const { sourceId } = await add(t, REEL("Retry2"));
    await t.run((ctx) => ctx.db.patch(sourceId, { status: "failed" }));
    await setAgent(t, ENRICHER, "inactive");
    await expect(t.withIdentity(OWNER).mutation(api.sources.retry, { sourceId })).rejects.toThrow(/Activate an Enrichment Agent/);
    expect((await sourceOf(t, sourceId)).status).toBe("failed");
  });

  it("is routed to its own result handling by the dispatcher", async () => {
    const t = await harness();
    await add(t, REEL("Route1"));
    const { runId } = await dispatch(t);
    expect(await t.query(internal.mission_dispatcher.loadReconcileState, { runId })).toMatchObject({ sourceEnrichment: true });
    expect(await t.query(internal.source_enrichment_jobs.isSourceEnrichmentRun, { runId })).toBe(true);
  });
});

// A producing Template published before ADR-095: it declares the publication type itself, with its own analysis (#344).
const PRODUCER = "older-producer-fixture";
const olderProducer = (): AgentTemplate => {
  const base = loadFixtureTemplate("shared-writer-fixture");
  const { sharedSources: _shared, ...manifest } = base.manifest;
  const analysis = loadFixtureTemplate(ENRICHER).manifest;
  return {
    ...base,
    manifest: {
      ...manifest,
      id: PRODUCER,
      mcpServers: analysis.mcpServers,
      jobTypes: [{ type: "source_ingestion", sourceTypes: ["instagram-reel"] }],
      sources: [{
        type: "instagram-reel", label: "Reel", family: "social-video", agentsMd: "sources/reel-ingest.md",
        analysisSchema: { type: "object", properties: { postUrl: { type: "string" }, decision: { type: "string" }, hook: { type: "string" } }, required: ["postUrl", "decision"], additionalProperties: false },
      }],
      externalJobsBySource: analysis.externalJobsBySource,
    },
  };
};

const published = (url: string, overrides: Record<string, unknown> = {}) => ({
  templateId: PRODUCER,
  sourceId: "instagram-reel",
  common: { origin: url, capturedAt: NOW - 1000, marketing: { topics: ["video"] } },
  analysis: { postUrl: url, decision: "kept" },
  ...overrides,
});

/** Starts the producer's SourceJob and returns its execution, `running`. */
async function startProducer(t: Harness) {
  await setAgent(t, PRODUCER);
  const row = await t.run(async (ctx) => (await ctx.db.query("jobs").collect()).find((j) => j.type === "source_ingestion")!);
  await t.run((ctx) => ctx.db.patch(row._id, { nextRunAt: Date.now() - 1 }));
  await t.mutation(internal.source_jobs.tick, {});
  const runId = (await pendingRuns(t)).find((run) => run.templateId === PRODUCER)!._id;
  await t.run((ctx) => ctx.db.patch(runId, { status: "running" }));
  return runId;
}

const correct = (t: Harness, sourceId: Id<"sources">, field: MarketingField, value?: string | string[]) =>
  t.withIdentity(OWNER).mutation(api.sources.correctMarketing, { sourceId, field, value });

/** The daily run of the Enrichment Job picks up what waits. */
async function startAgain(t: Harness) {
  const { _id } = await job(t);
  await t.run((ctx) => ctx.db.patch(_id, { nextRunAt: Date.now() }));
  await t.mutation(internal.source_enrichment_jobs.tick, {});
}

/** An analysis of the Source that answers with this marketing representation. */
async function reanalyse(t: Harness, url: string, marketing: Record<string, unknown>) {
  const first = await handOff(t);
  await endAnalysis(t, first.runId, { kind: "completed", output: { transcript: "A useful transcript" } });
  await write(t, url, { marketing });
}

describe("correcting a Source's marketing representation", () => {
  it("keeps corrected and newly added fields through a new Enrichment and still updates the others", async () => {
    const t = await harness();
    const { sourceId } = await add(t, REEL("Correct1"));
    await analyse(t, REEL("Correct1"));
    await correct(t, sourceId, "summary", "  What the post really says  ");
    await correct(t, sourceId, "performanceHypothesis", "The opening question may have drawn attention.");
    expect(await sourceOf(t, sourceId)).toMatchObject({
      marketing: { summary: "What the post really says", performanceHypothesis: "The opening question may have drawn attention." },
      correctedMarketingFields: ["summary", "performanceHypothesis"],
    });

    await t.run((ctx) => ctx.db.patch(sourceId, { status: "processing" }));
    await startAgain(t);
    await reanalyse(t, REEL("Correct1"), { summary: "The AI reading", topics: ["Letters"], performanceHypothesis: "The closing line may have drawn attention." });

    expect((await sourceOf(t, sourceId)).marketing).toEqual({
      summary: "What the post really says",
      topics: ["letters"],
      performanceHypothesis: "The opening question may have drawn attention.",
    });
  });

  it("keeps a correction through a retry, a removed field included", async () => {
    const t = await harness();
    const { sourceId } = await add(t, REEL("Correct2"));
    await t.run((ctx) => ctx.db.patch(sourceId, { marketing: { summary: "A first reading", emotions: ["fear"] } }));
    await correct(t, sourceId, "emotions", undefined);
    await correct(t, sourceId, "topics", ["Letters", "Grief"]);
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const run = await handOff(t);
      await endAnalysis(t, run.runId, { kind: "failed", sourceStatus: "failed", message: "Provider unavailable" });
    }

    await t.withIdentity(OWNER).mutation(api.sources.retry, { sourceId });
    await reanalyse(t, REEL("Correct2"), { summary: "The AI reading", emotions: ["joy"], topics: ["video"] });

    expect(await sourceOf(t, sourceId)).toMatchObject({
      status: "ready",
      marketing: { summary: "The AI reading", topics: ["letters", "grief"] },
      correctedMarketingFields: ["emotions", "topics"],
    });
    expect((await sourceOf(t, sourceId)).marketing.emotions).toBeUndefined();
  });

  it("refuses a correction that would leave the marketing representation empty", async () => {
    const t = await harness();
    const { sourceId } = await add(t, REEL("Correct3"));
    await analyse(t, REEL("Correct3"));
    await expect(correct(t, sourceId, "summary", undefined)).rejects.toThrow(/at least one marketing field/);
    expect(await sourceOf(t, sourceId)).toMatchObject({ marketing: { summary: "A useful example" } });
    expect((await sourceOf(t, sourceId)).correctedMarketingFields).toBeUndefined();
  });

  it("validates a correction like any marketing write", async () => {
    const t = await harness();
    const { sourceId } = await add(t, REEL("Correct4"));
    await analyse(t, REEL("Correct4"));
    await expect(correct(t, sourceId, "summary", "x".repeat(501))).rejects.toThrow(/summary/);
    await expect(correct(t, sourceId, "summary", ["a list"])).rejects.toThrow(/summary/);
    const invalidField = t.withIdentity(OWNER).mutation(makeFunctionReference<"mutation">("sources:correctMarketing"), {
      sourceId, field: "caption", value: "A caption",
    });
    await expect(invalidField).rejects.toThrow(/validator/i);
    expect((await sourceOf(t, sourceId)).marketing).toEqual({ summary: "A useful example" });
  });

  it("is refused to anyone but the Source's owner", async () => {
    const t = await harness();
    const { sourceId } = await add(t, REEL("Correct5"));
    await analyse(t, REEL("Correct5"));
    const stranger = { ...OWNER, tokenIdentifier: "test|stranger", subject: "stranger" };
    await expect(
      t.withIdentity(stranger).mutation(api.sources.correctMarketing, { sourceId, field: "summary", value: "Not mine" }),
    ).rejects.toThrow(/Forbidden/);
    expect((await sourceOf(t, sourceId)).marketing).toEqual({ summary: "A useful example" });
  });
});

const producerJob = (t: Harness) => t.run(async (ctx) => (await ctx.db.query("jobs").collect()).find((j) => j.type === "source_ingestion")!);

const complete = (t: Harness, runId: Id<"runs">, written: unknown[]) =>
  t.mutation(internal.runs.markCompleted, { runId, result: { status: "success", summary: "Collected" }, sources: written });

describe("publications a SourceJob brings", () => {
  beforeEach(() => install(repoPackageTemplate("source"), loadFixtureTemplate(ENRICHER), olderProducer()));

  it("are written Processing and completed by the daily enrichment Job, those already waiting included", async () => {
    const t = await harness({ enricher: false });
    await complete(t, await startProducer(t), [published(REEL("Collected1"))]);
    const [written] = await sources(t);
    expect(written).toMatchObject({ templateId: PRODUCER, status: "processing" });

    await setAgent(t);
    await t.run(async (ctx) => {
      const row = (await ctx.db.query("jobs").collect()).find((j) => j.type === "source_enrichment")!;
      await ctx.db.patch(row._id, { nextRunAt: Date.now() - 1 });
    });
    await t.mutation(internal.source_enrichment_jobs.tick, {});
    await analyse(t, REEL("Collected1"));

    expect(await sourceOf(t, written!._id)).toMatchObject({ status: "ready", analysis: { decision: "kept", hook: "A clear opening" } });
  });

  const job1 = { serverName: "analysis-mcp", jobId: "job-own", jobType: "analyze", summary: "Analysing", reviewQuestions: [] };

  it.each([
    ["by its position in the result", false],
    ["by the id of a Source another Template brought", true],
  ])("ignore the producer's own analysis handoff %s", async (_, byId) => {
    const t = await harness({ enricher: false });
    const url = REEL("Handoff1");
    const stored = byId
      ? await t.run((ctx) => ctx.db.insert("sources", {
          instanceId: INSTANCE, ownerId: OWNER.subject, templateId: "@opengroow/source", sourceId: "instagram-reel", label: "Instagram Reel",
          family: "social-video", status: "processing", origin: url, originKey: "instagram/Handoff1", capturedAt: NOW, createdAt: NOW, marketing: {}, analysis: {},
        }))
      : undefined;
    const runId = await startProducer(t);

    await t.mutation(internal.runs.markAwaitingJob, {
      runId,
      job: { ...job1, ...(stored ? { sourceRef: stored } : { sourcePosition: 0 }) },
      sources: stored ? [] : [published(url)],
    });

    expect(await runs(t)).toMatchObject([{ status: "completed", result: { status: "success" } }]);
    expect(await producerJob(t)).toMatchObject({ lastOutcome: "succeeded" });
    expect(await sources(t)).toMatchObject([{ status: "processing" }]);
  });

  it("leave their completion to the Enrichment Agent when the producer writes one back by id", async () => {
    const t = await harness({ enricher: false });
    await complete(t, await startProducer(t), [published(REEL("Back1"))]);
    const [written] = await sources(t);
    const runId = await startProducer(t);

    await complete(t, runId, [published(REEL("Back1"), { id: written!._id, analysis: { postUrl: REEL("Back1"), decision: "kept", hook: "Own analysis" } })]);

    expect(await sourceOf(t, written!._id)).toMatchObject({ status: "processing", analysis: { postUrl: REEL("Back1"), decision: "kept" } });
    expect((await sourceOf(t, written!._id)).analysis).not.toHaveProperty("hook");
    expect(await producerJob(t)).toMatchObject({ lastOutcome: "succeeded" });
  });

  it("are not failed by a producer's analysis that was already running", async () => {
    const t = await harness({ enricher: false });
    const runId = await startProducer(t);
    const sourceRef = await t.run((ctx) => ctx.db.insert("sources", {
      instanceId: INSTANCE, ownerId: OWNER.subject, templateId: PRODUCER, sourceId: "instagram-reel", label: "Reel", family: "social-video",
      status: "processing", origin: REEL("Flight1"), capturedAt: NOW, createdAt: NOW, marketing: {}, analysis: { postUrl: REEL("Flight1"), decision: "kept" },
    }));
    await t.run((ctx) => ctx.db.patch(runId, { status: "awaiting_job", mcpJob: { ...job1, sourceRef } }));

    await t.mutation(internal.source_jobs.resumeAfterEnrichment, { runId, sourceRef, outcome: { kind: "failed", sourceStatus: "unavailable", message: "gone" } });

    expect(await sourceOf(t, sourceRef)).toMatchObject({ status: "processing" });
    expect(await producerJob(t)).toMatchObject({ lastOutcome: "succeeded" });
  });
});
