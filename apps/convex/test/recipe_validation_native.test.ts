import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { convexTest } from "convex-test";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import type { Id } from "../_generated/dataModel";
import { insertInstance } from "./instance_fixture";
import { fixtureTemplate, installTemplateRegistry } from "./helpers/template_registry.helpers";
import { insertCustomRecipe } from "./helpers/starting_recipe.helpers";
import { schemaFingerprint } from "../mcp_tool_schemas";

// Version 4 Recipe validation (ADR-094, #282): the Recipe of a native-MCP Mission type is validated locally by Ajv against the
// Effective Tool Schema in the discovery cache. No MCP is called (fetch is stubbed to fail), the verdict carries the schema
// fingerprint, a schema change makes it stale and pauses the Schedules, a revalidation resumes them.

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../production_recipes.ts": () => import("../production_recipes.js"),
  "../mcp_tool_refresh.ts": () => import("../mcp_tool_refresh.js"),
  "../project_templates.ts": () => import("../project_templates.js"),
  "../recipe_save.ts": () => import("../recipe_save.js"),
  "../recipe_save_node.ts": () => import("../recipe_save_node.js"),
  "../mcp_tool_schemas.ts": () => import("../mcp_tool_schemas.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../schedules.ts": () => import("../schedules.js"),
  "../missions.ts": () => import("../missions.js"),
  "../bundled_recipes.ts": () => import("../bundled_recipes.js"),
};

const INSTANCE = "instance-native-validation";
const TEMPLATE = "@example/native-video";
const TYPE = "render_video";
const SERVER = "video-engine";
const OWNER = { name: "Owner", email: "o@example.com", tokenIdentifier: "test|owner-nv", subject: "owner-nv" };
const DAILY = { unit: "daily" as const, hour: 9, minute: 0 };

type Tool = { name: string; description?: string; inputSchema: Record<string, unknown>; outputSchema?: Record<string, unknown> };
const recorded = (JSON.parse(readFileSync(join(import.meta.dirname, "fixtures/mcp/recordings/native-video.json"), "utf8")) as { tools: Tool[] }[]).flatMap((page) => page.tools);
const produce = recorded.find((tool) => tool.name === "produce_video")!;

const SCENE = { duration: 3, layout: { type: "single" }, elements: [{ type: "video", slot: "main", source: { type: "existing", url: "https://example.com/a.mp4" } }] };
const GOOD = { canvas: { aspectRatio: "9:16" }, scenes: [SCENE] };

const template = (kind: string = "video") =>
  fixtureTemplate(TEMPLATE, {
    schemaVersion: 4,
    mcpServers: [{ name: SERVER, transport: "streamable-http", url: "https://video.example.com/mcp" }],
    missionTypes: [
      {
        type: TYPE, label: "Video", kind: "creative", fields: [],
        production: { server: SERVER, produceTool: "produce_video", idempotency: { argument: "idempotencyKey" }, artifactOutputs: [{ path: "/structuredContent/videoUrl", kind }] },
      },
    ],
  } as never);

let restore: () => void;
let fetchSpy: ReturnType<typeof vi.fn<any[], unknown>>;
function register(kind?: string) {
  restore?.();
  restore = installTemplateRegistry([INSTANCE], [template(kind)]);
}
beforeEach(() => {
  // No MCP is reachable: a version 4 validation that called one would fail.
  fetchSpy = vi.fn<any[], unknown>(async () => {
    throw new Error("no network in this test");
  });
  vi.stubGlobal("fetch", fetchSpy);
  register();
});
afterEach(() => {
  restore();
  vi.unstubAllGlobals();
});

type T = ReturnType<typeof convexTest>;

const discover = (t: T, tools: Tool[] = recorded) =>
  t.mutation(internal.mcp_tool_schemas.recordDiscovery, {
    instanceId: INSTANCE, templateId: TEMPLATE,
    discovered: [{ server: SERVER, tools: tools.map((tool) => ({ name: tool.name, inputSchemaJson: JSON.stringify(tool.inputSchema), ...(tool.outputSchema ? { outputSchemaJson: JSON.stringify(tool.outputSchema) } : {}) })) }],
  });

async function setup(tools: Tool[] = recorded) {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    const now = new Date().toISOString();
    await insertInstance(ctx, { jobId: "job-nv", status: "running", createdAt: now, openclawId: INSTANCE, updatedAt: now, userId: OWNER.subject });
    const ms = Date.now();
    await ctx.db.insert("projectAgents", {
      instanceId: INSTANCE, templateId: TEMPLATE, status: "active", workspaceKey: "ws-nv", openclawAgentName: "video",
      mcpServerKeys: [], config: { apiKey: "project-key" }, createdAt: ms, updatedAt: ms,
    });
  });
  await discover(t, tools);
  const owner = t.withIdentity(OWNER);
  const recipeId = await t.run((ctx) => insertCustomRecipe(ctx, INSTANCE, { templateId: TEMPLATE, missionType: TYPE, name: "Reel", instructions: "Be calm." }));
  return { t, owner, recipeId };
}

const save = (owner: ReturnType<T["withIdentity"]>, recipeId: Id<"productionRecipes">, technicalRecipe: Record<string, unknown> = GOOD) =>
  owner.action(api.recipe_save_node.saveVersion, { instanceId: INSTANCE, recipeId, technicalRecipe, instructions: "Write a calm hook.", constraints: [] });
const versions = (t: T, recipeId: Id<"productionRecipes">) => t.run((ctx) => ctx.db.query("productionRecipeVersions").collect().then((rows) => rows.filter((r) => r.recipeId === recipeId)));
const records = (t: T, recipeId: Id<"productionRecipes">) => t.run((ctx) => ctx.db.query("recipeVersionValidations").collect().then((rows) => rows.filter((r) => r.recipeId === recipeId)));
const fingerprintOf = (tool: Tool) => schemaFingerprint(JSON.stringify(tool.inputSchema), tool.outputSchema ? JSON.stringify(tool.outputSchema) : undefined);

describe("saving a Recipe of a version 4 Mission type", () => {
  it("accepts fixed values valid against the recorded schema, with the fingerprint, without any MCP call, and stores the Recipe as written", async () => {
    const { t, owner, recipeId } = await setup();
    const result = await save(owner, recipeId);
    const fingerprint = await fingerprintOf(produce);
    expect(result).toMatchObject({ ok: true, version: 2, fingerprint });
    expect(result).not.toHaveProperty("schemaVersion");
    expect(fetchSpy).not.toHaveBeenCalled();
    const stored = (await versions(t, recipeId)).find((v) => v.version === 2)!;
    expect(stored.technicalRecipe).toEqual(GOOD);
    expect(stored.schemaVersion).toBeUndefined();
    expect(await records(t, recipeId)).toEqual([expect.objectContaining({ version: 2, status: "accepted", fingerprint })]);
    expect((await records(t, recipeId))[0]).not.toHaveProperty("schemaVersion");
  });

  it("refuses an invalid Recipe with JSON Pointer paths, and inserts nothing", async () => {
    const { t, owner, recipeId } = await setup();
    const result = await save(owner, recipeId, { canvas: { aspectRatio: "5:1" }, scenes: [{ ...SCENE, layout: { type: "nope" } }] });
    expect(result).toMatchObject({ ok: false, kind: "rejected" });
    const paths = (result as { issues: { path: string }[] }).issues.map((issue) => issue.path);
    expect(paths).toContain("/canvas/aspectRatio");
    expect(paths.some((path) => path.startsWith("/scenes/0/layout"))).toBe(true);
    expect(await versions(t, recipeId)).toHaveLength(1);
    expect(await records(t, recipeId)).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("accepts generate markers without generated values, and refuses a wrong fixed value next to them", async () => {
    const { owner, recipeId } = await setup();
    const marked = { canvas: { aspectRatio: { type: "generate", prompt: "Pick the best ratio" } }, scenes: [SCENE] };
    expect(await save(owner, recipeId, marked)).toMatchObject({ ok: true });
    const bad = await save(owner, recipeId, { canvas: { aspectRatio: { type: "generate", prompt: "p" } }, scenes: [{ ...SCENE, duration: "long" }] });
    expect(bad).toMatchObject({ ok: false, kind: "rejected" });
    expect((bad as { issues: { path: string }[] }).issues.map((issue) => issue.path)).toContain("/scenes/0/duration");
  });

  it("refuses a marker where the schema also accepts the literal marker shape", async () => {
    const open: Tool = { name: "produce_video", inputSchema: { type: "object", properties: { prompt: {} } }, outputSchema: { type: "object" } };
    const { t, owner, recipeId } = await setup([open]);
    const result = await save(owner, recipeId, { prompt: { type: "generate", prompt: "write it" } });
    expect(result).toMatchObject({ ok: false, kind: "rejected", message: expect.stringContaining("ambiguous") });
    expect(await versions(t, recipeId)).toHaveLength(1);
  });

  it.each(["image", "carousel"])("validates a recipe targeting a native %s", async (kind) => {
    register(kind);
    const { owner, recipeId } = await setup();
    expect(await save(owner, recipeId)).toMatchObject({ ok: true });
  });

  it("refuses with an explicit reason a Mission type whose Artifact Output is unsupported", async () => {
    register("audio");
    const { t, owner, recipeId } = await setup();
    const result = await save(owner, recipeId);
    expect(result).toMatchObject({ ok: false, kind: "rejected", message: expect.stringContaining('kind "audio"') });
    expect(await versions(t, recipeId)).toHaveLength(1);
    expect(await records(t, recipeId)).toEqual([]);
  });

  it("says the schema is not discovered, and records nothing, when the cache holds no schema for the produce tool", async () => {
    const { t, owner, recipeId } = await setup([recorded.find((tool) => tool.name !== "produce_video")!]);
    expect(await save(owner, recipeId)).toMatchObject({ ok: false, kind: "unavailable", message: expect.stringContaining("not been discovered") });
    expect(await records(t, recipeId)).toEqual([]);
  });
});

describe("the verdict follows the schema", () => {
  const changed = (): Tool[] => recorded.map((tool) => (tool.name === "produce_video" ? { ...tool, inputSchema: { ...tool.inputSchema, description: "A new revision of the contract" } } : tool));

  async function withSchedule() {
    const ctx = await setup();
    expect(await save(ctx.owner, ctx.recipeId)).toMatchObject({ ok: true });
    const { scheduleId } = await ctx.owner.mutation(api.schedules.create, {
      instanceId: INSTANCE, templateId: TEMPLATE, type: TYPE, payload: {}, frequency: DAILY, timezone: "UTC", recipeId: ctx.recipeId,
    } as never);
    return { ...ctx, scheduleId };
  }

  it("goes stale when the effective schema changes, pausing the Schedules; a revalidation resumes them", async () => {
    const { t, owner, recipeId, scheduleId } = await withSchedule();
    await discover(t, changed());
    const rows = await records(t, recipeId);
    expect(rows.map((r) => r.status)).toEqual(["accepted", "stale"]);
    expect(rows[1]!.fingerprint).toBe(await fingerprintOf(changed().find((tool) => tool.name === "produce_video")!));
    expect(rows[1]!.fingerprint).not.toBe(rows[0]!.fingerprint);
    expect(await t.run((ctx) => ctx.db.get(scheduleId))).toMatchObject({ status: "paused", pausedReason: "recipe unavailable" });
    expect((await owner.query(api.production_recipes.get, { instanceId: INSTANCE, recipeId }))?.latest).toMatchObject({ version: 2, usable: false });

    expect(await owner.action(api.recipe_validation_node.revalidate, { instanceId: INSTANCE, recipeId, version: 2 })).toMatchObject({ ok: true });
    expect((await records(t, recipeId)).map((r) => r.status)).toEqual(["accepted", "stale", "accepted"]);
    expect(await t.run((ctx) => ctx.db.get(scheduleId))).toMatchObject({ status: "active" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("stays accepted when the same schema is discovered again", async () => {
    const { t, recipeId, scheduleId } = await withSchedule();
    await discover(t);
    expect((await records(t, recipeId)).map((r) => r.status)).toEqual(["accepted"]);
    expect(await t.run((ctx) => ctx.db.get(scheduleId))).toMatchObject({ status: "active" });
  });

  it("a revalidation against a schema that now refuses the Recipe records a rejection with its issues and the fingerprint", async () => {
    const { t, owner, recipeId } = await withSchedule();
    const stricter = recorded.map((tool) => (tool.name === "produce_video" ? { ...tool, inputSchema: { ...tool.inputSchema, required: [...(tool.inputSchema.required as string[]), "title"] } } : tool));
    await discover(t, stricter);
    expect(await owner.action(api.recipe_validation_node.revalidate, { instanceId: INSTANCE, recipeId, version: 2 })).toMatchObject({ ok: false, kind: "rejected" });
    const latest = (await records(t, recipeId)).at(-1)!;
    expect(latest).toMatchObject({ status: "rejected", issues: [expect.objectContaining({ path: "/title" })] });
    expect(latest.fingerprint).toBeDefined();
  });
});

describe("the Recipe Snapshot of a Mission (#283)", () => {
  it("requires a native verdict even before the migration processes a proprietary acceptance", async () => {
    const { t, owner, recipeId } = await setup();
    await t.run((ctx) => ctx.db.insert("recipeVersionValidations", {
      instanceId: INSTANCE, recipeId, version: 1, schemaVersion: "1", status: "accepted", validatedAt: 1,
    }));
    expect((await owner.query(api.production_recipes.get, { instanceId: INSTANCE, recipeId }))?.latest).toMatchObject({
      usable: false, validation: { status: "stale" },
    });
    await expect(owner.mutation(api.missions.create, {
      instanceId: INSTANCE, templateId: TEMPLATE, type: TYPE, payload: {}, recipe: { recipeId },
    } as never)).rejects.toThrow(/not validated/);
  });

  it("pins the fingerprint of the Effective Tool Schema the version was validated against", async () => {
    const { t, owner, recipeId } = await setup();
    await save(owner, recipeId);
    const { missionId } = await owner.mutation(api.missions.create, { instanceId: INSTANCE, templateId: TEMPLATE, type: TYPE, payload: {}, recipe: { recipeId } } as never);
    const snapshot = (await t.run((ctx) => ctx.db.get(missionId)))?.recipeSnapshot;
    expect(snapshot).toMatchObject({ version: 2, technicalRecipe: GOOD, fingerprint: await fingerprintOf(produce) });
  });
});

describe("a Bundled Recipe of a version 4 Mission type", () => {
  it("becomes usable through the local validation alone, so a Schedule can use it", async () => {
    const { t, owner } = await setup();
    const { recipeId, version } = await t.run(async (ctx) => {
      const id = await ctx.db.insert("productionRecipes", { instanceId: INSTANCE, templateId: TEMPLATE, missionType: TYPE, name: "Bundled", description: "", bundledId: "reel" });
      await ctx.db.insert("productionRecipeVersions", { instanceId: INSTANCE, recipeId: id, version: 1, technicalRecipe: GOOD, instructions: "i", constraints: [], createdAt: Date.now() });
      return { recipeId: id, version: 1 };
    });
    const create = () => owner.mutation(api.schedules.create, { instanceId: INSTANCE, templateId: TEMPLATE, type: TYPE, payload: {}, frequency: DAILY, timezone: "UTC", recipeId } as never);
    await expect(create()).rejects.toThrow(/not validated/);
    await t.action(internal.recipe_validation_node.validateVersion, { recipeId, version });
    await expect(create()).resolves.toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});


describe("the Recipe Editor input schema", () => {
  it("exposes the native schema only to the project owner and preserves its JSON Schema keywords", async () => {
    const { t, owner } = await setup();
    const target = { instanceId: INSTANCE, templateId: TEMPLATE, missionType: TYPE };
    const schema = await owner.query(api.mcp_tool_schemas.effectiveInputSchema, target);
    expect(JSON.parse(schema!.schemaJson)).toEqual(produce.inputSchema);
    expect(schema!.fingerprint).toBe(await fingerprintOf(produce));
    expect(await t.withIdentity({ subject: "stranger" }).query(api.mcp_tool_schemas.effectiveInputSchema, target)).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
