import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import type { Id } from "../_generated/dataModel";
import { installTemplateRegistry } from "./helpers/template_registry.helpers";
import { insertInstance } from "./instance_fixture";
import { NATIVE_SHAPES, stubNativeProductionMcp, type NativeMcpOptions, type NativeShape, type NativeTool } from "./helpers/native_production_mcp.helpers";

// A fixed-values Mission of a version 4 Mission type, submitted to a native MCP (ADR-094, #283). The seam: run the Mission
// through the real dispatcher and reconciliation against a fake native MCP built from recorded answers. The same tests run
// over every shape (the native video MCP and the demo video MCP): there is no code path per MCP.
import {
  modules, PROJECT, OWNER, API_KEY, TYPE, DRAFT, templateFor, withoutKey, discover, fingerprintOf, seedPendingRun, agentWrites, AGENT_RESULT, failure, runOf, execCommands, contextOf, type T, type Json,
} from "./helpers/native_production_run.helpers";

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
    const seeded = await seedPendingRun(t, shape, options.snapshot);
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

  it("fails the Run recipe_invalid before the Agent runs and before any tool call, when the fixed arguments fail the schema", async () => {
    const { t, mcp, runId, missionId } = await setup({ snapshot: { technicalRecipe: shape.badRecipe } });
    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});

    expect(mcp.calls).toEqual([]);
    const run = await runOf(t, runId);
    expect(failure(run)).toEqual({ status: "failed", code: "recipe_invalid" });
    expect(run.production).toBeUndefined();
    expect(await execCommands(t)).toEqual([]);
    expect((await t.run(async (ctx) => ctx.db.get(missionId)))?.status).not.toBe("todo");
  });

  it("refuses a Recipe whose marker sits where the schema allows nothing, as a fixed-part fault, before any tool call", async () => {
    const withMarker = { ...shape.recipe, extra: { type: "generate", prompt: "a calm hook" } };
    const { t, mcp, runId } = await setup({ snapshot: { technicalRecipe: withMarker } });
    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});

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

  describe("a stored schema that changes while the Agent runs", () => {
    const changed = (change: (schema: Json) => Json): NativeTool[] =>
      shape.tools.map((tool) => (tool.name === shape.production.produceTool ? { ...tool, inputSchema: change(tool.inputSchema) } : tool));

    it("still accepting the arguments, the production goes on and records the new fingerprint on the Run", async () => {
      const tools = changed((schema) => ({ ...schema, title: "Produce a video, second edition" }));
      const { t, mcp, runId } = await setup();
      await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});
      await discover(t, shape, tools);
      await agentWrites(t, runId, AGENT_RESULT);

      expect(mcp.called(shape.production.produceTool)).toHaveLength(1);
      expect(mcp.seen.filter((request) => request.method === "tools/list")).toEqual([]);
      const run = await runOf(t, runId);
      expect(run.status).toBe("awaiting_job");
      expect(run.production?.fingerprint).toBe(await fingerprintOf(shape, tools));
    });

    it("now refusing them, as the service confirms, fails recipe_invalid with no tool call", async () => {
      const tools = changed(({ $schema, ...schema }) => ({ $schema, type: "object", allOf: [schema, { required: ["mustHaveNewArgument"] }] }));
      const { t, mcp, runId } = await setup({ mcp: { tools } });
      await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});
      await discover(t, shape, tools);
      await agentWrites(t, runId, AGENT_RESULT);

      expect(mcp.calls).toEqual([]);
      const run = await runOf(t, runId);
      expect(failure(run)).toEqual({ status: "failed", code: "recipe_invalid" });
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
    const { runId } = await seedPendingRun(t, shape);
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
    const seeded = await seedPendingRun(t, shape, { technicalRecipe: options.recipe ?? scenario.recipe });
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

  it("fails recipe_invalid with no Agent retry and no tool call when a FIXED part is refused, whatever the generated values", async () => {
    const ctx = await setup({ recipe: scenario.breakFixed(scenario.recipe) });
    await ctx.t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});
    // The check before the Agent is lenient around unions: there, the complete arguments tell.
    if ((await runOf(ctx.t, ctx.runId)).status !== "failed") await agentWrites(ctx.t, ctx.runId, result(scenario.values));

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
