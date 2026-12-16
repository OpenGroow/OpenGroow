import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { convexTest } from "convex-test";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import type { Id } from "../_generated/dataModel";
import { insertInstance } from "./instance_fixture";
import { fixtureTemplate, installTemplateRegistry } from "./helpers/template_registry.helpers";
import { httpAnswer, stubFakeMcp } from "./helpers/fake_mcp_server.helpers";
import { insertCustomRecipe } from "./helpers/starting_recipe.helpers";

// Saving a Custom Recipe of a native-MCP Mission type (ADR-110): its Technical Recipe is checked against the stored tool
// schema without any MCP call; a refusal is confirmed on a freshly read one. No verdict is stored, and nothing else is
// blocked or paused for a Recipe.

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
/** What the service lists today; `undefined`: it cannot be read. */
let served: Tool[] | undefined;
let mcp: ReturnType<typeof stubFakeMcp>;
const discoveryCalls = () => mcp.methods().filter((method) => method === "tools/list").length;
function register(kind?: string) {
  restore?.();
  restore = installTemplateRegistry([INSTANCE], [template(kind)]);
}
beforeEach(() => {
  served = recorded;
  mcp = stubFakeMcp(() => (served ? { result: { tools: served } } : httpAnswer(503)));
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
const storedInput = (t: T) => t.run(async (ctx) => (await ctx.db.query("mcpToolSchemas").collect()).find((row) => row.tool === "produce_video")!.effectiveInputSchemaJson);

const stricter = (): Tool[] => recorded.map((tool) => (tool.name === "produce_video" ? { ...tool, inputSchema: { ...tool.inputSchema, required: [...(tool.inputSchema.required as string[]), "title"] } } : tool));

describe("saving a Recipe of a version 4 Mission type", () => {
  it("accepts fixed values valid against the stored schema without any MCP call, and stores the Recipe as written", async () => {
    const { t, owner, recipeId } = await setup();
    expect(await save(owner, recipeId)).toEqual({ ok: true, version: 2 });
    expect(discoveryCalls()).toBe(0);
    expect((await versions(t, recipeId)).find((v) => v.version === 2)!.technicalRecipe).toEqual(GOOD);
  });

  it("refuses an invalid Recipe with JSON Pointer paths, confirmed on a fresh schema, and inserts nothing", async () => {
    const { t, owner, recipeId } = await setup();
    const result = await save(owner, recipeId, { canvas: { aspectRatio: "5:1" }, scenes: [{ ...SCENE, layout: { type: "nope" } }] });
    expect(result).toMatchObject({ ok: false, kind: "rejected" });
    const paths = (result as { issues: { path: string }[] }).issues.map((issue) => issue.path);
    expect(paths).toContain("/canvas/aspectRatio");
    expect(paths.some((path) => path.startsWith("/scenes/0/layout"))).toBe(true);
    expect(await versions(t, recipeId)).toHaveLength(1);
    expect(discoveryCalls()).toBe(1);
  });

  it("saves a Recipe the stored copy refused when the fresh schema accepts it, and keeps that schema", async () => {
    const { t, owner, recipeId } = await setup(stricter());
    expect(await save(owner, recipeId)).toEqual({ ok: true, version: 2 });
    expect(discoveryCalls()).toBe(1);
    expect(await storedInput(t)).not.toContain('"title"]');
  });

  it("concludes nothing when the schema cannot be read again: the service is unavailable and the stored schema is kept", async () => {
    const { t, owner, recipeId } = await setup(stricter());
    const before = await storedInput(t);
    served = undefined;
    expect(await save(owner, recipeId)).toMatchObject({ ok: false, kind: "unavailable", message: expect.stringContaining("unavailable") });
    expect(await storedInput(t)).toBe(before);
    expect(await versions(t, recipeId)).toHaveLength(1);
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
    served = [open];
    const { t, owner, recipeId } = await setup([open]);
    const result = await save(owner, recipeId, { prompt: { type: "generate", prompt: "write it" } });
    expect(result).toMatchObject({ ok: false, kind: "rejected", message: expect.stringContaining("ambiguous") });
    expect(await versions(t, recipeId)).toHaveLength(1);
  });

  it.each(["image", "carousel"])("checks a recipe targeting a native %s", async (kind) => {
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
  });

  it("says the schema is not discovered when the cache holds no schema for the produce tool", async () => {
    const { owner, recipeId } = await setup([recorded.find((tool) => tool.name !== "produce_video")!]);
    expect(await save(owner, recipeId)).toMatchObject({ ok: false, kind: "unavailable", message: expect.stringContaining("not been discovered") });
  });
});

describe("a Recipe carries no verdict", () => {
  it("is used by a Schedule and a Mission without any validation step, Bundled or Custom", async () => {
    const { t, owner, recipeId } = await setup();
    const bundled = await t.run(async (ctx) => {
      const id = await ctx.db.insert("productionRecipes", { instanceId: INSTANCE, templateId: TEMPLATE, missionType: TYPE, name: "Bundled", description: "", bundledId: "reel" });
      await ctx.db.insert("productionRecipeVersions", { instanceId: INSTANCE, recipeId: id, version: 1, technicalRecipe: GOOD, instructions: "i", constraints: [], createdAt: Date.now() });
      return id;
    });
    for (const id of [recipeId, bundled]) {
      await expect(owner.mutation(api.schedules.create, { instanceId: INSTANCE, templateId: TEMPLATE, type: TYPE, payload: {}, frequency: DAILY, timezone: "UTC", recipeId: id } as never)).resolves.toBeTruthy();
    }
    expect(discoveryCalls()).toBe(0);
  });

  it("copies the Technical Recipe into the Recipe Snapshot of a Mission, with no schema fingerprint", async () => {
    const { t, owner, recipeId } = await setup();
    await save(owner, recipeId);
    const { missionId } = await owner.mutation(api.missions.create, { instanceId: INSTANCE, templateId: TEMPLATE, type: TYPE, payload: {}, recipe: { recipeId } } as never);
    const snapshot = (await t.run((ctx) => ctx.db.get(missionId)))?.recipeSnapshot;
    expect(snapshot).toMatchObject({ version: 2, technicalRecipe: GOOD });
    expect(snapshot).not.toHaveProperty("fingerprint");
  });

  it("keeps its Schedules active when the schema changes", async () => {
    const { t, owner, recipeId } = await setup();
    const { scheduleId } = await owner.mutation(api.schedules.create, { instanceId: INSTANCE, templateId: TEMPLATE, type: TYPE, payload: {}, frequency: DAILY, timezone: "UTC", recipeId } as never);
    await discover(t, stricter());
    expect(await t.run((ctx) => ctx.db.get(scheduleId))).toMatchObject({ status: "active" });
  });
});

describe("the Recipe Editor input schema", () => {
  it("exposes the native schema only to the project owner and preserves its JSON Schema keywords", async () => {
    const { t, owner } = await setup();
    const target = { instanceId: INSTANCE, templateId: TEMPLATE, missionType: TYPE };
    const schema = await owner.query(api.mcp_tool_schemas.effectiveInputSchema, target);
    expect(JSON.parse(schema!.schemaJson)).toEqual(produce.inputSchema);
    expect(schema!.fingerprint).toEqual(expect.stringContaining("sha256:"));
    expect(await t.withIdentity({ subject: "stranger" }).query(api.mcp_tool_schemas.effectiveInputSchema, target)).toBeNull();
    expect(discoveryCalls()).toBe(0);
  });
});
