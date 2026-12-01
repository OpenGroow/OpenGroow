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

// Production through the Production Manifest (ADR-092, #237), happy path: dispatch asks the MCP for the Content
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

/**
 * An in-test fake of the production MCP contract (get_content_schema, validate_manifest, an idempotent produce tool
 * keyed per Project by `idempotencyKey`, the Template's polling and resource tools). Answers over the fetch stub, so
 * the real `callMcpTool` is exercised. `onProduce` runs when the produce tool is called.
 */
function fakeProductionMcp(opts: { onProduce?: () => Promise<void>; dropAnswerOnce?: boolean } = {}) {
  let answerDropped = false;
  const calls: Array<{ tool: string; args: Json; authorization: string | undefined }> = [];
  const keys = new Map<string, { jobId: string; manifest: string }>();
  const ok = (body: unknown) => ({ content: [{ type: "text", text: JSON.stringify(body) }] });

  function handle(tool: string, args: Json) {
    switch (tool) {
      case "get_content_schema": {
        const recipe = args.recipe as Json;
        return ok({
          schemaVersion: SCHEMA_VERSION,
          schema: { type: "object", properties: { scenes: { type: "array", minItems: recipe.scenes, maxItems: recipe.scenes } } },
        });
      }
      case "validate_manifest":
        if (typeof (args.manifest as Json | undefined)?.schemaVersion !== "string" || (args.manifest as Json).schemaVersion !== SCHEMA_VERSION) {
          return { content: [{ type: "text", text: JSON.stringify({ isError: true, errorCategory: "conflict", errorCode: "schema_version_mismatch", isRetryable: false }) }], isError: true };
        }
        return ok({ valid: true, schemaVersion: SCHEMA_VERSION });
      case "produce_clip": {
        const key = args.idempotencyKey as string;
        const manifest = JSON.stringify(args.manifest);
        const known = keys.get(key);
        if (known && known.manifest !== manifest) {
          return {
            content: [{ type: "text", text: JSON.stringify({ isError: true, errorCategory: "conflict", errorCode: "idempotency_conflict", isRetryable: false }) }],
            isError: true,
          };
        }
        if (known) return ok({ jobId: known.jobId, deduplicated: true });
        const jobId = `job-${keys.size + 1}`;
        keys.set(key, { jobId, manifest });
        return ok({ jobId, deduplicated: false });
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
      const headers = init.headers as Record<string, string>;
      calls.push({ tool: params.name, args: params.arguments, authorization: headers.Authorization });
      if (params.name === "produce_clip") await opts.onProduce?.();
      const result = handle(params.name, params.arguments);
      // The submitter crashes after the MCP started the production: the answer never arrives.
      if (params.name === "produce_clip" && opts.dropAnswerOnce && !answerDropped) {
        answerDropped = true;
        throw new TypeError("fetch failed");
      }
      return {
        ok: true,
        status: 200,
        statusText: "OK",
        headers: { get: () => "application/json" },
        json: async () => ({ result }),
      };
    }),
  );
  return { calls, keys, called: (tool: string) => calls.filter((c) => c.tool === tool) };
}

async function seedPendingRun(t: T, missionType: "make_clip" | "write_note") {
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
        ...(missionType === "make_clip" ? { technicalRecipe: serializeTechnicalRecipe(TECHNICAL_RECIPE), schemaVersion: SCHEMA_VERSION } : {}),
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
    const exec = commands.find((c) => c.type === RUNTIME_OPENCLAW_EXEC)!;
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

describe("production through the Production Manifest", () => {
  useTemplateRegistry([PROJECT], [studio]);
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("takes a Mission from dispatch to review with a manifest OpenGroow assembled, stored and submitted by Run id", async () => {
    const t = convexTest(schema, modules);
    const { missionId, runId } = await seedPendingRun(t, "make_clip");
    let storedWhenSubmitted: unknown;
    const mcp = fakeProductionMcp({
      onProduce: async () => {
        storedWhenSubmitted = await t.run(async (ctx) => (await ctx.db.get(runId))?.production?.manifest);
      },
    });

    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});

    // Dispatch: the Content Schema of the snapshot's Technical Recipe, rendered for the Agent beside the instructions.
    expect(mcp.called("get_content_schema")).toEqual([
      { tool: "get_content_schema", args: { recipe: TECHNICAL_RECIPE }, authorization: `Bearer ${API_KEY}` },
    ]);
    const context = await contextOf(t, missionId);
    expect(context).toContain("# Content Schema");
    expect(context).toContain('"minItems": 2');
    expect(context).toContain("Write short punchy lines.");
    expect(context).toContain("Announce the spring launch.");
    // The Agent is never shown the Technical Recipe, and has no manifest to send.
    expect(context).not.toContain("vertical");
    expect(context).not.toContain("produce_clip");

    await agentWrites(t, runId, { status: "success", content: CONTENT, publishable: DRAFT });

    const expectedManifest = { schemaVersion: SCHEMA_VERSION, recipe: TECHNICAL_RECIPE, content: CONTENT };
    expect(mcp.called("validate_manifest").map((c) => c.args)).toEqual([{ manifest: expectedManifest }]);
    expect(mcp.called("produce_clip").map((c) => c.args)).toEqual([
      { manifest: expectedManifest, idempotencyKey: runId },
    ]);
    // Stored on the Run before the call.
    expect(storedWhenSubmitted).toEqual(expectedManifest);
    await t.run(async (ctx) => {
      const run = (await ctx.db.get(runId))!;
      expect(run.production?.manifest).toEqual(expectedManifest);
      expect(run.status).toBe("awaiting_job");
      expect(run.mcpJob).toMatchObject({ serverName: "studio", jobId: "job-1", jobType: "produce_clip", missionType: "make_clip" });
      expect((await ctx.db.get(missionId))?.status).toBe("doing");
    });

    // Polling and the publishable media fetch are the existing ones.
    await t.action(internal.mission_dispatcher_node.pollExternalJobs, {});
    expect(mcp.called("get_job_status").map((c) => c.args)).toEqual([{ jobId: "job-1" }]);
    expect(mcp.called("get_video").map((c) => c.args)).toEqual([{ jobId: "job-1" }]);
    expect(mcp.called("get_run_status")).toEqual([]);
    await t.run(async (ctx) => {
      const run = (await ctx.db.get(runId))!;
      expect(run.status).toBe("completed");
      expect((await ctx.db.get(missionId))?.status).toBe("to_validate");
      const artifact = run.result && "artifact" in run.result ? run.result.artifact : undefined;
      expect(artifact?.publishable).toEqual({ ...DRAFT, ...MEDIA });
    });
  });

  it("keeps the former pipeline for a Mission type without production: no MCP call at dispatch, no Content Schema", async () => {
    const t = convexTest(schema, modules);
    const { missionId } = await seedPendingRun(t, "write_note");
    const mcp = fakeProductionMcp();

    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});

    expect(mcp.calls).toEqual([]);
    const context = await contextOf(t, missionId);
    expect(context).not.toContain("Content Schema");
    expect(context).toContain("Write short punchy lines.");
  });

  describe("one production per Run", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    /** A Production Run dispatched to its Agent; the submission follows the Agent's result. */
    async function dispatched(t: T, opts: Parameters<typeof fakeProductionMcp>[0] = {}) {
      const mcp = fakeProductionMcp(opts);
      const seeded = await seedPendingRun(t, "make_clip");
      await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});
      return { ...seeded, mcp };
    }

    it("submits once when ticks overlap", async () => {
      const t = convexTest(schema, modules);
      let secondTickStarted = false;
      const { runId, mcp } = await dispatched(t, {
        // A second tick starts while the first one is inside the production call.
        onProduce: async () => {
          if (secondTickStarted) return;
          secondTickStarted = true;
          await t.action(internal.mission_dispatcher_node.reconcileRuns, {});
        },
      });

      await agentWrites(t, runId, { status: "success", content: CONTENT, publishable: DRAFT });

      expect(mcp.called("produce_clip")).toHaveLength(1);
      expect(mcp.called("validate_manifest")).toHaveLength(1);
      await t.run(async (ctx) => {
        const run = (await ctx.db.get(runId))!;
        expect(run.status).toBe("awaiting_job");
        expect(run.mcpJob?.jobId).toBe("job-1");
      });
    });

    it("gives the same job when a submission is replayed after a crash with the same Run id", async () => {
      const t = convexTest(schema, modules);
      const { runId, mcp } = await dispatched(t, { dropAnswerOnce: true });
      vi.useFakeTimers({ toFake: ["Date"] });

      // The first submitter dies after the MCP started the production.
      await agentWrites(t, runId, { status: "success", content: CONTENT, publishable: DRAFT }).catch(() => undefined);
      await t.run(async (ctx) => {
        expect((await ctx.db.get(runId))!.status).toBe("running");
      });
      expect(mcp.keys.size).toBe(1);

      // The lease expires; the next tick submits the stored manifest again.
      vi.setSystemTime(Date.now() + 10 * 60_000);
      await t.action(internal.mission_dispatcher_node.reconcileRuns, {});

      expect(mcp.called("produce_clip").map((c) => c.args.idempotencyKey)).toEqual([runId, runId]);
      expect(mcp.keys.size).toBe(1);
      await t.run(async (ctx) => {
        const run = (await ctx.db.get(runId))!;
        expect(run.status).toBe("awaiting_job");
        expect(run.mcpJob?.jobId).toBe("job-1");
      });
    });

    it("leaves a leased submission alone until the lease expires", async () => {
      const t = convexTest(schema, modules);
      const { runId, mcp } = await dispatched(t, { dropAnswerOnce: true });
      vi.useFakeTimers({ toFake: ["Date"] });

      await agentWrites(t, runId, { status: "success", content: CONTENT, publishable: DRAFT }).catch(() => undefined);
      expect(mcp.called("produce_clip")).toHaveLength(1);

      // The dropped answer is a transient failure: it released its lease. Another submitter takes the lease and
      // crashes holding it (a crash never releases).
      await t.run(async (ctx) => {
        const run = (await ctx.db.get(runId))!;
        await ctx.db.patch(runId, { production: { ...run.production!, submitClaimedAt: Date.now() } });
      });

      await t.action(internal.mission_dispatcher_node.reconcileRuns, {});
      expect(mcp.called("produce_clip")).toHaveLength(1);

      vi.setSystemTime(Date.now() + 10 * 60_000);
      await t.action(internal.mission_dispatcher_node.reconcileRuns, {});
      expect(mcp.called("produce_clip")).toHaveLength(2);
    });

    it("fails the Run, terminally, when the key was already used for a different manifest", async () => {
      const t = convexTest(schema, modules);
      const { runId, mcp } = await dispatched(t);
      mcp.keys.set(runId, { jobId: "job-other", manifest: JSON.stringify({ other: true }) });

      await agentWrites(t, runId, { status: "success", content: CONTENT, publishable: DRAFT });
      await t.action(internal.mission_dispatcher_node.reconcileRuns, {});

      expect(mcp.called("produce_clip")).toHaveLength(1);
      await t.run(async (ctx) => {
        const run = (await ctx.db.get(runId))!;
        expect(run.status).toBe("failed");
        expect(run.errorMessage).toContain("idempotency_conflict");
        expect(run.mcpJob).toBeUndefined();
      });
    });
  });
});
