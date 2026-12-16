import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import type { Id } from "../_generated/dataModel";
import { installTemplateRegistry } from "./helpers/template_registry.helpers";
import { insertInstance } from "./instance_fixture";
import { httpAnswer } from "./helpers/fake_mcp_server.helpers";
import { NATIVE_SHAPES, stubNativeProductionMcp, type NativeMcpOptions, type NativeTool } from "./helpers/native_production_mcp.helpers";
import {
  AGENT_RESULT, OWNER, PROJECT, TYPE, agentWrites, discover, execCommands, failure, modules, runOf, seedPendingRun, templateFor,
} from "./helpers/native_production_run.helpers";

// The tool schema is read at install and update and kept without expiry (ADR-110): a Run makes no discovery call, and
// reads the schema again, once, only on a refusal that may come from it. The seam: run a Mission through the real
// dispatcher and reconciliation against a fake native MCP, whose `tools/list` is what the service says today.

const shape = NATIVE_SHAPES[0]!;
const { produceTool } = shape.production;
type T = ReturnType<typeof convexTest>;
type Json = Record<string, unknown>;

const changed = (change: (schema: Json) => Json): NativeTool[] =>
  shape.tools.map((tool) => (tool.name === produceTool ? { ...tool, inputSchema: change(tool.inputSchema) } : tool));
/** A contract that additionally demands `/mustHaveNewArgument`: the fixed values of the shape's Recipe do not hold it. */
const STRICTER = changed(({ $schema, ...schema }) => ({ $schema, type: "object", allOf: [schema, { required: ["mustHaveNewArgument"] }] }));

const gen = (prompt: string) => ({ type: "generate", prompt });
const withCaption = () => {
  const recipe = structuredClone(shape.recipe) as { scenes: Array<{ elements: unknown[] }> };
  recipe.scenes[0]!.elements.push({ type: "text", content: gen("a short hook"), position: "center" });
  return recipe as unknown as Json;
};
const CAPTION = "/scenes/0/elements/1/content";

let restore: () => void;
beforeEach(() => {
  restore = installTemplateRegistry([PROJECT], [templateFor(shape)]);
});
afterEach(() => {
  restore();
  vi.unstubAllGlobals();
});

type Options = { mcp?: NativeMcpOptions; stored?: NativeTool[]; recipe?: Json };

/** A Mission pending its first Run, a Schedule using its recipe, the stored schema and the fake service. */
async function setup({ mcp: mcpOptions, stored = shape.tools, recipe }: Options = {}) {
  const t = convexTest(schema, modules);
  const mcp = stubNativeProductionMcp(shape, mcpOptions);
  const seeded = await seedPendingRun(t, shape, recipe === undefined ? {} : { technicalRecipe: recipe });
  const scheduleId = await t.run(async (ctx) => {
    const { recipeSnapshot } = (await ctx.db.get(seeded.missionId))!;
    await ctx.db.insert("productionRecipeVersions", {
      instanceId: PROJECT, recipeId: recipeSnapshot!.recipeId, version: 1, technicalRecipe: recipeSnapshot!.technicalRecipe!, instructions: "i", constraints: [], createdAt: Date.now(),
    });
    const now = Date.now();
    await insertInstance(ctx, { jobId: "job-instance", status: "running", runtimeStatus: "linked", runtimeReady: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), openclawId: PROJECT, userId: OWNER });
    return await ctx.db.insert("schedules", {
      ownerId: OWNER, instanceId: PROJECT, templateId: shape.templateId, type: TYPE, payload: {}, recipeId: recipeSnapshot!.recipeId,
      unit: "daily", hour: 9, minute: 0, timezone: "UTC", status: "active", nextRunAt: now + 86_400_000, createdAt: now, updatedAt: now,
    });
  });
  await discover(t, shape, stored);
  return { t, mcp, scheduleId, ...seeded };
}
type Setup = Awaited<ReturnType<typeof setup>>;

const dispatch = (ctx: Setup) => ctx.t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});
async function run(options: Options = {}, content: Json = {}) {
  const ctx = await setup(options);
  await dispatch(ctx);
  await agentWrites(ctx.t, ctx.runId, { ...AGENT_RESULT, content });
  return ctx;
}
const discoveryCalls = (ctx: Setup) => ctx.mcp.seen.filter((request) => request.method === "tools/list").length;
const scheduleOf = (ctx: Setup) => ctx.t.run(async (c) => (await c.db.get(ctx.scheduleId))!);
const missionOf = (ctx: Setup) => ctx.t.run(async (c) => (await c.db.get(ctx.missionId))!);
const storedSchema = (t: T) => t.run(async (ctx) => (await ctx.db.query("mcpToolSchemas").collect()).find((row) => row.tool === produceTool)!.effectiveInputSchemaJson);
const expectNotPaused = async (ctx: Setup) => expect(await scheduleOf(ctx)).toMatchObject({ status: "active" });
const nextRun = (ctx: Setup) => ctx.t.run(async (c) => (await c.db.query("runs").collect()).find((r) => r.missionId === ctx.missionId && r._id !== ctx.runId)!);
const owner = (ctx: Setup) => ctx.t.withIdentity({ subject: OWNER, tokenIdentifier: OWNER });

describe("a Run that meets no schema-related refusal", () => {
  it("needs no validation of the Recipe and makes no discovery call", async () => {
    const ctx = await run();
    expect((await runOf(ctx.t, ctx.runId)).status).toBe("awaiting_job");
    expect(discoveryCalls(ctx)).toBe(0);
  });
});

describe("a stored schema that is too strict", () => {
  it("is read again once: the fresh one accepts the values, the Run succeeds and nothing is declared incompatible", async () => {
    const ctx = await run({ stored: STRICTER });

    expect((await runOf(ctx.t, ctx.runId)).status).toBe("awaiting_job");
    expect(ctx.mcp.called(produceTool)).toHaveLength(1);
    expect(discoveryCalls(ctx)).toBe(1);
    expect(await storedSchema(ctx.t)).not.toContain("mustHaveNewArgument");
    await expectNotPaused(ctx);
  });
});

describe("fixed values refused by the stored schema", () => {
  it("are confirmed on a fresh one, then fail before the Agent runs, naming the field, and pause the Schedule", async () => {
    const ctx = await setup({ recipe: shape.badRecipe });
    await dispatch(ctx);

    const failed = await runOf(ctx.t, ctx.runId);
    expect(failure(failed)).toEqual({ status: "failed", code: "recipe_invalid" });
    expect(failed.errorMessage).toContain("/scenes/0/duration");
    expect(failed.errorMessage).not.toMatch(/validat/i);
    expect(await execCommands(ctx.t)).toEqual([]);
    expect(ctx.mcp.calls).toEqual([]);
    expect(discoveryCalls(ctx)).toBe(1);
    const paused = await scheduleOf(ctx);
    expect(paused).toMatchObject({ status: "paused", pausedReason: "recipe incompatible", recipeId: (await missionOf(ctx)).recipeSnapshot!.recipeId });
    expect(paused.pausedDetail).toContain("/scenes/0/duration");
  });

  it("leave the Schedule paused until the user resumes it", async () => {
    const ctx = await setup({ recipe: shape.badRecipe });
    await dispatch(ctx);
    // A fresh read that accepts anything resumes nothing by itself.
    await discover(ctx.t, shape);
    expect(await scheduleOf(ctx)).toMatchObject({ status: "paused" });

    await owner(ctx).mutation(api.schedules.resume, { scheduleId: ctx.scheduleId });
    const resumed = await scheduleOf(ctx);
    expect(resumed).toMatchObject({ status: "active" });
    expect(resumed.pausedReason).toBeUndefined();
    expect(resumed.pausedDetail).toBeUndefined();
  });

  it("of a version the Schedules no longer use pause nothing", async () => {
    const ctx = await setup({ recipe: shape.badRecipe });
    await ctx.t.run(async (c) => {
      const { recipeSnapshot } = (await c.db.get(ctx.missionId))!;
      await c.db.insert("productionRecipeVersions", { instanceId: PROJECT, recipeId: recipeSnapshot!.recipeId, version: 2, technicalRecipe: shape.recipe, instructions: "i", constraints: [], createdAt: Date.now() });
    });
    await dispatch(ctx);
    expect(failure(await runOf(ctx.t, ctx.runId)).code).toBe("recipe_invalid");
    await expectNotPaused(ctx);
  });
});

describe("a stored schema that is too loose", () => {
  const refusal = { why: "Unknown arguments" };

  it("is read again once when the service refuses, and the refusal is evaluated on the fresh copy", async () => {
    const ctx = await run({ mcp: { produceRefusal: refusal, tools: STRICTER } });

    const failed = await runOf(ctx.t, ctx.runId);
    expect(failure(failed)).toEqual({ status: "failed", code: "recipe_invalid" });
    expect(failed.errorMessage).toContain("/mustHaveNewArgument");
    expect(failed.errorMessage).toContain("Unknown arguments");
    expect(discoveryCalls(ctx)).toBe(1);
    expect(ctx.mcp.called(produceTool)).toHaveLength(1);
    expect(await storedSchema(ctx.t)).toContain("mustHaveNewArgument");
    expect(await scheduleOf(ctx)).toMatchObject({ status: "paused", pausedReason: "recipe incompatible" });
  });

  it("keeps the service's refusal and pauses nothing when the fresh schema accepts the values", async () => {
    const ctx = await run({ mcp: { produceRefusal: refusal } });

    const failed = await runOf(ctx.t, ctx.runId);
    expect(failure(failed)).toEqual({ status: "failed", code: "production_failed" });
    expect(failed.errorMessage).toContain("Unknown arguments");
    expect(discoveryCalls(ctx)).toBe(1);
    await expectNotPaused(ctx);
  });
});

describe("the payload after generation", () => {
  it("is refused locally when a generated value is invalid: nothing is submitted, nothing is paused, the Agent writes again", async () => {
    const ctx = await run({ recipe: withCaption() }, { [CAPTION]: 42 });

    expect(ctx.mcp.calls).toEqual([]);
    expect(discoveryCalls(ctx)).toBe(1);
    expect((await missionOf(ctx)).lastRetryableFailure?.error).toContain(CAPTION);
    await expectNotPaused(ctx);
    expect((await nextRun(ctx)).status).toBe("pending");
  });

  it("hands the Agent what the service said when the fresh schema refuses the generated value", async () => {
    const tools = changed((schema) => JSON.parse(JSON.stringify(schema).replaceAll('"content":{', '"content":{"maxLength":1,')) as Json);
    const produceRefusal = { errorCategory: "validation", isRetryable: false, message: "Keep the hook to one letter" };
    const ctx = await run({ recipe: withCaption(), mcp: { produceRefusal, tools } }, { [CAPTION]: "Hello" });

    const error = (await missionOf(ctx)).lastRetryableFailure?.error;
    expect(error).toContain(CAPTION);
    expect(error).toContain("Keep the hook to one letter");
  });

  it("succeeds when only the stored copy refused the generated value", async () => {
    const stored = changed((schema) => JSON.parse(JSON.stringify(schema).replaceAll('"content":{', '"content":{"maxLength":1,')) as Json);
    const ctx = await run({ recipe: withCaption(), stored }, { [CAPTION]: "Hello" });
    expect((await runOf(ctx.t, ctx.runId)).status).toBe("awaiting_job");
    expect(discoveryCalls(ctx)).toBe(1);
  });
});

describe("technical, authentication and quota errors", () => {
  const envelope = (errorCategory: string) => ({ produceRefusal: { errorCategory, errorCode: "nope", isRetryable: false, message: "No" } });
  it.each([
    ["an authentication refusal", envelope("auth")],
    ["a quota refusal", envelope("quota")],
    ["a failure of the service's own provider", envelope("external_api")],
    ["an HTTP 401", { produceStatus: 401 }],
    ["an HTTP 429", { produceStatus: 429 }],
    ["an HTTP 503", { produceStatus: 503 }],
    ["a JSON-RPC internal error", { produceRpcError: { code: -32603, message: "Internal error" } }],
  ] satisfies Array<[string, NativeMcpOptions]>)("%s reads nothing again and pauses nothing", async (_label, mcp) => {
    const ctx = await run({ mcp: { ...mcp, tools: STRICTER } });
    expect(discoveryCalls(ctx)).toBe(0);
    await expectNotPaused(ctx);
  });
});

describe("one re-read per Run", () => {
  it("a second refusal in the same Run triggers none", async () => {
    // The dispatch reads again (the stored copy is too strict), then the service refuses the submission.
    const ctx = await run({ stored: STRICTER, mcp: { produceRefusal: { why: "No" } } });
    expect(failure(await runOf(ctx.t, ctx.runId)).code).toBe("production_failed");
    expect(discoveryCalls(ctx)).toBe(1);
  });

  it("a new Run of the Mission may read once again", async () => {
    const ctx = await run({ mcp: { produceRefusal: { why: "No" } } });
    expect(discoveryCalls(ctx)).toBe(1);

    await owner(ctx).mutation(api.missions.retryMission, { missionId: ctx.missionId, sourceRunId: ctx.runId });
    await dispatch(ctx);
    const retried = await nextRun(ctx);
    await agentWrites(ctx.t, retried._id, AGENT_RESULT);

    expect(failure(await runOf(ctx.t, retried._id)).code).toBe("production_failed");
    expect(discoveryCalls(ctx)).toBe(2);
  });
});

describe("a schema that cannot be read again", () => {
  it("fails the Run as service unavailable before the Agent runs, keeps the stored schema and the server ready, and pauses nothing", async () => {
    const ctx = await setup({ recipe: shape.badRecipe, mcp: { listStatus: 503 } });
    const before = await storedSchema(ctx.t);
    await dispatch(ctx);

    expect(failure(await runOf(ctx.t, ctx.runId))).toEqual({ status: "failed", code: "production_unavailable" });
    expect(await storedSchema(ctx.t)).toBe(before);
    expect(await ctx.t.run(async (c) => (await c.db.query("mcpDiscoveryStates").collect()).map((row) => row.state))).toEqual(["ready"]);
    await expectNotPaused(ctx);
  });

  it("does the same after a refusal of the service, keeping the refusal on the Run", async () => {
    const ctx = await run({ mcp: { produceRefusal: { why: "Unknown arguments" }, listStatus: 401 } });

    const failed = await runOf(ctx.t, ctx.runId);
    expect(failure(failed)).toEqual({ status: "failed", code: "production_unavailable" });
    expect(failed.errorMessage).toContain("Unknown arguments");
    expect(await ctx.t.run(async (c) => (await c.db.query("mcpDiscoveryStates").collect()).map((row) => row.state))).toEqual(["ready"]);
    await expectNotPaused(ctx);
  });
});

describe("the resubmission of a failed job", () => {
  const retryable: NativeMcpOptions = { outcome: () => "failed", failure: { ...(shape.answers.poll.failed.failure as Json), isRetryable: true } };
  const poll = (ctx: Setup) => ctx.t.action(internal.mission_dispatcher_node.pollExternalJobs, {});
  /** A submitted job that failed retryable and whose delay is over: the next poll sends the stored arguments again. */
  async function failedJob() {
    const ctx = await run({ mcp: { ...retryable } });
    await poll(ctx);
    await ctx.t.run(async (c) => c.db.patch(ctx.runId, { production: { ...(await c.db.get(ctx.runId))!.production!, retryNotBefore: Date.now() - 1 } }));
    return ctx;
  }
  const incompatible = async (ctx: Setup) => {
    const failed = await runOf(ctx.t, ctx.runId);
    expect(failure(failed)).toEqual({ status: "failed", code: "recipe_invalid" });
    expect(failed.errorMessage).toContain("/mustHaveNewArgument");
    expect(await scheduleOf(ctx)).toMatchObject({ status: "paused", pausedReason: "recipe incompatible" });
  };

  it("sends nothing when the stored schema now refuses the fixed values, confirmed on a fresh one", async () => {
    const ctx = await failedJob();
    await discover(ctx.t, shape, STRICTER);
    ctx.mcp.options.tools = STRICTER;
    await poll(ctx);

    expect(ctx.mcp.called(produceTool)).toHaveLength(1);
    expect(discoveryCalls(ctx)).toBe(1);
    await incompatible(ctx);
  });

  it("judges a refusal of the service on a schema read again", async () => {
    const ctx = await failedJob();
    ctx.mcp.options.produceRefusal = { why: "Unknown arguments" };
    ctx.mcp.options.tools = STRICTER;
    await poll(ctx);

    expect(ctx.mcp.called(produceTool)).toHaveLength(2);
    expect(discoveryCalls(ctx)).toBe(1);
    await incompatible(ctx);
  });

  it("keeps the failure of the job when the fresh schema accepts the values", async () => {
    const ctx = await failedJob();
    ctx.mcp.options.produceRefusal = { why: "Unknown arguments" };
    await poll(ctx);

    const failed = await runOf(ctx.t, ctx.runId);
    expect(failure(failed)).toEqual({ status: "failed", code: "external_job_failed" });
    expect(failed.errorMessage).toContain("Unknown arguments");
    await expectNotPaused(ctx);
  });
});

describe("the idempotency key OpenGroow injects", () => {
  const { argument } = shape.production.idempotency;
  const constrained = (key: Json) => changed(({ $schema, ...schema }) => ({ $schema, type: "object", allOf: [schema, { properties: { [argument]: key } }] }));

  it("is not a fixed value of the Recipe: a key the schema refuses fails the Run without pausing anything", async () => {
    const tools = constrained({ maxLength: 1 });
    const ctx = await run({ stored: tools, mcp: { tools } });

    const failed = await runOf(ctx.t, ctx.runId);
    expect(failure(failed)).toEqual({ status: "failed", code: "production_contract_error" });
    expect(failed.errorMessage).toContain(`/${argument}`);
    expect(ctx.mcp.calls).toEqual([]);
    await expectNotPaused(ctx);
  });

  it("is judged the same way for a failed job's next key", async () => {
    // The first key is the Run id; the key of a new attempt holds a ":".
    const tools = constrained({ not: { pattern: ":" } });
    const ctx = await run({ stored: tools, mcp: { tools, outcome: () => "failed", failure: { ...(shape.answers.poll.failed.failure as Json), isRetryable: true } } });
    await ctx.t.action(internal.mission_dispatcher_node.pollExternalJobs, {});
    await ctx.t.run(async (c) => c.db.patch(ctx.runId, { production: { ...(await c.db.get(ctx.runId))!.production!, retryNotBefore: Date.now() - 1 } }));
    await ctx.t.action(internal.mission_dispatcher_node.pollExternalJobs, {});

    const failed = await runOf(ctx.t, ctx.runId);
    expect(failure(failed)).toEqual({ status: "failed", code: "external_job_failed" });
    expect(failed.errorMessage).toContain("idempotency key");
    expect(ctx.mcp.called(produceTool)).toHaveLength(1);
    await expectNotPaused(ctx);
  });
});
