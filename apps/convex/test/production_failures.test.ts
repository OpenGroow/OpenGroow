import { afterEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { internal } from "../_generated/api";
import schema from "../schema";
import type { Id } from "../_generated/dataModel";
import {
  RUNTIME_OPENCLAW_EXEC,
  RUNTIME_OPENCLAW_EXEC_RESULT,
  RUNTIME_WORKSPACE_FILE_READ,
  RUNTIME_WORKSPACE_FILE_READ_RESULT,
  buildRuntimeResultEventId,
} from "@opengroow/protocol";
import { fixtureTemplate, useTemplateRegistry } from "./helpers/template_registry.helpers";
import { serializeTechnicalRecipe } from "../technical_recipe";

// Failure handling by class of the Production Manifest pipeline (ADR-092, #241). Same setup as production_manifest.test.ts: dispatch asks the MCP for the Content
// Schema, the Agent writes the Production Content only, OpenGroow assembles the manifest from the Recipe Snapshot,
// stores it on the Run, submits it keyed by the Run id, and the existing polling takes over. Driven end to end
// against an in-test fake honouring the production MCP contract.
const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../commands.ts": () => import("../commands.js"),
  "../commands_node.ts": () => import("../commands_node.js"),
  "../connect_tickets.ts": () => import("../connect_tickets.js"),
  "../connect_tickets_node.ts": () => import("../connect_tickets_node.js"),
  "../events.ts": () => import("../events.js"),
  "../health.ts": () => import("../health.js"),
  "../http.ts": () => import("../http.js"),
  "../instances.ts": () => import("../instances.js"),
  "../instances_node.ts": () => import("../instances_node.js"),
  "../missions.ts": () => import("../missions.js"),
  "../runs.ts": () => import("../runs.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../project_agents_node.ts": () => import("../project_agents_node.js"),
  "../runtime_commands_node.ts": () => import("../runtime_commands_node.js"),
  "../recipe_validation.ts": () => import("../recipe_validation.js"),
  "../mission_dispatcher.ts": () => import("../mission_dispatcher.js"),
  "../mission_dispatcher_node.ts": () => import("../mission_dispatcher_node.js"),
};

type T = ReturnType<typeof convexTest>;
type Json = Record<string, unknown>;

const PROJECT = "inst-production";
const TEMPLATE = "@acme/studio";
const OWNER = "owner-production";
const API_KEY = "key-production";
// An opaque string, not a whole number: it must travel verbatim.
const SCHEMA_VERSION = "2.1";

const TECHNICAL_RECIPE = { format: "vertical", scenes: 2 };
const CONTENT = { scenes: [{ text: "First line" }, { text: "Second line" }] };
const DRAFT = { kind: "video", caption: "Watch this", title: "A clip", tags: ["spring"] };
const MEDIA = { videoUrl: "https://cdn.example.com/v.mp4", coverUrl: "https://cdn.example.com/c.png" };

const studio = fixtureTemplate(TEMPLATE, {
  mcpServers: [{ name: "studio", transport: "streamable-http", url: "http://studio.example.com/mcp" }],
  missionTypes: [
    {
      type: "make_clip",
      kind: "creative",
      label: "Make a clip",
      payload: "{}",
      agentsMd: "make_clip.md",
      production: { server: "studio", produceTool: "produce_clip" },
      publish: { kind: "video", resource: { tool: "get_video" } },
    },
    { type: "write_note", kind: "creative", label: "Write a note", payload: "{}", agentsMd: "write_note.md" },
  ],
  externalJobsByMissionType: {
    make_clip: {
      produce_clip: {
        server: "studio",
        mcpTool: "get_job_status",
        statusField: "status",
        terminalStates: { completed: ["completed"], failed: ["failed"] },
        resultStatus: "needs_human_review",
        artifactKind: "video",
        onComplete: "terminal",
        onFail: "resume_mission",
      },
    },
  },
});

/** An error envelope of the MCP error contract v1, answered the way a tool answers an `isError` call. */
type Reply = { envelope: Json } | { http: number } | { text: string } | { answer: Json };
const failing = (errorCategory: string, errorCode: string, extra: Json = {}): Reply => ({
  envelope: { isError: true, errorCategory, errorCode, message: errorCode, ...extra },
});

/**
 * A fake of the production MCP over the fetch stub (the real `callMcpTool` runs). `script` maps a tool to the replies
 * it gives, one per call, before it answers normally. A reply is an error envelope, an HTTP status, or raw text.
 */
function fakeProductionMcp(script: Record<string, Reply[]> = {}) {
  const calls: Array<{ tool: string; args: Json }> = [];
  const keys = new Map<string, string>();
  const ok = (body: unknown) => ({ content: [{ type: "text", text: JSON.stringify(body) }] });
  const json = (status: number, body: unknown) => ({
    ok: status < 400,
    status,
    statusText: status < 400 ? "OK" : "Server Error",
    headers: { get: () => "application/json" },
    json: async () => body,
  });

  function normal(tool: string, args: Json) {
    switch (tool) {
      case "get_content_schema":
        return ok({ schemaVersion: SCHEMA_VERSION, schema: { type: "object" } });
      case "validate_manifest":
        if (typeof (args.manifest as Json | undefined)?.schemaVersion !== "string" || (args.manifest as Json).schemaVersion !== SCHEMA_VERSION) {
          return { content: [{ type: "text", text: JSON.stringify({ isError: true, errorCategory: "conflict", errorCode: "schema_version_mismatch", isRetryable: false }) }], isError: true };
        }
        return ok({ valid: true, schemaVersion: SCHEMA_VERSION });
      case "produce_clip": {
        const key = args.idempotencyKey as string;
        if (!keys.has(key)) keys.set(key, `job-${keys.size + 1}`);
        return ok({ jobId: keys.get(key) });
      }
      case "get_job_status":
        return ok({ jobId: args.jobId, status: "completed" });
      case "get_video":
        return ok(MEDIA);
      default:
        throw new Error(`unexpected tool ${tool}`);
    }
  }

  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      const { params } = JSON.parse(init.body as string) as { params: { name: string; arguments: Json } };
      calls.push({ tool: params.name, args: params.arguments });
      const reply = script[params.name]?.shift();
      if (reply === undefined) return json(200, { result: normal(params.name, params.arguments) });
      if ("answer" in reply) return json(200, { result: ok(reply.answer) });
      if ("http" in reply) return json(reply.http, {});
      if ("text" in reply) return json(200, { result: { isError: true, content: [{ type: "text", text: reply.text }] } });
      return json(200, { result: { isError: true, content: [{ type: "text", text: JSON.stringify(reply.envelope) }] } });
    }),
  );
  return { calls, called: (tool: string) => calls.filter((c) => c.tool === tool) };
}

/** A Technical Recipe as rows written before the text form hold it: an object (never a `$`/`_` key, Convex refused them). */
const LEGACY_RECIPE = {
  canvas: { width: 1080, height: 1920 },
  scenes: [{ elements: [{ type: "delegated", source: { provider: "example", recipe: { id: "article-1", preset: "calm" }, type: "delegated" } }] }],
};

async function seedPendingRun(t: T, missionType: "make_clip" | "write_note", legacy = false) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert("projectAgents", {
      instanceId: PROJECT,
      templateId: TEMPLATE,
      workspaceKey: "ws-studio",
      openclawAgentName: "studio",
      status: "active",
      mcpServerKeys: [],
      config: { apiKey: API_KEY },
      createdAt: now,
      updatedAt: now,
    });
    const recipeId = await ctx.db.insert("productionRecipes", {
      instanceId: PROJECT,
      templateId: TEMPLATE,
      missionType,
      name: "Quick clip",
      description: "",
    });
    const missionId = await ctx.db.insert("missions", {
      ownerId: OWNER,
      instanceId: PROJECT,
      templateId: TEMPLATE,
      type: missionType,
      payload: {},
      status: "todo",
      recipeSnapshot: {
        recipeId,
        recipeName: "Quick clip",
        version: 1,
        ...(missionType === "make_clip" ? { technicalRecipe: legacy ? LEGACY_RECIPE : serializeTechnicalRecipe(TECHNICAL_RECIPE), schemaVersion: SCHEMA_VERSION } : {}),
        instructions: "Write short punchy lines.",
        constraints: ["Under 40 characters"],
      },
      brief: "Announce the spring launch.",
      createdAt: now,
      updatedAt: now,
    });
    const runId = await ctx.db.insert("runs", {
      missionId,
      ownerId: OWNER,
      instanceId: PROJECT,
      templateId: TEMPLATE,
      agentName: "studio",
      sessionKey: `mega-mission-${missionId}`,
      status: "pending",
      createdAt: now,
      updatedAt: now,
    });
    return { missionId, runId };
  });
}

async function contextOf(t: T, missionId: Id<"missions">): Promise<string> {
  return await t.run(async (ctx) => {
    const commands = await ctx.db.query("commands").collect();
    const exec = commands.filter((c) => c.type === RUNTIME_OPENCLAW_EXEC).at(-1)!;
    const files = (exec.payload as { filesToWrite: Array<{ filePath: string; content: string }> }).filesToWrite;
    return files.find((f) => f.filePath === `missions/${missionId}/context.md`)!.content;
  });
}

/** The Agent finished: exec ok, then its result file read back by the next tick. */
async function agentWrites(t: T, runId: Id<"runs">, resultFile: unknown) {
  const exec = await t.run(async (ctx) => (await ctx.db.get(runId))!.dispatchCommandId!);
  await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert("events", {
      instanceId: PROJECT,
      eventId: buildRuntimeResultEventId(exec),
      type: RUNTIME_OPENCLAW_EXEC_RESULT,
      payload: { ok: true },
      ts: now,
      createdAt: now,
    });
  });
  await t.action(internal.mission_dispatcher_node.reconcileRuns, {});
  const read = await t.run(async (ctx) => {
    const run = (await ctx.db.get(runId))!;
    return (await ctx.db.get(run.resultReadCommandId!))!;
  });
  expect(read.type).toBe(RUNTIME_WORKSPACE_FILE_READ);
  await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert("events", {
      instanceId: PROJECT,
      eventId: buildRuntimeResultEventId(read._id),
      type: RUNTIME_WORKSPACE_FILE_READ_RESULT,
      payload: { ok: true, data: { content: JSON.stringify(resultFile) } },
      ts: now,
      createdAt: now,
    });
  });
  await t.action(internal.mission_dispatcher_node.reconcileRuns, {});
}


const GOOD = { status: "success", content: CONTENT, publishable: DRAFT };

async function execCount(t: T) {
  return await t.run(async (ctx) => (await ctx.db.query("commands").collect()).filter((c) => c.type === RUNTIME_OPENCLAW_EXEC).length);
}
async function runCount(t: T) {
  return await t.run(async (ctx) => (await ctx.db.query("runs").collect()).length);
}
async function runOf(t: T, runId: Id<"runs">) {
  return await t.run(async (ctx) => (await ctx.db.get(runId))!);
}
async function tick(t: T) {
  await t.action(internal.mission_dispatcher_node.reconcileRuns, {});
}

describe("production failures by class", () => {
  useTemplateRegistry([PROJECT], [studio]);
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function dispatched(script: Record<string, Reply[]>) {
    const t = convexTest(schema, modules);
    const seeded = await seedPendingRun(t, "make_clip");
    const mcp = fakeProductionMcp(script);
    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});
    return { t, mcp, ...seeded };
  }

  it.each([
    ["a recipe the MCP refuses", failing("validation", "recipe_invalid"), "recipe_invalid"],
    ["a schema version mismatch", failing("conflict", "schema_version_mismatch", { details: { schemaVersion: "2" } }), "schema_version_mismatch"],
    ["an answer that cannot be read", { text: "<html>gateway</html>" } as Reply, "production_failed"],
    ["an idempotency conflict", failing("conflict", "idempotency_conflict"), "idempotency_conflict"],
  ])("fails the Run for %s, never starting the Agent again", async (_name, reply, code) => {
    const { t, mcp, runId } = await dispatched({ validate_manifest: [reply] });
    await agentWrites(t, runId, GOOD);

    const run = await runOf(t, runId);
    expect(run.status).toBe("failed");
    expect(run.errorMessage).toContain(code);
    expect(mcp.called("produce_clip")).toEqual([]);
    expect(await execCount(t)).toBe(1);
    expect(await runCount(t)).toBe(1);
  });

  it("reads a Recipe Snapshot written before the text form (an object) and assembles its manifest from it", async () => {
    const t = convexTest(schema, modules);
    const { runId } = await seedPendingRun(t, "make_clip", true);
    const mcp = fakeProductionMcp();
    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});
    await agentWrites(t, runId, GOOD);

    expect(mcp.called("get_content_schema")[0].args.recipe).toEqual(LEGACY_RECIPE);
    expect((await runOf(t, runId)).status).toBe("awaiting_job");
    expect(mcp.called("validate_manifest")[0].args.manifest).toMatchObject({ recipe: LEGACY_RECIPE });
  });

  it("submits the same stored manifest again after a transient failure, without running the Agent", async () => {
    const { t, mcp, runId } = await dispatched({
      validate_manifest: [{ http: 503 }, failing("external_api", "upstream_down", { isRetryable: true })],
    });
    await agentWrites(t, runId, GOOD);
    expect((await runOf(t, runId)).status).toBe("running");
    expect((await runOf(t, runId)).production?.submitAttempts).toBe(1);

    await tick(t);
    expect((await runOf(t, runId)).status).toBe("running");
    expect((await runOf(t, runId)).production?.submitAttempts).toBe(2);

    await tick(t);
    const run = await runOf(t, runId);
    expect(run.status).toBe("awaiting_job");
    const manifests = mcp.called("validate_manifest").map((c) => c.args.manifest);
    expect(manifests).toHaveLength(3);
    expect(new Set(manifests.map((m) => JSON.stringify(m))).size).toBe(1);
    expect(mcp.called("produce_clip")).toHaveLength(1);
    expect(await execCount(t)).toBe(1);
    expect(await runCount(t)).toBe(1);
  });

  it("releases the submission lease on a transient failure and counts it once, whoever reports it", async () => {
    const { t, runId } = await dispatched({ validate_manifest: [{ http: 503 }] });
    await agentWrites(t, runId, GOOD);
    // The failed submitter released its lease: the stored manifest is resubmitted by the very next tick.
    expect((await runOf(t, runId)).production?.submitClaimedAt).toBeUndefined();
    await tick(t);
    expect((await runOf(t, runId)).status).toBe("awaiting_job");

    // Overlapping ticks: only the holder of the lease counts a failure; a stale or duplicate report counts nothing.
    const t2 = convexTest(schema, modules);
    const seeded = await seedPendingRun(t2, "make_clip");
    fakeProductionMcp({ validate_manifest: [{ http: 503 }, { http: 503 }] });
    await t2.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});
    await t2.run(async (ctx) => {
      await ctx.db.patch(seeded.runId, { production: { manifest: { format: "vertical" }, submitAttempts: 0 } });
    });
    const claim = await t2.mutation(internal.runs.claimProductionSubmission, { runId: seeded.runId });
    if (!claim.claimed) throw new Error("expected the claim");
    expect((await t2.mutation(internal.runs.claimProductionSubmission, { runId: seeded.runId })).claimed).toBe(false);
    expect(await t2.mutation(internal.runs.recordProductionSubmitFailure, { runId: seeded.runId, claimedAt: claim.claimedAt })).toBe(1);
    expect(await t2.mutation(internal.runs.recordProductionSubmitFailure, { runId: seeded.runId, claimedAt: claim.claimedAt })).toBeNull();
    expect((await runOf(t2, seeded.runId)).production?.submitAttempts).toBe(1);
    expect((await t2.mutation(internal.runs.claimProductionSubmission, { runId: seeded.runId })).claimed).toBe(true);
  });

  it("fails with production_submit_failed once the transient budget is spent, without running the Agent again", async () => {
    const { t, runId, missionId } = await dispatched({ validate_manifest: [{ http: 503 }, { http: 503 }, { http: 503 }, { http: 503 }] });
    await agentWrites(t, runId, GOOD);
    await tick(t);
    await tick(t);
    await tick(t);

    const run = await runOf(t, runId);
    expect(run.status).toBe("failed");
    expect(run.errorMessage).toContain("production_submit_failed");
    expect(await execCount(t)).toBe(1);
    expect(await runCount(t)).toBe(1);
    // The Mission is left for a manual retry, not resumed.
    const mission = await t.run(async (ctx) => (await ctx.db.get(missionId))!);
    expect(mission.retryableFailureCount ?? 0).toBe(0);
  });

  it("runs the Agent again with the MCP's issues for invalid content, until the budget is spent", async () => {
    const issue = { path: "scenes[0].text", problem: "too long", expected: "at most 40 characters" };
    const script = { validate_manifest: [1, 2, 3, 4].map(() => failing("validation", "content_invalid", { issues: [issue] })) };
    const t = convexTest(schema, modules);
    const first = await seedPendingRun(t, "make_clip");
    const mcp = fakeProductionMcp(script);
    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});

    let runId = first.runId;
    for (let attempt = 1; attempt <= 3; attempt++) {
      await agentWrites(t, runId, GOOD);
      // A fresh Run, dispatched with the issues in its context.
      const next = await t.run(async (ctx) => (await ctx.db.query("runs").collect()).find((r) => r.status === "pending"));
      expect(next).toBeDefined();
      await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});
      expect(await contextOf(t, first.missionId)).toContain("scenes[0].text");
      runId = next!._id;
    }
    await agentWrites(t, runId, GOOD);

    const run = await runOf(t, runId);
    expect(run.status).toBe("failed");
    expect(run.errorMessage).toContain("production_content_invalid");
    expect(mcp.called("produce_clip")).toEqual([]);
    expect(await runCount(t)).toBe(4);
  });

  async function seedVersionAndSchedule(t: T, missionId: Id<"missions">) {
    return await t.run(async (ctx) => {
      const snapshot = (await ctx.db.get(missionId))!.recipeSnapshot!;
      const recipeId = snapshot.recipeId!;
      await ctx.db.insert("productionRecipeVersions", {
        instanceId: PROJECT, recipeId, version: 1, technicalRecipe: serializeTechnicalRecipe(TECHNICAL_RECIPE), schemaVersion: SCHEMA_VERSION, instructions: "i", constraints: [], createdAt: Date.now(),
      });
      const now = Date.now();
      const scheduleId = await ctx.db.insert("schedules", {
        ownerId: OWNER, instanceId: PROJECT, templateId: TEMPLATE, type: "make_clip", payload: {}, unit: "daily", hour: 9, minute: 0, timezone: "UTC",
        status: "active", recipeId, nextRunAt: now + 1000, createdAt: now, updatedAt: now,
      });
      return { recipeId, scheduleId };
    });
  }
  const validations = (t: T) => t.run((ctx) => ctx.db.query("recipeVersionValidations").collect());

  it("records the snapshot's version as stale and pauses its Schedules when a submit meets a schema version mismatch", async () => {
    const { t, runId, missionId } = await dispatched({ validate_manifest: [failing("conflict", "schema_version_mismatch", { details: { supportedSchemaVersion: "2" } })] });
    const { recipeId, scheduleId } = await seedVersionAndSchedule(t, missionId);
    await agentWrites(t, runId, GOOD);

    expect((await runOf(t, runId)).errorMessage).toContain("schema_version_mismatch");
    expect(await validations(t)).toEqual([expect.objectContaining({ recipeId, version: 1, status: "stale", schemaVersion: "2" })]);
    expect(await t.run((ctx) => ctx.db.get(scheduleId))).toMatchObject({ status: "paused", pausedReason: "recipe unavailable", recipeId });
    expect(await t.run((ctx) => ctx.db.query("productionRecipeVersions").collect())).toEqual([expect.objectContaining({ technicalRecipe: serializeTechnicalRecipe(TECHNICAL_RECIPE), schemaVersion: SCHEMA_VERSION })]);
  });

  it("records the version as stale when the mismatch is met at dispatch, before the Agent runs", async () => {
    const t = convexTest(schema, modules);
    const { missionId, runId } = await seedPendingRun(t, "make_clip");
    const { recipeId, scheduleId } = await seedVersionAndSchedule(t, missionId);
    fakeProductionMcp({ get_content_schema: [failing("conflict", "schema_version_mismatch", { details: { supportedSchemaVersion: "2" } })] });
    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});

    expect((await runOf(t, runId)).errorMessage).toContain("schema_version_mismatch");
    expect(await execCount(t)).toBe(0);
    expect(await validations(t)).toEqual([expect.objectContaining({ recipeId, version: 1, status: "stale" })]);
    expect(await t.run((ctx) => ctx.db.get(scheduleId))).toMatchObject({ status: "paused", pausedReason: "recipe unavailable" });
  });

  it("records nothing for the other classes of failure", async () => {
    const { t, runId, missionId } = await dispatched({ validate_manifest: [failing("validation", "recipe_invalid")] });
    await seedVersionAndSchedule(t, missionId);
    await agentWrites(t, runId, GOOD);
    expect(await validations(t)).toEqual([]);
  });

  it("fails at dispatch, before the Agent runs, when the MCP refuses the recipe, and again on a manual retry", async () => {
    const { t, mcp, runId, missionId } = await dispatched({
      get_content_schema: [failing("validation", "recipe_invalid"), failing("validation", "recipe_invalid")],
    });
    const run = await runOf(t, runId);
    expect(run.status).toBe("failed");
    expect(run.errorMessage).toContain("recipe_invalid");
    expect(await execCount(t)).toBe(0);

    // A manual retry creates a Run on the same Snapshot: it fails fast the same way.
    const retried = await t.run(async (ctx) => {
      const mission = (await ctx.db.get(missionId))!;
      return await ctx.db.insert("runs", {
        missionId, ownerId: OWNER, instanceId: PROJECT, templateId: TEMPLATE, agentName: "studio",
        sessionKey: `mega-mission-${missionId}-2`, status: "pending", createdAt: mission.createdAt, updatedAt: Date.now(),
      });
    });
    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});
    expect((await runOf(t, retried)).status).toBe("failed");
    expect(await execCount(t)).toBe(0);
    expect(mcp.called("get_content_schema")).toHaveLength(2);
  });
  it("retries a transient failure of get_content_schema at dispatch without running the Agent", async () => {
    const { t, mcp, runId } = await dispatched({ get_content_schema: [{ http: 503 }] });
    // Left pending for the next tick: nothing failed, no Agent ran.
    expect((await runOf(t, runId)).status).toBe("pending");
    expect(await execCount(t)).toBe(0);

    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});
    expect((await runOf(t, runId)).status).toBe("running");
    expect(await execCount(t)).toBe(1);
    expect(mcp.called("get_content_schema")).toHaveLength(2);
  });

  it("fails production_submit_failed at dispatch once the transient budget is spent, never running the Agent", async () => {
    const { t, runId } = await dispatched({ get_content_schema: [{ http: 503 }, { http: 503 }, { http: 503 }, { http: 503 }] });
    for (let retry = 0; retry < 2; retry++) {
      expect((await runOf(t, runId)).status).toBe("pending");
      await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});
    }
    expect((await runOf(t, runId)).status).toBe("pending");
    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});

    const run = await runOf(t, runId);
    expect(run.status).toBe("failed");
    expect(run.errorMessage).toContain("production_submit_failed");
    expect(await execCount(t)).toBe(0);
  });

  it("fails explicitly, never sending a default version, when the snapshot has no readable schemaVersion", async () => {
    const t = convexTest(schema, modules);
    const { missionId, runId } = await seedPendingRun(t, "make_clip");
    await t.run(async (ctx) => {
      const { schemaVersion: _dropped, ...snapshot } = (await ctx.db.get(missionId))!.recipeSnapshot!;
      await ctx.db.patch(missionId, { recipeSnapshot: snapshot });
    });
    const mcp = fakeProductionMcp();
    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});

    const run = await runOf(t, runId);
    expect(run.status).toBe("failed");
    expect(run.errorMessage).toContain("schema_version_missing");
    expect(await execCount(t)).toBe(0);
    expect(mcp.called("validate_manifest")).toEqual([]);
  });

  it("keeps the supported version the MCP reports verbatim, and falls back to the snapshot's when it is not a string", async () => {
    const t = convexTest(schema, modules);
    const { missionId } = await seedPendingRun(t, "make_clip");
    const { recipeId } = await seedVersionAndSchedule(t, missionId);
    fakeProductionMcp({ get_content_schema: [failing("conflict", "schema_version_mismatch", { details: { supportedSchemaVersion: "2025-01.b" } })] });
    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});

    expect(await validations(t)).toEqual([expect.objectContaining({ recipeId, version: 1, status: "stale", schemaVersion: "2025-01.b" })]);
  });

  it("records the snapshot's own version as stale when the MCP reports a numeric one", async () => {
    const t = convexTest(schema, modules);
    const { missionId } = await seedPendingRun(t, "make_clip");
    const { recipeId } = await seedVersionAndSchedule(t, missionId);
    fakeProductionMcp({ get_content_schema: [failing("conflict", "schema_version_mismatch", { details: { supportedSchemaVersion: 2 } })] });
    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});

    expect(await validations(t)).toEqual([expect.objectContaining({ recipeId, version: 1, status: "stale", schemaVersion: SCHEMA_VERSION })]);
  });
});

describe("production Job, contract v2", () => {
  useTemplateRegistry([PROJECT], [studio]);
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const transientJobFailure: Reply = {
    answer: {
      jobId: "job-1",
      status: "failed",
      error: { errorCode: "provider_unavailable", errorCategory: "external_api", isRetryable: true, retry: { afterSeconds: 0 } },
    },
  };
  const poll = async (t: T) => await t.action(internal.mission_dispatcher_node.pollExternalJobs, {});
  async function awaitingJob(script: Record<string, Reply[]>) {
    const t = convexTest(schema, modules);
    const seeded = await seedPendingRun(t, "make_clip");
    const mcp = fakeProductionMcp(script);
    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});
    await agentWrites(t, seeded.runId, GOOD);
    expect((await runOf(t, seeded.runId)).status).toBe("awaiting_job");
    return { t, mcp, ...seeded };
  }
  const releaseRetryWindow = (t: T, runId: Id<"runs">) =>
    t.run(async (ctx) => {
      const run = (await ctx.db.get(runId))!;
      await ctx.db.patch(runId, { production: { ...run.production!, retryNotBefore: Date.now() - 1 } });
    });

  it("follows the Job with get_job_status, then takes the video from get_video, never from the former tools", async () => {
    const { t, mcp, runId } = await awaitingJob({});
    await poll(t);
    expect(mcp.called("get_job_status").map((c) => c.args)).toEqual([{ jobId: "job-1" }]);
    expect(mcp.called("get_video").map((c) => c.args)).toEqual([{ jobId: "job-1" }]);
    expect(mcp.called("get_run_status")).toEqual([]);
    const run = await runOf(t, runId);
    expect(run.status).toBe("completed");
    const artifact = run.result && "artifact" in run.result ? run.result.artifact : undefined;
    expect(artifact?.publishable).toMatchObject({ videoUrl: MEDIA.videoUrl });
  });

  it("waits while the Job is pending or running, and while the video is not ready", async () => {
    const { t, mcp, runId } = await awaitingJob({
      get_job_status: [{ answer: { jobId: "job-1", status: "pending" } }, { answer: { jobId: "job-1", status: "running" } }],
      get_video: [failing("not_found", "video_not_ready")],
    });
    await poll(t);
    await poll(t);
    expect((await runOf(t, runId)).status).toBe("awaiting_job");
    expect(mcp.called("get_video")).toEqual([]);
    await poll(t);
    expect((await runOf(t, runId)).status).toBe("awaiting_job");
    expect(mcp.called("get_video")).toHaveLength(1);
    await poll(t);
    expect((await runOf(t, runId)).status).toBe("completed");
  });

  it("refuses a server that answers the submission with the v1 vocabulary", async () => {
    const t = convexTest(schema, modules);
    const { runId } = await seedPendingRun(t, "make_clip");
    fakeProductionMcp({ produce_clip: [{ answer: { runId: "run-1", deduplicated: false } }] });
    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});
    await agentWrites(t, runId, GOOD);
    const run = await runOf(t, runId);
    expect(run.status).toBe("failed");
    expect(run.errorMessage).toContain("former contract (v1)");
  });

  it("refuses a server that does not expose get_job_status", async () => {
    const { t, runId } = await awaitingJob({});
    vi.unstubAllGlobals();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, status: 200, statusText: "OK", headers: { get: () => "application/json" }, json: async () => ({ error: { message: "Unknown tool: get_job_status" } }) })),
    );
    await poll(t);
    const run = await runOf(t, runId);
    expect(run.status).toBe("failed");
    expect(run.errorMessage).toContain("former contract (v1)");
  });

  it("starts a new attempt under a new key when a Job ended failed with a retryable error, once the delay has passed", async () => {
    // A failed Job stays failed: the Run reads it again after the delay, then follows the new Job.
    const { t, mcp, runId } = await awaitingJob({ get_job_status: [transientJobFailure, transientJobFailure] });
    await poll(t);
    // The failure is final for job-1; the new attempt waits for its delay and consumes nothing yet.
    expect((await runOf(t, runId)).status).toBe("awaiting_job");
    expect(mcp.called("produce_clip")).toHaveLength(1);

    await releaseRetryWindow(t, runId);
    await poll(t);
    expect(mcp.called("produce_clip").map((c) => c.args.idempotencyKey)).toEqual([runId, `${runId}:2`]);
    expect((await runOf(t, runId)).mcpJob?.jobId).toBe("job-2");
    expect((await runOf(t, runId)).production?.jobAttempts).toBe(2);

    await poll(t);
    expect(mcp.called("get_job_status").at(-1)?.args).toEqual({ jobId: "job-2" });
    expect((await runOf(t, runId)).status).toBe("completed");
  });

  it("starts one new Job when two ticks meet the same failed Job at once", async () => {
    const { t, mcp, runId } = await awaitingJob({ get_job_status: [transientJobFailure, transientJobFailure, transientJobFailure] });
    await poll(t);
    await releaseRetryWindow(t, runId);
    await Promise.all([poll(t), poll(t)]);
    // The server is idempotent per key: both submissions carry the same key and so name the same Job.
    expect(new Set(mcp.called("produce_clip").map((c) => c.args.idempotencyKey))).toEqual(new Set([runId, `${runId}:2`]));
    const run = await runOf(t, runId);
    expect(run.mcpJob?.jobId).toBe("job-2");
    expect(run.production?.jobAttempts).toBe(2);
  });

  it("stops after a bounded number of attempts", async () => {
    // Each poll before a new attempt reads the failure again, so every Job answers twice.
    const failing3: Reply[] = [0, 0, 1, 1, 2, 2, 3, 3].map((i) => ({ answer: { ...(transientJobFailure as { answer: Json }).answer, jobId: `job-${i + 1}` } }));
    const { t, mcp, runId } = await awaitingJob({ get_job_status: failing3 });
    for (let i = 0; i < 6; i++) {
      await poll(t);
      if ((await runOf(t, runId)).status === "awaiting_job") await releaseRetryWindow(t, runId);
    }
    expect(mcp.called("produce_clip")).toHaveLength(3);
    const run = await runOf(t, runId);
    expect(run.status).toBe("failed");
    expect(run.errorMessage).toContain("provider_unavailable");
  });

  it("never starts a new attempt for an error the server does not mark retryable", async () => {
    const { t, mcp, runId } = await awaitingJob({
      get_job_status: [{ answer: { jobId: "job-1", status: "failed", error: { errorCode: "recipe_invalid", errorCategory: "validation", isRetryable: false } } }],
    });
    await poll(t);
    expect((await runOf(t, runId)).status).toBe("failed");
    expect(mcp.called("produce_clip")).toHaveLength(1);
  });
});

