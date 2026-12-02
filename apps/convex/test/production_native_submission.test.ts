import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { internal } from "../_generated/api";
import schema from "../schema";
import type { Id } from "../_generated/dataModel";
import { RUNTIME_OPENCLAW_EXEC, RUNTIME_OPENCLAW_EXEC_RESULT, RUNTIME_WORKSPACE_FILE_READ, RUNTIME_WORKSPACE_FILE_READ_RESULT, buildRuntimeResultEventId } from "@opengroow/protocol";
import { fixtureTemplate, installTemplateRegistry } from "./helpers/template_registry.helpers";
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
        publish: { kind: "video" },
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

    const { produceTool, validateTool, idempotency } = shape.production;
    const sent = calls.called(produceTool);
    expect(sent).toHaveLength(1);
    const key = sent[0]!.args[idempotency.argument];
    expect(key).toBe(runId);
    expect(sent[0]!.args).toEqual({ ...shape.recipe, [idempotency.argument]: runId });
    expect(sent[0]!.authorization).toBe(`Bearer ${API_KEY}`);
    // validateTool ran before submission with the very same arguments; its normalised answer was not used as arguments.
    expect(calls.calls.map((c) => c.tool)).toEqual([validateTool, produceTool]);
    expect(calls.called(validateTool)[0]!.args).toEqual(sent[0]!.args);
    expect(sent[0]!.args).not.toEqual(shape.answers.validate.resolved);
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

  it("fails the Run recipe_invalid, without an Agent retry and before any MCP call, when the fixed arguments fail the schema", async () => {
    const { t, mcp, runId, missionId } = await submitted({ snapshot: { technicalRecipe: shape.badRecipe } });

    expect(mcp.calls).toEqual([]);
    const run = await runOf(t, runId);
    expect(failure(run)).toEqual({ status: "failed", code: "recipe_invalid" });
    expect(run.production).toBeUndefined();
    expect(await execCommands(t)).toHaveLength(1);
    expect((await t.run(async (ctx) => ctx.db.get(missionId)))?.status).not.toBe("todo");
  });

  it("refuses a Recipe that still holds an unresolved marker before any MCP call", async () => {
    const withMarker = { ...shape.recipe, extra: { type: "generate", prompt: "a calm hook" } };
    const { t, mcp, runId } = await submitted({ snapshot: { technicalRecipe: withMarker } });

    expect(mcp.calls).toEqual([]);
    const run = await runOf(t, runId);
    expect(failure(run)).toEqual({ status: "failed", code: "recipe_invalid" });
    expect(run.errorMessage).toContain("/extra");
  });

  it("does not submit when validateTool refuses, and a certain refusal of the production tool is recipe_invalid, not retried", async () => {
    const refused = await submitted({ mcp: { validateRefusal: shape.answers.validationRefusal } });
    expect(refused.mcp.called(shape.production.produceTool)).toEqual([]);
    expect(failure(await runOf(refused.t, refused.runId))).toEqual({ status: "failed", code: "recipe_invalid" });
    vi.unstubAllGlobals();

    const produced = await submitted({ mcp: { produceRefusal: shape.answers.validationRefusal } });
    await produced.t.action(internal.mission_dispatcher_node.reconcileRuns, {});
    expect(produced.mcp.called(shape.production.produceTool)).toHaveLength(1);
    expect(failure(await runOf(produced.t, produced.runId))).toEqual({ status: "failed", code: "recipe_invalid" });
  });

  describe("idempotency", () => {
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

        expect(mcp.called(shape.production.produceTool)).toEqual([]);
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

  it("refuses an Artifact Output kind other than video before the Agent runs and before any call", async () => {
    register({ kind: "image" });
    const { t, mcp, runId } = await setup();
    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});

    expect(mcp.calls).toEqual([]);
    expect(await execCommands(t)).toEqual([]);
    const run = await runOf(t, runId);
    expect(failure(run)).toEqual({ status: "failed", code: "output_kind_unsupported" });
    expect(run.errorMessage).toContain("image");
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

  it("leaves a version 4 Run awaiting its job alone for the version 3 poller", async () => {
    const { t, mcp, runId } = await submitted();
    const before = mcp.calls.length;

    await t.action(internal.mission_dispatcher_node.pollExternalJobs, {});

    expect(mcp.calls).toHaveLength(before);
    expect((await runOf(t, runId)).status).toBe("awaiting_job");
  });
});
