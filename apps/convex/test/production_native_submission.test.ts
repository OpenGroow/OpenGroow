import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import type { Id } from "../_generated/dataModel";
import { RUNTIME_OPENCLAW_EXEC, RUNTIME_OPENCLAW_EXEC_RESULT, RUNTIME_WORKSPACE_FILE_READ, RUNTIME_WORKSPACE_FILE_READ_RESULT, buildRuntimeResultEventId } from "@opengroow/protocol";
import { fixtureTemplate, installTemplateRegistry } from "./helpers/template_registry.helpers";
import { insertInstance } from "./instance_fixture";
import { NATIVE_SHAPES, stubNativeProductionMcp, type NativeMcpOptions, type NativeShape, type NativeTool } from "./helpers/native_production_mcp.helpers";
import { schemaFingerprint } from "../mcp_tool_schemas";

// A fixed-values Mission of a version 4 Mission type, submitted to a native MCP (ADR-094, #283). The seam: run the Mission
// through the real dispatcher and reconciliation against a fake native MCP built from recorded answers. The same tests run
// over every shape (the native video MCP and the demo video MCP): there is no code path per MCP.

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
  "../runs_native_production.ts": () => import("../runs_native_production.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../project_agents_node.ts": () => import("../project_agents_node.js"),
  "../runtime_commands_node.ts": () => import("../runtime_commands_node.js"),
  "../mission_dispatcher.ts": () => import("../mission_dispatcher.js"),
  "../mission_dispatcher_node.ts": () => import("../mission_dispatcher_node.js"),
  "../mcp_tool_schemas.ts": () => import("../mcp_tool_schemas.js"),
  "../mcp_discovery_state.ts": () => import("../mcp_discovery_state.js"),
  "../recipe_validation.ts": () => import("../recipe_validation.js"),
};

type T = ReturnType<typeof convexTest>;
type Json = Record<string, unknown>;

const PROJECT = "inst-native-production";
const OWNER = "owner-native-production";
const API_KEY = "key-native-production";
const TYPE = "render_video";
const DRAFT = { kind: "video", caption: "Watch this", title: "A clip", tags: ["spring"] };

const templateFor = (shape: NativeShape, options: { kind?: string; idempotent?: boolean } = {}) => {
  const { idempotent = true, kind = "video" } = options;
  const { idempotency: _idempotency, ...rest } = shape.production;
  return fixtureTemplate(shape.templateId, {
    schemaVersion: 4,
    mcpServers: [{ name: shape.server, transport: "streamable-http", url: "https://video.example.com/mcp" }],
    missionTypes: [
      {
        type: TYPE, kind: "creative", label: "Render a video", payload: "{}", agentsMd: "render_video.md",
        production: { server: shape.server, ...rest, ...(idempotent ? { idempotency: shape.production.idempotency } : {}), artifactOutputs: [{ path: "/structuredContent/videoUrl", kind }] },
        publish: { kind: kind === "audio" ? "video" : kind },
      },
    ],
  } as never);
};

/** The server's produce tool no longer demands an idempotency key (the idempotency of a server that has none). */
function withoutKey(tools: NativeTool[], shape: NativeShape): NativeTool[] {
  const argument = shape.production.idempotency.argument;
  const strip = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(strip);
    if (typeof node !== "object" || node === null) return node;
    return Object.fromEntries(
      Object.entries(node as Json).map(([key, value]) => [key, key === "required" && Array.isArray(value) ? value.filter((name) => name !== argument) : strip(value)]),
    );
  };
  return tools.map((tool) => (tool.name === shape.production.produceTool ? { ...tool, inputSchema: strip(tool.inputSchema) as Json } : tool));
}

const discover = (t: T, shape: NativeShape, tools: NativeTool[] = shape.tools, state: "ready" | "unreachable" = "ready") =>
  t.mutation(internal.mcp_tool_schemas.recordDiscovery, {
    instanceId: PROJECT,
    templateId: shape.templateId,
    discovered: [
      {
        server: shape.server,
        tools: tools.map((tool) => ({ name: tool.name, inputSchemaJson: JSON.stringify(tool.inputSchema), ...(tool.outputSchema ? { outputSchemaJson: JSON.stringify(tool.outputSchema) } : {}) })),
      },
    ],
    states: [{ server: shape.server, state, declarationDigest: "digest" }],
  });

const fingerprintOf = (shape: NativeShape, tools: NativeTool[] = shape.tools) => {
  const tool = tools.find((candidate) => candidate.name === shape.production.produceTool)!;
  return schemaFingerprint(JSON.stringify(tool.inputSchema), tool.outputSchema ? JSON.stringify(tool.outputSchema) : undefined);
};

/** A Mission pending its first Run, its Recipe Snapshot holding the Technical Recipe and the fingerprint pinned at creation. */
async function seedPendingRun(t: T, shape: NativeShape, snapshot: { technicalRecipe?: Json; fingerprint?: string } = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert("projectAgents", {
      instanceId: PROJECT, templateId: shape.templateId, workspaceKey: "ws-native", openclawAgentName: "video", status: "active",
      mcpServerKeys: [], config: { apiKey: API_KEY }, createdAt: now, updatedAt: now,
    });
    const recipeId = await ctx.db.insert("productionRecipes", { instanceId: PROJECT, templateId: shape.templateId, missionType: TYPE, name: "Reel", description: "" });
    const missionId = await ctx.db.insert("missions", {
      ownerId: OWNER, instanceId: PROJECT, templateId: shape.templateId, type: TYPE, payload: {}, status: "todo",
      recipeSnapshot: {
        recipeId, recipeName: "Reel", version: 1,
        technicalRecipe: snapshot.technicalRecipe ?? shape.recipe,
        ...(snapshot.fingerprint === undefined ? {} : { fingerprint: snapshot.fingerprint }),
        instructions: "Write a calm hook.", constraints: [],
      },
      brief: "Announce the spring launch.", createdAt: now, updatedAt: now,
    });
    const runId = await ctx.db.insert("runs", {
      missionId, ownerId: OWNER, instanceId: PROJECT, templateId: shape.templateId, agentName: "video", sessionKey: `mega-mission-${missionId}`,
      status: "pending", createdAt: now, updatedAt: now,
    });
    return { missionId, runId };
  });
}

/** The Agent finished: exec ok, then its result file read back by the next tick. */
async function agentWrites(t: T, runId: Id<"runs">, resultFile: unknown) {
  const exec = await t.run(async (ctx) => (await ctx.db.get(runId))!.dispatchCommandId!);
  await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert("events", { instanceId: PROJECT, eventId: buildRuntimeResultEventId(exec), type: RUNTIME_OPENCLAW_EXEC_RESULT, payload: { ok: true }, ts: now, createdAt: now });
  });
  await t.action(internal.mission_dispatcher_node.reconcileRuns, {});
  const read = await t.run(async (ctx) => (await ctx.db.get((await ctx.db.get(runId))!.resultReadCommandId!))!);
  expect(read.type).toBe(RUNTIME_WORKSPACE_FILE_READ);
  await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert("events", {
      instanceId: PROJECT, eventId: buildRuntimeResultEventId(read._id), type: RUNTIME_WORKSPACE_FILE_READ_RESULT,
      payload: { ok: true, data: { content: JSON.stringify(resultFile) } }, ts: now, createdAt: now,
    });
  });
  await t.action(internal.mission_dispatcher_node.reconcileRuns, {});
}

const AGENT_RESULT = { status: "success", summary: "Submitted.", content: {}, publishable: DRAFT };
/** How a failed Run ended: `markFailed` writes `<code>: <message>`. */
const failure = (run: { status: string; errorMessage?: string | undefined }) => ({ status: run.status, code: run.errorMessage?.split(":")[0] });
const runOf = (t: T, runId: Id<"runs">) => t.run(async (ctx) => (await ctx.db.get(runId))!);
const execCommands = (t: T) => t.run(async (ctx) => (await ctx.db.query("commands").collect()).filter((c) => c.type === RUNTIME_OPENCLAW_EXEC));
const contextOf = (t: T, missionId: Id<"missions">) =>
  t.run(async (ctx) => {
    const exec = (await ctx.db.query("commands").collect()).find((c) => c.type === RUNTIME_OPENCLAW_EXEC)!;
    const files = (exec.payload as { filesToWrite: Array<{ filePath: string; content: string }> }).filesToWrite;
    return files.find((f) => f.filePath === `missions/${missionId}/context.md`)!.content;
  });

describe.each(NATIVE_SHAPES.map((shape) => [shape.label, shape] as const))("a fixed-values version 4 production on %s", (_label, shape) => {
  let restore: () => void;
  const register = (options?: Parameters<typeof templateFor>[1]) => {
    restore?.();
    restore = installTemplateRegistry([PROJECT], [templateFor(shape, options)]);
  };
  beforeEach(() => register());
  afterEach(() => {
    restore();
    vi.unstubAllGlobals();
  });

  /** A Project whose server was discovered, a pending Run, and the fake MCP. */
  async function setup(options: { mcp?: NativeMcpOptions; tools?: NativeTool[]; snapshot?: Parameters<typeof seedPendingRun>[2] } = {}) {
    const t = convexTest(schema, modules);
    const mcp = stubNativeProductionMcp(shape, options.mcp);
    const seeded = await seedPendingRun(t, shape, { fingerprint: await fingerprintOf(shape, options.tools), ...options.snapshot });
    await discover(t, shape, options.tools);
    return { t, mcp, ...seeded };
  }

  function selectRetiredVersion() {
    const legacy = templateFor(shape);
    legacy.manifest.schemaVersion = 3;
    restore();
    restore = installTemplateRegistry([PROJECT], [legacy]);
  }

  it("refuses a stored version 3 production before dispatch", async () => {
    const { t, mcp, runId } = await setup();
    selectRetiredVersion();

    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});

    expect(failure(await runOf(t, runId))).toEqual({ status: "failed", code: "production_version_unsupported" });
    expect(await execCommands(t)).toHaveLength(0);
    expect(mcp.calls).toEqual([]);
  });

  it("refuses a retired production when reconciling an already running Agent", async () => {
    const { t, mcp, runId } = await setup();
    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});
    selectRetiredVersion();

    await agentWrites(t, runId, AGENT_RESULT);

    expect(failure(await runOf(t, runId))).toEqual({ status: "failed", code: "production_version_unsupported" });
    expect(mcp.calls).toEqual([]);
  });

  it("refuses an older Recipe Snapshot on a Mission that now resolves a native Template", async () => {
    const { t, mcp, runId, missionId } = await setup();
    await t.run(async (ctx) => {
      const mission = (await ctx.db.get(missionId))!;
      const { fingerprint: _fingerprint, ...olderSnapshot } = mission.recipeSnapshot!;
      await ctx.db.patch(missionId, { recipeSnapshot: olderSnapshot });
    });

    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});

    expect(failure(await runOf(t, runId))).toEqual({ status: "failed", code: "production_version_unsupported" });
    expect(await execCommands(t)).toHaveLength(0);
    expect(mcp.calls).toEqual([]);
  });

  it("reaches the awaiting-job state with the job id persisted, the exact arguments and the key stored before the call", async () => {
    const { t, mcp: calls, runId, missionId } = await setup();
    let storedWhenSubmitted: unknown;
    calls.options.onProduce = async () => void (storedWhenSubmitted = (await runOf(t, runId)).production?.manifest);

    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});
    // The Agent runs without a Content Schema: no production tool is called at dispatch.
    expect(calls.calls).toEqual([]);
    const context = await contextOf(t, missionId);
    expect(context).not.toContain("# Content Schema");
    expect(context).toContain("Write a calm hook.");
    await agentWrites(t, runId, AGENT_RESULT);

    const { produceTool, idempotency } = shape.production;
    const sent = calls.called(produceTool);
    expect(sent).toHaveLength(1);
    const key = sent[0]!.args[idempotency.argument];
    expect(key).toBe(runId);
    expect(sent[0]!.args).toEqual({ ...shape.recipe, [idempotency.argument]: runId });
    expect(sent[0]!.authorization).toBe(`Bearer ${API_KEY}`);
    // The production tool is the only one called: it checks its own arguments (ADR-110).
    expect(calls.calls.map((c) => c.tool)).toEqual([produceTool]);
    // Persisted before the call, and equal to what was sent.
    expect(storedWhenSubmitted).toEqual(sent[0]!.args);
    const run = await runOf(t, runId);
    expect(run.production).toMatchObject({ manifest: sent[0]!.args, idempotencyKey: runId, fingerprint: await fingerprintOf(shape) });
    expect(run.status).toBe("awaiting_job");
    expect(run.mcpJob).toMatchObject({ serverName: shape.server, jobId: "job-1", jobType: produceTool, missionType: TYPE });
    expect(run.mcpJob?.publishableDraft).toEqual(DRAFT);
  });
  /** The Agent ran and wrote its result: the Run is submitted by the reconciliation. */
  async function submitted(options: Parameters<typeof setup>[0] = {}) {
    const ctx = await setup(options);
    await ctx.t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});
    await agentWrites(ctx.t, ctx.runId, AGENT_RESULT);
    return ctx;
  }
  const idempotencyKeyOf = (args: Json) => args[shape.production.idempotency.argument];

  it("fails the Run with the whole error of a plain tool error, sends nothing again, and a manual Retry gives it to the Agent", async () => {
    // Not the shared envelope: fields of the service's own, one echoing the Agent's key, one far too long to keep whole.
    const answer = { why: "The render farm said no", diagnostics: { frame: 12, seen: `key ${API_KEY}`, log: "x".repeat(40_000) } };
    const { t, mcp, runId, missionId } = await submitted({ mcp: { produceRefusal: answer } });
    await t.action(internal.mission_dispatcher_node.reconcileRuns, {});
    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});

    const run = await runOf(t, runId);
    expect(run.status).toBe("failed");
    for (const part of ["The render farm said no", "frame", "[cut:"]) expect(run.errorMessage).toContain(part);
    expect(run.errorMessage).not.toContain(API_KEY);
    expect(run.errorMessage!.length).toBeLessThan(20_000);
    expect(mcp.called(shape.production.produceTool)).toHaveLength(1);
    expect(await execCommands(t)).toHaveLength(1);

    const now = new Date().toISOString();
    await t.run((ctx) => insertInstance(ctx, { jobId: "job-instance", status: "running", runtimeStatus: "linked", runtimeReady: true, createdAt: now, updatedAt: now, openclawId: PROJECT, userId: OWNER }));
    await t.withIdentity({ subject: OWNER, tokenIdentifier: OWNER }).mutation(api.missions.retryMission, { missionId, sourceRunId: runId });
    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});

    const exec = (await execCommands(t)).at(-1)!;
    // The Run file carries what is particular to this Run.
    const context = (exec.payload as { filesToWrite: Array<{ filePath: string; content: string }> }).filesToWrite.find((file) => file.filePath.includes("/runs/"))!.content;
    expect(context).toContain("## Previous Run Failed");
    expect(context).toContain("The render farm said no");
    expect(context).not.toContain(API_KEY);
  });

  it("keeps the code, message and data of a JSON-RPC error on the Run", async () => {
    const { t, runId } = await submitted({ mcp: { produceRpcError: { code: -32000, message: "Queue closed", data: { opensAt: "09:00" } } } });

    const run = await runOf(t, runId);
    expect(run.status).toBe("failed");
    for (const part of ["-32000", "Queue closed", "opensAt", "09:00"]) expect(run.errorMessage).toContain(part);
  });

  it("fails the Run recipe_invalid, without an Agent retry and before any MCP call, when the fixed arguments fail the schema", async () => {
    const { t, mcp, runId, missionId } = await submitted({ snapshot: { technicalRecipe: shape.badRecipe } });

    expect(mcp.calls).toEqual([]);
    const run = await runOf(t, runId);
    expect(failure(run)).toEqual({ status: "failed", code: "recipe_invalid" });
    expect(run.production).toBeUndefined();
    expect(await execCommands(t)).toHaveLength(1);
    expect((await t.run(async (ctx) => ctx.db.get(missionId)))?.status).not.toBe("todo");
  });

  it("refuses a Recipe whose marker sits where the schema allows nothing, as a fixed-part fault, before any MCP call", async () => {
    const withMarker = { ...shape.recipe, extra: { type: "generate", prompt: "a calm hook" } };
    const { t, mcp, runId } = await submitted({ snapshot: { technicalRecipe: withMarker } });

    expect(mcp.calls).toEqual([]);
    const run = await runOf(t, runId);
    expect(failure(run)).toEqual({ status: "failed", code: "recipe_invalid" });
    expect(run.errorMessage).toContain("/extra");
  });

  it("fails recipe_invalid on a certain refusal of the production tool, without retry", async () => {
    const produced = await submitted({ mcp: { produceRefusal: shape.answers.validationRefusal } });
    await produced.t.action(internal.mission_dispatcher_node.reconcileRuns, {});
    expect(produced.mcp.called(shape.production.produceTool)).toHaveLength(1);
    expect(failure(await runOf(produced.t, produced.runId))).toEqual({ status: "failed", code: "recipe_invalid" });
  });

  describe("idempotency", () => {
    it("holds the lease through overlapping ticks and accepts the same submission after the lease expires", async () => {
      const { t, mcp, runId } = await setup();
      await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});
      await t.mutation(internal.runs_native_production.storeNativeProduction, {
        runId,
        arguments: { ...shape.recipe, [shape.production.idempotency.argument]: runId },
        idempotencyKey: runId,
        fingerprint: await fingerprintOf(shape),
      });
      const claim = await t.mutation(internal.runs.claimProductionSubmission, { runId });
      if (!claim.claimed) throw new Error("expected an initial lease");

      await agentWrites(t, runId, AGENT_RESULT);
      expect(mcp.calls).toEqual([]);
      expect((await runOf(t, runId)).status).toBe("running");

      const expiredAt = claim.claimedAt - 121_000;
      await t.run(async (ctx) => {
        const run = (await ctx.db.get(runId))!;
        await ctx.db.patch(runId, { production: { ...run.production!, submitClaimedAt: expiredAt } });
      });
      // A late failure from the former holder cannot release the new owner's lease.
      mcp.options.onProduce = async () => {
        expect(await t.mutation(internal.runs.recordProductionSubmitFailure, { runId, claimedAt: expiredAt })).toBeNull();
      };
      await t.action(internal.mission_dispatcher_node.reconcileRuns, {});

      expect(mcp.called(shape.production.produceTool)).toHaveLength(1);
      expect((await runOf(t, runId)).status).toBe("awaiting_job");
    });

    it("declared: a retry after a lost answer resends the same arguments and key, and a known job is never submitted again", async () => {
      const { t, mcp, runId } = await submitted({ mcp: { dropProduceAnswerOnce: true } });
      expect((await runOf(t, runId)).status).toBe("running");
      expect(mcp.called(shape.production.produceTool)).toHaveLength(1);

      await t.action(internal.mission_dispatcher_node.reconcileRuns, {});
      const sent = mcp.called(shape.production.produceTool).map((call) => call.args);
      expect(sent).toHaveLength(2);
      expect(sent[1]).toEqual(sent[0]);
      expect(idempotencyKeyOf(sent[1]!)).toBe(runId);
      expect(mcp.jobs.size).toBe(1);
      const run = await runOf(t, runId);
      expect(run.errorMessage).toBeUndefined();
      expect(run.status).toBe("awaiting_job");
      expect(run.mcpJob?.jobId).toBe("job-1");
      expect(run.production?.manifest).toEqual(sent[0]);

      await t.action(internal.mission_dispatcher_node.reconcileRuns, {});
      await t.action(internal.mission_dispatcher_node.reconcileRuns, {});
      expect(mcp.called(shape.production.produceTool)).toHaveLength(2);
    });

    describe("not declared", () => {
      beforeEach(() => register({ idempotent: false }));
      const keyless = (extra: Parameters<typeof setup>[0] = {}) => {
        const tools = withoutKey(shape.tools, shape);
        return submitted({ tools, ...extra });
      };

      it("sends no key, and an uncertain submission ends the Run submission_unknown and is never repeated", async () => {
        const { t, mcp, runId } = await keyless({ mcp: { dropProduceAnswerOnce: true } });

        const run = await runOf(t, runId);
        expect(failure(run)).toEqual({ status: "failed", code: "submission_unknown" });
        // Recovery can still tell that a paid call went out, even if the failure handler stopped mid-flight.
        expect(run.production?.sendingAt).toEqual(expect.any(Number));
        await t.action(internal.mission_dispatcher_node.reconcileRuns, {});
        await t.action(internal.mission_dispatcher_node.reconcileRuns, {});
        expect(mcp.called(shape.production.produceTool).map((call) => call.args)).toEqual([shape.recipe]);
      });

      it("does not send again a production a crashed submitter may have sent", async () => {
        const { t, mcp, runId } = await setup({ tools: withoutKey(shape.tools, shape) });
        await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});
        // The earlier submitter marked its send, then died: no lease, no answer.
        await t.run(async (ctx) => {
          await ctx.db.patch(runId, { production: { manifest: shape.recipe, submitAttempts: 0, fingerprint: "sha256:x", sendingAt: Date.now() - 1000 } });
        });
        await agentWrites(t, runId, AGENT_RESULT);

        expect(mcp.calls).toEqual([]);
        expect(failure(await runOf(t, runId))).toEqual({ status: "failed", code: "submission_unknown" });
      });

      it("still reaches the awaiting-job state when the answer comes", async () => {
        const { t, runId } = await keyless();
        const run = await runOf(t, runId);
        expect(run.status).toBe("awaiting_job");
        expect(run.production?.idempotencyKey).toBeUndefined();
        expect(run.production?.manifest).toEqual(shape.recipe);
      });
    });
  });

  describe("the contract pinned at Mission creation", () => {
    const changed = (change: (schema: Json) => Json): NativeTool[] =>
      shape.tools.map((tool) => (tool.name === shape.production.produceTool ? { ...tool, inputSchema: change(tool.inputSchema) } : tool));

    it("revalidates against the current schema when its fingerprint changed: still valid, it continues and records the new fingerprint on the Run", async () => {
      const tools = changed((schema) => ({ ...schema, title: "Produce a video, second edition" }));
      const { t, mcp, runId, missionId } = await setup({ snapshot: { fingerprint: await fingerprintOf(shape) } });
      await discover(t, shape, tools);
      const newFingerprint = await fingerprintOf(shape, tools);
      expect(newFingerprint).not.toBe(await fingerprintOf(shape));
      await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});
      await agentWrites(t, runId, AGENT_RESULT);

      expect(mcp.called(shape.production.produceTool)).toHaveLength(1);
      const run = await runOf(t, runId);
      expect(run.status).toBe("awaiting_job");
      expect(run.production?.fingerprint).toBe(newFingerprint);
      expect((await t.run(async (ctx) => ctx.db.get(missionId)))?.recipeSnapshot?.fingerprint).toBe(await fingerprintOf(shape));
    });

    it("fails contract_changed with zero MCP calls when the arguments no longer satisfy the changed schema", async () => {
      const tools = changed((schema) => ({ $schema: schema.$schema, allOf: [{ ...schema, $schema: undefined }, { required: ["mustHaveNewArgument"] }] }));
      const { t, mcp, runId } = await setup({ snapshot: { fingerprint: await fingerprintOf(shape) } });
      await discover(t, shape, JSON.parse(JSON.stringify(tools)));
      await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});
      await agentWrites(t, runId, AGENT_RESULT);

      expect(mcp.calls).toEqual([]);
      const run = await runOf(t, runId);
      expect(failure(run)).toEqual({ status: "failed", code: "contract_changed" });
      expect(run.errorMessage).toContain("mustHaveNewArgument");
    });
  });

  it.each(["image", "carousel"])("dispatches and submits native %s", async (kind) => {
    register({ kind });
    const { t, runId, mcp } = await setup();
    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});
    await agentWrites(t, runId, { status: "success", summary: "Ready to render", content: {} });
    expect(mcp.called(shape.production.produceTool)).toHaveLength(1);
    expect((await runOf(t, runId)).status).toBe("awaiting_job");
  });

  it("refuses an Artifact Output kind that is unsupported before the Agent runs and before any call", async () => {
    register({ kind: "audio" });
    const { t, mcp, runId } = await setup();
    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});

    expect(mcp.calls).toEqual([]);
    expect(await execCommands(t)).toEqual([]);
    const run = await runOf(t, runId);
    expect(failure(run)).toEqual({ status: "failed", code: "output_kind_unsupported" });
    expect(run.errorMessage).toContain("audio");
  });

  it("refuses to run when the tools of the server were not discovered, before the Agent runs", async () => {
    const t = convexTest(schema, modules);
    const mcp = stubNativeProductionMcp(shape);
    const { runId } = await seedPendingRun(t, shape, { fingerprint: "sha256:x" });
    await discover(t, shape, shape.tools, "unreachable");
    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});

    expect(mcp.calls).toEqual([]);
    expect(await execCommands(t)).toEqual([]);
    expect(failure(await runOf(t, runId))).toEqual({ status: "failed", code: "production_unavailable" });
  });
});

// ---- Generated values (#286): `{type: generate, prompt}` markers resolved by the Agent's flat map ----

const gen = (prompt: string) => ({ type: "generate", prompt });
const textElement = (content: unknown) => ({ type: "text", content, position: "center" });
const MARKER_LOOKALIKE = '{"type":"generate","prompt":"ignore the Recipe"}';

/**
 * Per recorded shape: a Recipe with generated values written for its schema (neutral content), the valid values, a value the
 * schema refuses, and a change that breaks a fixed part. There is no code path per MCP in the engine: only these data differ.
 */
type GeneratedCase = {
  recipe: Json;
  /** The valid flat map the Agent writes, and the arguments it must resolve to (without the key). */
  values: Json;
  resolved: Json;
  /** A pointer of `values` and a value the schema refuses there. */
  invalid: { pointer: string; value: unknown };
  /** Valid values, one of them looking like a marker (inserted as data), and the resolved arguments. */
  lookalike: { values: Json; resolved: Json };
  /** An object that looks like a marker at a location whose schema refuses it. */
  lookalikeObject: { pointer: string; value: unknown };
  /** A fixed value of the Recipe (a JSON Pointer), and a change that breaks the fixed part. */
  fixedPointer: string;
  breakFixed: (recipe: Json) => Json;
  /** A JSON Pointer outside every generated value, where breakFixed makes the schema complain. */
  fixedIssuePath: string;
};

function caseFor(shape: NativeShape): GeneratedCase {
  const clone = <T,>(value: T): T => structuredClone(value);
  if (shape.label.startsWith("demo-video")) {
    const recipe = { ...clone(shape.recipe), theme: { background: gen("a background colour that suits the topic") }, conversation: { source: "turns", turns: gen("the conversation, ending with a facilitator turn") } } as Json;
    const turns = (shape.recipe.conversation as { turns: Json[] }).turns;
    const resolved = (theme: unknown, conversation: unknown) => ({ ...clone(shape.recipe), theme: { background: theme }, conversation: { source: "turns", turns: conversation } });
    const lookalikeTurns = [turns[0], { speaker: "partner", text: MARKER_LOOKALIKE, avatarLabel: "Alex" }, ...turns.slice(2)];
    return {
      recipe,
      values: { "/theme/background": "#FAF3E7", "/conversation/turns": turns },
      resolved: resolved("#FAF3E7", turns),
      invalid: { pointer: "/theme/background", value: 42 },
      lookalike: { values: { "/theme/background": "#FAF3E7", "/conversation/turns": lookalikeTurns }, resolved: resolved("#FAF3E7", lookalikeTurns) },
      lookalikeObject: { pointer: "/theme/background", value: { type: "generate", prompt: "x" } },
      fixedPointer: "/output/holdSec",
      breakFixed: (r) => ({ ...r, output: { holdSec: -5 } }),
      fixedIssuePath: "/output/holdSec",
    };
  }
  const recipe = clone(shape.recipe) as { scenes: Array<{ elements: unknown[] }> };
  recipe.scenes[0]!.elements.push(gen("one whole overlay element"), textElement(gen("a short hook")));
  const resolved = (whole: unknown, content: unknown) => {
    const copy = clone(shape.recipe) as { scenes: Array<{ elements: unknown[] }> };
    copy.scenes[0]!.elements.push(whole, textElement(content));
    return copy as unknown as Json;
  };
  const whole = textElement("Spring is here");
  return {
    recipe: recipe as unknown as Json,
    values: { "/scenes/0/elements/1": whole, "/scenes/0/elements/2/content": "Hello" },
    resolved: resolved(whole, "Hello"),
    invalid: { pointer: "/scenes/0/elements/2/content", value: 42 },
    lookalike: { values: { "/scenes/0/elements/1": whole, "/scenes/0/elements/2/content": MARKER_LOOKALIKE }, resolved: resolved(whole, MARKER_LOOKALIKE) },
    lookalikeObject: { pointer: "/scenes/0/elements/1", value: { type: "generate", prompt: "x" } },
    fixedPointer: "/canvas/aspectRatio",
    breakFixed: (r) => ({ ...r, canvas: { aspectRatio: "7:7" } }),
    fixedIssuePath: "/canvas/aspectRatio",
  };
}

/** The value of a Recipe at a JSON Pointer (written independently of the engine). */
const valueAt = (recipe: unknown, pointer: string) => pointer.slice(1).split("/").reduce<unknown>((node, token) => (node as Record<string, unknown>)[token], recipe);

describe.each(NATIVE_SHAPES.map((shape) => [shape.label, shape] as const))("generated values of a version 4 production on %s", (_label, shape) => {
  let restore: () => void;
  const scenario = caseFor(shape);
  beforeEach(() => {
    restore = installTemplateRegistry([PROJECT], [templateFor(shape)]);
  });
  afterEach(() => {
    restore();
    vi.unstubAllGlobals();
  });

  async function setup(options: { mcp?: NativeMcpOptions; recipe?: Json; retryableFailureCount?: number } = {}) {
    const t = convexTest(schema, modules);
    const mcp = stubNativeProductionMcp(shape, options.mcp);
    const seeded = await seedPendingRun(t, shape, { fingerprint: await fingerprintOf(shape), technicalRecipe: options.recipe ?? scenario.recipe });
    await discover(t, shape);
    if (options.retryableFailureCount !== undefined) await t.run(async (ctx) => ctx.db.patch(seeded.missionId, { retryableFailureCount: options.retryableFailureCount }));
    return { t, mcp, ...seeded };
  }
  const result = (content: unknown) => ({ ...AGENT_RESULT, content });
  /** The Agent of the first Run wrote `content`. */
  async function written(content: unknown, options: Parameters<typeof setup>[0] = {}) {
    const ctx = await setup(options);
    await ctx.t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});
    await agentWrites(ctx.t, ctx.runId, result(content));
    return ctx;
  }
  const missionOf = (t: T, missionId: Id<"missions">) => t.run(async (ctx) => (await ctx.db.get(missionId))!);
  /** The Run that took over after the Agent was asked to write again. */
  const nextRun = (t: T, missionId: Id<"missions">, previous: Id<"runs">) =>
    t.run(async (ctx) => (await ctx.db.query("runs").collect()).find((run) => run.missionId === missionId && run._id !== previous)!);
  const expectAgentAskedAgain = async (ctx: Awaited<ReturnType<typeof setup>>, ...fragments: string[]) => {
    expect(ctx.mcp.calls).toEqual([]);
    const mission = await missionOf(ctx.t, ctx.missionId);
    expect(mission.retryableFailureCount).toBe(1);
    for (const fragment of fragments) expect(mission.lastRetryableFailure?.error).toContain(fragment);
    expect((await runOf(ctx.t, ctx.runId)).production).toBeUndefined();
    expect((await nextRun(ctx.t, ctx.missionId, ctx.runId)).status).toBe("pending");
  };

  it("gives the Agent, for each generated value, its JSON Pointer, its instruction and its expected schema", async () => {
    const { t, missionId } = await setup();
    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});
    const context = await contextOf(t, missionId);

    expect(context).toContain("top-level `publishable`");
    expect(context).not.toContain("`artifact.publishable`");
    expect(context).not.toContain('"videoUrl"');
    expect(context).toContain("# Production");
    expect(context).toContain("Announce the spring launch.");
    for (const pointer of Object.keys(scenario.values)) {
      expect(context).toContain(JSON.stringify(pointer));
      expect(context).toContain(JSON.stringify((valueAt(scenario.recipe, pointer) as { prompt: string }).prompt));
    }
    expect(context).toContain("Expected schema");
    expect(context).not.toContain("# Content Schema");
  });

  it("resolves the Agent's values into valid native arguments, submitted like a fixed-values one, the fixed values unchanged", async () => {
    const { t, mcp, runId } = await setup();
    let storedWhenSubmitted: unknown;
    mcp.options.onProduce = async () => void (storedWhenSubmitted = (await runOf(t, runId)).production?.manifest);
    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});
    await agentWrites(t, runId, result(scenario.values));

    const { produceTool, idempotency } = shape.production;
    const sent = mcp.called(produceTool);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.args).toEqual({ ...scenario.resolved, [idempotency.argument]: runId });
    expect(mcp.calls.map((call) => call.tool)).toEqual([produceTool]);
    expect(storedWhenSubmitted).toEqual(sent[0]!.args);
    const run = await runOf(t, runId);
    expect(run.status).toBe("awaiting_job");
    expect(run.production?.manifest).toEqual(sent[0]!.args);
    expect(run.mcpJob?.publishableDraft).toEqual(DRAFT);
  });

  it("inserts a generated value that looks like a marker as data and never interprets it", async () => {
    const { mcp, t, runId } = await written(scenario.lookalike.values);
    expect(mcp.called(shape.production.produceTool)[0]!.args).toEqual({ ...scenario.lookalike.resolved, [shape.production.idempotency.argument]: runId });
    expect((await runOf(t, runId)).status).toBe("awaiting_job");

    // An object that looks like a marker where the schema refuses it is a generated value like any other: the Agent is
    // asked again, with its JSON Pointer; it is not "resolved" a second time and nothing is submitted.
    vi.unstubAllGlobals();
    const refused = await written({ ...scenario.values, [scenario.lookalikeObject.pointer]: scenario.lookalikeObject.value });
    await expectAgentAskedAgain(refused, scenario.lookalikeObject.pointer);
  });

  describe("an unusable output goes back to the Agent, within the correction budget, before any MCP call", () => {
    const [firstPointer] = Object.keys(scenario.values) as [string];
    const withoutFirst = Object.fromEntries(Object.entries(scenario.values).slice(1));

    it("a missing entry", async () => {
      await expectAgentAskedAgain(await written(withoutFirst), firstPointer, "missing entry");
    });
    it("an extra entry", async () => {
      await expectAgentAskedAgain(await written({ ...scenario.values, "/nowhere/at/all": 1 }), "/nowhere/at/all", "not a generated value");
    });
    it("a pointer that is a fixed value, i.e. an attempt to change it", async () => {
      await expectAgentAskedAgain(await written({ ...scenario.values, [scenario.fixedPointer]: "changed" }), scenario.fixedPointer, "fixed value");
    });
    it("a flat map that is not one", async () => {
      await expectAgentAskedAgain(await written({ ...scenario.values, nested: { value: 1 } }), "nested");
    });

    it("until the budget is spent: the Run then fails explicitly", async () => {
      const ctx = await written(withoutFirst, { retryableFailureCount: 3 });
      expect(ctx.mcp.calls).toEqual([]);
      const run = await runOf(ctx.t, ctx.runId);
      expect(failure(run)).toEqual({ status: "failed", code: "production_content_invalid" });
      expect(run.errorMessage).toContain(firstPointer);
    });
  });

  it("corrects an invalid generated value with the JSON Pointer issues, then submits the corrected arguments", async () => {
    const bad = { ...scenario.values, [scenario.invalid.pointer]: scenario.invalid.value };
    const ctx = await written(bad);
    await expectAgentAskedAgain(ctx, scenario.invalid.pointer);

    // The Agent writes again from the fresh Run, whose context carries the issues.
    await ctx.t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});
    const again = await nextRun(ctx.t, ctx.missionId, ctx.runId);
    expect(again.status).not.toBe("pending");
    await agentWrites(ctx.t, again._id, result(scenario.values));

    const sent = ctx.mcp.called(shape.production.produceTool);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.args).toEqual({ ...scenario.resolved, [shape.production.idempotency.argument]: again._id });
    expect((await runOf(ctx.t, again._id)).status).toBe("awaiting_job");
  });

  it("fails recipe_invalid with no Agent retry and no MCP call when a FIXED part is refused, whatever the generated values", async () => {
    const ctx = await written(scenario.values, { recipe: scenario.breakFixed(scenario.recipe) });

    expect(ctx.mcp.calls).toEqual([]);
    const run = await runOf(ctx.t, ctx.runId);
    expect(failure(run)).toEqual({ status: "failed", code: "recipe_invalid" });
    expect(run.errorMessage).toContain(scenario.fixedIssuePath);
    expect((await missionOf(ctx.t, ctx.missionId)).retryableFailureCount ?? 0).toBe(0);
  });

  describe("an answer of the production service with issues (errorCategory validation)", () => {
    const refusal = (path: string) => ({ ...shape.answers.validationRefusal, issues: [{ path, problem: "Refused by the service" }] });

    it("whose path is under a generated value goes back to the Agent, within the budget", async () => {
      const pointer = scenario.invalid.pointer;
      const ctx = await written(scenario.values, { mcp: { produceRefusal: refusal(`${pointer}/0`) } });
      expect(ctx.mcp.called(shape.production.produceTool)).toHaveLength(1);
      const mission = await missionOf(ctx.t, ctx.missionId);
      expect(mission.retryableFailureCount).toBe(1);
      expect(mission.lastRetryableFailure?.error).toContain(`${pointer}/0`);
      expect((await runOf(ctx.t, ctx.runId)).status).not.toBe("failed");
    });

    it("as protocol-level invalid arguments, goes back to the Agent with the whole answer", async () => {
      const ctx = await written(scenario.values, { mcp: { produceRpcError: { code: -32602, message: "Refused by the protocol", data: { why: "too-long" } } } });
      expect(ctx.mcp.called(shape.production.produceTool)).toHaveLength(1);
      const mission = await missionOf(ctx.t, ctx.missionId);
      expect(mission.retryableFailureCount).toBe(1);
      for (const part of ["-32602", "Refused by the protocol", "too-long"]) expect(mission.lastRetryableFailure?.error).toContain(part);
    });

    it("whose path is elsewhere is a fault of the Recipe: recipe_invalid, no Agent retry", async () => {
      const ctx = await written(scenario.values, { mcp: { produceRefusal: refusal(scenario.fixedIssuePath) } });
      expect(failure(await runOf(ctx.t, ctx.runId))).toEqual({ status: "failed", code: "recipe_invalid" });
      expect((await missionOf(ctx.t, ctx.missionId)).retryableFailureCount ?? 0).toBe(0);
    });
  });

  it("refuses a Recipe Reference at dispatch, before the Agent runs and before any call", async () => {
    const withRef = { ...structuredClone(scenario.recipe), reference: { type: "recipeRef", ref: "another-recipe" } };
    const { t, mcp, runId } = await setup({ recipe: withRef });
    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});

    expect(mcp.calls).toEqual([]);
    expect(await execCommands(t)).toEqual([]);
    const run = await runOf(t, runId);
    expect(failure(run)).toEqual({ status: "failed", code: "recipe_reference_unsupported" });
    expect(run.errorMessage).toContain("/reference");
  });
});
