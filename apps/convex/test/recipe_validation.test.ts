import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import type { Id } from "../_generated/dataModel";
import { insertInstance } from "./instance_fixture";
import { fixtureTemplate, installTemplateRegistry } from "./helpers/template_registry.helpers";
import { FAKE_MCP_URL, stubProductionMcp } from "./helpers/fake_production_mcp.helpers";
import { serializeTechnicalRecipe } from "../technical_recipe";

// The Recipe Editor's save and the validation record (ADR-092, #238): the MCP validates, the Version and its accepted
// record are inserted together, a validation is append-only and separate, and a version without an accepted record is
// unusable.

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../production_recipes.ts": () => import("../production_recipes.js"),
  "../recipe_validation.ts": () => import("../recipe_validation.js"),
  "../recipe_validation_node.ts": () => import("../recipe_validation_node.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../schedules.ts": () => import("../schedules.js"),
  "../bundled_recipes.ts": () => import("../bundled_recipes.js"),
};

const INSTANCE = "instance-validation";
const OTHER = "instance-validation-other";
const TEMPLATE = "@example/video";
const TYPE = "create_letter_video";
const OWNER = { name: "Owner", email: "o@example.com", tokenIdentifier: "test|owner-rv", subject: "owner-rv" };
const STRANGER = { name: "S", email: "s@example.com", tokenIdentifier: "test|stranger-rv", subject: "stranger-rv" };
const DAILY = { unit: "daily" as const, hour: 9, minute: 0 };
const GOOD = { scenes: [{ layout: "full" }] };

const videoTemplate = () =>
  fixtureTemplate(TEMPLATE, {
    mcpServers: [{ name: "video-mcp", transport: "streamable-http", url: FAKE_MCP_URL }],
    missionTypes: [
      { type: TYPE, label: "Video", kind: "creative", fields: [], production: { server: "video-mcp", produceTool: "produce_video" } },
      { type: "plain_post", label: "Post", kind: "creative", fields: [] },
    ],
  } as never);

let restore: () => void;
beforeEach(() => {
  restore = installTemplateRegistry([INSTANCE, OTHER], [videoTemplate()]);
});
afterEach(() => {
  restore();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

type T = ReturnType<typeof convexTest>;

async function setup() {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    const now = new Date().toISOString();
    await insertInstance(ctx, { jobId: "job-a", status: "running", createdAt: now, openclawId: INSTANCE, updatedAt: now, userId: OWNER.subject });
    await insertInstance(ctx, { jobId: "job-b", status: "running", createdAt: now, openclawId: OTHER, updatedAt: now, userId: STRANGER.subject });
    const ms = Date.now();
    await ctx.db.insert("projectAgents", {
      instanceId: INSTANCE, templateId: TEMPLATE, status: "active", workspaceKey: "ws-rv", openclawAgentName: "video",
      mcpServerKeys: [], config: { apiKey: "project-key" }, createdAt: ms, updatedAt: ms,
    });
  });
  const owner = t.withIdentity(OWNER);
  const { recipeId } = await owner.mutation(api.production_recipes.create, {
    instanceId: INSTANCE, templateId: TEMPLATE, missionType: TYPE, name: "Reel", description: "", instructions: "Be calm.", constraints: [],
  });
  return { t, owner, stranger: t.withIdentity(STRANGER), recipeId };
}

const save = (owner: ReturnType<T["withIdentity"]>, recipeId: Id<"productionRecipes">, technicalRecipe: Record<string, unknown> = GOOD, instructions = "Write a calm hook.") =>
  owner.action(api.recipe_validation_node.saveVersion, { instanceId: INSTANCE, recipeId, technicalRecipe: serializeTechnicalRecipe(technicalRecipe), instructions, constraints: [" No dialogue ", ""] });

const versions = (t: T, recipeId: Id<"productionRecipes">) => t.run((ctx) => ctx.db.query("productionRecipeVersions").collect().then((rows) => rows.filter((r) => r.recipeId === recipeId)));
const records = (t: T, recipeId: Id<"productionRecipes">) => t.run((ctx) => ctx.db.query("recipeVersionValidations").collect().then((rows) => rows.filter((r) => r.recipeId === recipeId)));

describe("saving a Technical Recipe", () => {
  it("validates through the MCP with the Project key, then inserts the Version and its accepted record together", async () => {
    const { t, owner, recipeId } = await setup();
    const fake = stubProductionMcp({ schemaVersion: "1" });
    const result = await save(owner, recipeId);
    expect(result).toMatchObject({ ok: true, version: 2, schemaVersion: "1" });
    expect(fake.calls.find((c) => c.tool === "validate_recipe")).toMatchObject({ args: { recipe: GOOD }, authorization: "Bearer project-key" });
    const stored = (await versions(t, recipeId)).find((v) => v.version === 2)!;
    expect(stored).toMatchObject({ technicalRecipe: serializeTechnicalRecipe(GOOD), instructions: "Write a calm hook.", constraints: ["No dialogue"] });
    expect(await records(t, recipeId)).toEqual([expect.objectContaining({ version: 2, status: "accepted", schemaVersion: "1" })]);
  });

  it("keeps the native keys Convex refuses: the production MCP gets the recipe as written, the store holds JSON text", async () => {
    const { t, owner, recipeId } = await setup();
    const fake = stubProductionMcp({ schemaVersion: "1" });
    const written = {
      prompt: { type: "generate", prompt: "Write a hook" },
      options: { _meta: { trace: true }, schema: { $ref: "#/$defs/x", $defs: { x: { type: "string" } } } },
      scenes: [{ layout: "full" }],
    };
    expect(await save(owner, recipeId, written)).toMatchObject({ ok: true, version: 2 });
    expect(fake.calls.find((c) => c.tool === "validate_recipe")?.args).toEqual({ recipe: written });
    const stored = (await versions(t, recipeId)).find((v) => v.version === 2)!;
    expect(typeof stored.technicalRecipe).toBe("string");
    expect(JSON.parse(stored.technicalRecipe!)).toEqual(written);
  });

  it("refuses a Technical Recipe that is not a JSON object, storing nothing", async () => {
    const { t, owner, recipeId } = await setup();
    stubProductionMcp();
    await expect(owner.action(api.recipe_validation_node.saveVersion, { instanceId: INSTANCE, recipeId, technicalRecipe: "[1]", instructions: "i", constraints: [] })).rejects.toThrow(/JSON object/);
    expect(await versions(t, recipeId)).toHaveLength(1);
  });

  it("stores the resolved recipe the MCP returned, defaults applied, not the one the user wrote", async () => {
    const { t, owner, recipeId } = await setup();
    stubProductionMcp({ defaults: { fps: 30, scenes: [] } });
    expect(await save(owner, recipeId)).toMatchObject({ ok: true, version: 2 });
    const stored = (await versions(t, recipeId)).find((v) => v.version === 2)!;
    expect(stored.technicalRecipe).toBe(serializeTechnicalRecipe({ fps: 30, ...GOOD }));
  });

  it("refuses a server that does not return the resolved recipe, and stores nothing", async () => {
    const { t, owner, recipeId } = await setup();
    stubProductionMcp({ v1: true });
    expect(await save(owner, recipeId)).toMatchObject({ ok: false, kind: "error", message: expect.stringContaining("former contract (v1)") });
    expect(await versions(t, recipeId)).toHaveLength(1);
    expect(await records(t, recipeId)).toEqual([]);
  });

  it("a rejection inserts nothing and shows the issues as reported", async () => {
    const { t, owner, recipeId } = await setup();
    stubProductionMcp();
    const result = await save(owner, recipeId, { title: "no scenes" });
    expect(result).toMatchObject({ ok: false, kind: "rejected", issues: [{ path: "recipe.scenes", problem: "is required", expected: "array" }] });
    expect(await versions(t, recipeId)).toHaveLength(1);
    expect(await records(t, recipeId)).toEqual([]);
  });

  it.each(["2.1", "v2", "2025-01", "2"])("stores the Recipe Schema version %s verbatim: it is an opaque string", async (version) => {
    const { t, owner, recipeId } = await setup();
    stubProductionMcp({ schemaVersion: version });
    expect(await save(owner, recipeId)).toMatchObject({ ok: true, version: 2, schemaVersion: version });
    const stored = (await versions(t, recipeId)).find((v) => v.version === 2)!;
    expect(stored.schemaVersion).toBe(version);
    expect(await records(t, recipeId)).toEqual([expect.objectContaining({ version: 2, status: "accepted", schemaVersion: version })]);
  });

  it("refuses to store a Version when the MCP answers its schema version as a number", async () => {
    const { t, owner, recipeId } = await setup();
    stubProductionMcp({ schemaVersion: 2 as never });
    expect(await save(owner, recipeId)).toMatchObject({ ok: false, kind: "error" });
    expect(await versions(t, recipeId)).toHaveLength(1);
    expect(await records(t, recipeId)).toEqual([]);
  });

  it("with the MCP unreachable nothing is saved", async () => {
    const { t, owner, recipeId } = await setup();
    stubProductionMcp({ unreachable: true });
    expect(await save(owner, recipeId)).toMatchObject({ ok: false, kind: "unavailable" });
    expect(await versions(t, recipeId)).toHaveLength(1);
  });

  it("is refused for a stranger and for a Bundled Recipe", async () => {
    const { t, stranger, owner, recipeId } = await setup();
    stubProductionMcp();
    await expect(stranger.action(api.recipe_validation_node.saveVersion, { instanceId: INSTANCE, recipeId, technicalRecipe: serializeTechnicalRecipe(GOOD), instructions: "i", constraints: [] })).rejects.toThrow(/Forbidden|not found/);
    await t.run((ctx) => ctx.db.patch(recipeId, { bundledId: "reel" }));
    await expect(save(owner, recipeId)).rejects.toThrow(/Bundled/);
  });

  it("a Mission type without production takes no Technical Recipe", async () => {
    const { owner } = await setup();
    stubProductionMcp();
    const { recipeId } = await owner.mutation(api.production_recipes.create, {
      instanceId: INSTANCE, templateId: TEMPLATE, missionType: "plain_post", name: "Post", description: "", instructions: "i", constraints: [],
    });
    await expect(save(owner, recipeId)).rejects.toThrow(/production/);
  });
});

describe("revalidation", () => {
  it("appends a record, never a Version", async () => {
    const { t, owner, recipeId } = await setup();
    stubProductionMcp();
    await save(owner, recipeId);
    const again = await owner.action(api.recipe_validation_node.revalidate, { instanceId: INSTANCE, recipeId, version: 2 });
    expect(again).toMatchObject({ ok: true });
    expect(await versions(t, recipeId)).toHaveLength(2);
    expect((await records(t, recipeId)).map((r) => r.status)).toEqual(["accepted", "accepted"]);
  });

  it("a schema version mismatch records the version as stale and pauses its Schedules", async () => {
    const { t, owner, recipeId } = await setup();
    const fake = stubProductionMcp();
    await save(owner, recipeId);
    const { scheduleId } = await owner.mutation(api.schedules.create, {
      instanceId: INSTANCE, templateId: TEMPLATE, type: TYPE, payload: {}, frequency: DAILY, timezone: "UTC", recipeId,
    } as never);
    fake.options.versionMismatch = true;
    expect(await owner.action(api.recipe_validation_node.revalidate, { instanceId: INSTANCE, recipeId, version: 2 })).toMatchObject({ ok: false, kind: "stale" });
    const rows = await records(t, recipeId);
    expect(rows.map((r) => r.status)).toEqual(["accepted", "stale"]);
    expect(await t.run((ctx) => ctx.db.get(scheduleId))).toMatchObject({ status: "paused", pausedReason: "recipe unavailable" });
    const view = await owner.query(api.production_recipes.get, { instanceId: INSTANCE, recipeId });
    expect(view?.latest).toMatchObject({ version: 2, validation: { status: "stale" }, usable: false });
  });

  it("an unreachable MCP appends nothing", async () => {
    const { t, owner, recipeId } = await setup();
    const fake = stubProductionMcp();
    await save(owner, recipeId);
    fake.options.unreachable = true;
    expect(await owner.action(api.recipe_validation_node.revalidate, { instanceId: INSTANCE, recipeId, version: 2 })).toMatchObject({ ok: false, kind: "unavailable" });
    expect(await records(t, recipeId)).toHaveLength(1);
  });
});

describe("a version without an accepted record is unusable", () => {
  it("cannot be selected for a Schedule of a production Mission type; a validated one can", async () => {
    const { owner, recipeId } = await setup();
    stubProductionMcp();
    const schedule = () =>
      owner.mutation(api.schedules.create, { instanceId: INSTANCE, templateId: TEMPLATE, type: TYPE, payload: {}, frequency: DAILY, timezone: "UTC", recipeId } as never);
    // Version 1 holds no Technical Recipe and no record.
    await expect(schedule()).rejects.toThrow(/validated/);
    await save(owner, recipeId);
    await expect(schedule()).resolves.toBeDefined();
  });

  it("a recipe of a Mission type without production needs no record", async () => {
    const { owner } = await setup();
    const { recipeId } = await owner.mutation(api.production_recipes.create, {
      instanceId: INSTANCE, templateId: TEMPLATE, missionType: "plain_post", name: "Post", description: "", instructions: "i", constraints: [],
    });
    await expect(
      owner.mutation(api.schedules.create, { instanceId: INSTANCE, templateId: TEMPLATE, type: "plain_post", payload: {}, frequency: DAILY, timezone: "UTC", recipeId } as never),
    ).resolves.toBeDefined();
  });

  it("the public Version mutation refuses a production Mission type: saving goes through the validation", async () => {
    const { owner, recipeId } = await setup();
    await expect(owner.mutation(api.production_recipes.saveVersion, { instanceId: INSTANCE, recipeId, instructions: "i", constraints: [] })).rejects.toThrow(/validat/);
  });
});

describe("Bundled Recipes", () => {
  it("a scheduled action validates the version and appends the record; until then its Schedule is unusable", async () => {
    const { t, recipeId } = await setup();
    const fake = stubProductionMcp();
    await t.run(async (ctx) => {
      await ctx.db.patch(recipeId, { bundledId: "reel" });
      const v = (await ctx.db.query("productionRecipeVersions").collect()).find((x) => x.recipeId === recipeId)!;
      await ctx.db.delete(v._id);
      await ctx.db.insert("productionRecipeVersions", { instanceId: INSTANCE, recipeId, version: 1, technicalRecipe: serializeTechnicalRecipe(GOOD), schemaVersion: "1", instructions: "i", constraints: [], createdAt: Date.now() });
    });
    expect(await records(t, recipeId)).toEqual([]);
    await t.action(internal.recipe_validation_node.validateVersion, { recipeId, version: 1 });
    expect(await records(t, recipeId)).toEqual([expect.objectContaining({ version: 1, status: "accepted" })]);
    expect(fake.calls.map((c) => c.tool)).toContain("validate_recipe");
    expect(await versions(t, recipeId)).toHaveLength(1);
  });

  it("a rejected bundled version pauses the Schedules that use it", async () => {
    const { t, owner, recipeId } = await setup();
    stubProductionMcp();
    await save(owner, recipeId);
    const { scheduleId } = await owner.mutation(api.schedules.create, {
      instanceId: INSTANCE, templateId: TEMPLATE, type: TYPE, payload: {}, frequency: DAILY, timezone: "UTC", recipeId,
    } as never);
    await t.run(async (ctx) => {
      await ctx.db.insert("productionRecipeVersions", {
        instanceId: INSTANCE, recipeId, version: 3, technicalRecipe: serializeTechnicalRecipe({ title: "x" }), schemaVersion: "1", instructions: "i", constraints: [], createdAt: Date.now(),
      });
    });
    await t.action(internal.recipe_validation_node.validateVersion, { recipeId, version: 3 });
    expect((await records(t, recipeId)).map((r) => r.status)).toEqual(["accepted", "rejected"]);
    expect(await t.run((ctx) => ctx.db.get(scheduleId))).toMatchObject({ status: "paused", pausedReason: "recipe unavailable" });
  });
});

describe("provisioning a Bundled Recipe of a production Mission type", () => {
  const bundledTemplate = {
    ...videoTemplate(),
    recipes: [
      { missionType: TYPE, id: "reel", name: "Reel", description: "d", technicalRecipe: GOOD, schemaVersion: "1", instructions: "Be calm.", constraints: [] },
    ],
  } as never;
  const scheduled = (t: T) => t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());

  it("inserts the Version with no record, schedules the validation and pauses a Schedule using it", async () => {
    vi.useFakeTimers();
    const { t } = await setup();
    // The scheduled validation finds no answer: no record, the version stays unusable.
    stubProductionMcp({ unreachable: true });
    const { provisionBundledRecipes } = await import("../bundled_recipes");
    await t.run((ctx) => provisionBundledRecipes(ctx, { projectId: INSTANCE, templateId: TEMPLATE, template: bundledTemplate }));
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const recipe = (await t.run((ctx) => ctx.db.query("productionRecipes").collect())).find((r) => r.bundledId === "reel")!;
    expect(await records(t, recipe._id)).toEqual([]);
    expect(await scheduled(t)).toEqual([expect.objectContaining({ name: "recipe_validation_node:validateVersion", args: [{ recipeId: recipe._id, version: 1 }] })]);
    // A Schedule that already uses it is paused until the version is validated.
    const scheduleId = await t.run((ctx) =>
      ctx.db.insert("schedules", {
        ownerId: OWNER.subject, instanceId: INSTANCE, templateId: TEMPLATE, type: TYPE, payload: {}, unit: "daily", hour: 9, minute: 0, timezone: "UTC",
        status: "active", recipeId: recipe._id, nextRunAt: Date.now() + 1000, createdAt: Date.now(), updatedAt: Date.now(),
      }),
    );
    await t.run((ctx) => provisionBundledRecipes(ctx, { projectId: INSTANCE, templateId: TEMPLATE, template: bundledTemplate }));
    expect(await t.run((ctx) => ctx.db.get(scheduleId))).toMatchObject({ status: "paused", pausedReason: "recipe unavailable" });
    // Provisioning again with the same content adds no Version and no second validation.
    expect(await scheduled(t)).toHaveLength(1);
  });

  it("keeps the recipe of a paused Schedule while its version is unvalidated, and resumes it once accepted", async () => {
    vi.useFakeTimers();
    const { t } = await setup();
    stubProductionMcp({ unreachable: true });
    const { provisionBundledRecipes } = await import("../bundled_recipes");
    await t.run((ctx) => provisionBundledRecipes(ctx, { projectId: INSTANCE, templateId: TEMPLATE, template: bundledTemplate }));
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const recipe = (await t.run((ctx) => ctx.db.query("productionRecipes").collect())).find((r) => r.bundledId === "reel")!;
    const scheduleId = await t.run((ctx) =>
      ctx.db.insert("schedules", {
        ownerId: OWNER.subject, instanceId: INSTANCE, templateId: TEMPLATE, type: TYPE, payload: {}, unit: "daily", hour: 9, minute: 0, timezone: "UTC",
        status: "active", recipeId: recipe._id, nextRunAt: Date.now() + 1000, createdAt: Date.now(), updatedAt: Date.now(),
      }),
    );
    await t.run((ctx) => provisionBundledRecipes(ctx, { projectId: INSTANCE, templateId: TEMPLATE, template: bundledTemplate }));
    expect(await t.run((ctx) => ctx.db.get(scheduleId))).toMatchObject({ status: "paused", pausedReason: "recipe unavailable", recipeId: recipe._id });

    stubProductionMcp();
    await t.action(internal.recipe_validation_node.validateVersion, { recipeId: recipe._id, version: 1 });
    const resumed = await t.run((ctx) => ctx.db.get(scheduleId));
    expect(resumed).toMatchObject({ status: "active", recipeId: recipe._id });
    expect(resumed!.pausedReason).toBeUndefined();
    expect(resumed!.nextRunAt).toBeGreaterThan(Date.now());
  });

  it("keeps the recipe when a version turns stale, and does not resume a Schedule its owner paused", async () => {
    const { t, owner, recipeId } = await setup();
    const fake = stubProductionMcp();
    await save(owner, recipeId);
    const make = () => owner.mutation(api.schedules.create, {
      instanceId: INSTANCE, templateId: TEMPLATE, type: TYPE, payload: {}, frequency: DAILY, timezone: "UTC", recipeId,
    } as never);
    const { scheduleId } = await make();
    const { scheduleId: byOwner } = await make();
    await owner.mutation(api.schedules.pause, { scheduleId: byOwner });
    fake.options.versionMismatch = true;
    await owner.action(api.recipe_validation_node.revalidate, { instanceId: INSTANCE, recipeId, version: 2 });
    expect(await t.run((ctx) => ctx.db.get(scheduleId))).toMatchObject({ status: "paused", pausedReason: "recipe unavailable", recipeId });
    await expect(owner.mutation(api.schedules.resume, { scheduleId })).rejects.toThrow(/not validated/);
    fake.options.versionMismatch = false;
    await owner.action(api.recipe_validation_node.revalidate, { instanceId: INSTANCE, recipeId, version: 2 });
    expect(await t.run((ctx) => ctx.db.get(scheduleId))).toMatchObject({ status: "active", recipeId });
    expect(await t.run((ctx) => ctx.db.get(byOwner))).toMatchObject({ status: "paused" });
  });

  it("a duplicate carries the Technical Recipe but not the validation: its own is scheduled", async () => {
    vi.useFakeTimers();
    const { t, owner, recipeId } = await setup();
    stubProductionMcp();
    await save(owner, recipeId);
    const { recipeId: copy } = await owner.mutation(api.production_recipes.duplicate, { instanceId: INSTANCE, recipeId });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await owner.query(api.production_recipes.get, { instanceId: INSTANCE, recipeId: copy }))?.latest).toMatchObject({ technicalRecipe: serializeTechnicalRecipe(GOOD), usable: true });
    expect(await records(t, copy)).toEqual([expect.objectContaining({ version: 1, status: "accepted" })]);
    expect(await records(t, recipeId)).toHaveLength(1);
  });
});

describe("completing the technical part of a legacy recipe (#245)", () => {
  const bundledTemplate = {
    ...videoTemplate(),
    recipes: [{ missionType: TYPE, id: "reel", name: "Bundled reel", description: "d", technicalRecipe: GOOD, schemaVersion: "1", instructions: "Be calm.", constraints: [] }],
  } as never;

  it("offers the Technical Recipe of the Bundled Recipes of the same type, and saves the edited copy as the next Version", async () => {
    vi.useFakeTimers();
    const { t, owner, stranger, recipeId } = await setup();
    stubProductionMcp({ unreachable: true });
    const { provisionBundledRecipes } = await import("../bundled_recipes");
    await t.run((ctx) => provisionBundledRecipes(ctx, { projectId: INSTANCE, templateId: TEMPLATE, template: bundledTemplate }));
    const bundled = (await t.run((ctx) => ctx.db.query("productionRecipes").collect())).find((r) => r.bundledId === "reel")!;
    await owner.mutation(api.production_recipes.create, { instanceId: INSTANCE, templateId: TEMPLATE, missionType: "plain_post", name: "Other", description: "", instructions: "i", constraints: [] });

    const sources = await owner.query(api.production_recipes.listBundledTechnicalRecipes, { instanceId: INSTANCE, recipeId });
    expect(sources).toEqual([{ recipeId: bundled._id, name: "Bundled reel", version: 1, technicalRecipe: serializeTechnicalRecipe(GOOD) }]);
    expect(await stranger.query(api.production_recipes.listBundledTechnicalRecipes, { instanceId: INSTANCE, recipeId })).toEqual([]);

    // The copy, edited, is validated and saved as version 2; version 1 is untouched and the recipe stays unusable until then.
    const before = (await versions(t, recipeId))[0]!;
    expect((await owner.query(api.production_recipes.get, { instanceId: INSTANCE, recipeId }))?.latest).toMatchObject({ usable: false });
    stubProductionMcp();
    expect(await save(owner, recipeId, { ...GOOD, title: "edited" })).toMatchObject({ ok: true, version: 2 });
    expect(await versions(t, recipeId)).toHaveLength(2);
    expect((await versions(t, recipeId)).find((v) => v.version === 1)).toEqual(before);
    expect((await owner.query(api.production_recipes.get, { instanceId: INSTANCE, recipeId }))?.latest).toMatchObject({ version: 2, usable: true });
  });
});

describe("the Recipe Schema cache", () => {
  it("is refreshed from the MCP and read back, versioned", async () => {
    const { owner } = await setup();
    stubProductionMcp({ schemaVersion: "3" });
    const fresh = await owner.action(api.recipe_validation_node.refreshSchema, { instanceId: INSTANCE, templateId: TEMPLATE, missionType: TYPE });
    expect(fresh).toMatchObject({ ok: true, schemaVersion: "3", schema: { type: "object" } });
    const cached = await owner.query(api.recipe_validation.cachedSchema, { instanceId: INSTANCE, templateId: TEMPLATE, missionType: TYPE });
    expect(cached).toMatchObject({ schemaVersion: "3", schema: { required: ["scenes"] } });
  });

  it("keeps the cached schema when the MCP cannot be reached, and decides no validity", async () => {
    const { t, owner, recipeId } = await setup();
    const fake = stubProductionMcp({ schemaVersion: "3" });
    await owner.action(api.recipe_validation_node.refreshSchema, { instanceId: INSTANCE, templateId: TEMPLATE, missionType: TYPE });
    fake.options.unreachable = true;
    expect(await owner.action(api.recipe_validation_node.refreshSchema, { instanceId: INSTANCE, templateId: TEMPLATE, missionType: TYPE })).toMatchObject({ ok: false });
    expect(await owner.query(api.recipe_validation.cachedSchema, { instanceId: INSTANCE, templateId: TEMPLATE, missionType: TYPE })).toMatchObject({ schemaVersion: "3" });
    // A cached schema never makes a version valid: the unreachable MCP leaves no record.
    expect(await save(owner, recipeId)).toMatchObject({ ok: false, kind: "unavailable" });
    expect(await records(t, recipeId)).toEqual([]);
  });

  it("is keyed by the revision of the schema, and a changed revision marks the validated recipes stale", async () => {
    const { t, owner, recipeId } = await setup();
    const fake = stubProductionMcp({ revision: "rev-a" });
    const refresh = () => owner.action(api.recipe_validation_node.refreshSchema, { instanceId: INSTANCE, templateId: TEMPLATE, missionType: TYPE });
    await save(owner, recipeId);
    expect(await owner.query(api.recipe_validation.cachedSchema, { instanceId: INSTANCE, templateId: TEMPLATE, missionType: TYPE })).toMatchObject({ revision: "rev-a" });

    // Same revision: nothing is invalidated.
    await refresh();
    expect((await records(t, recipeId)).map((r) => r.status)).toEqual(["accepted"]);

    // The schema changed (Project configuration, nested Provider...): the recipe is no longer known to be valid.
    fake.options.revision = "rev-b";
    await refresh();
    expect((await records(t, recipeId)).map((r) => r.status)).toEqual(["accepted", "stale"]);
    expect(await owner.query(api.recipe_validation.cachedSchema, { instanceId: INSTANCE, templateId: TEMPLATE, missionType: TYPE })).toMatchObject({ revision: "rev-b" });
    // Validating it again accepts it against the new revision, without a new invalidation.
    await owner.action(api.recipe_validation_node.revalidate, { instanceId: INSTANCE, recipeId });
    expect((await records(t, recipeId)).map((r) => r.status)).toEqual(["accepted", "stale", "accepted"]);
  });

  it("marks every accepted version stale on a changed revision, not only the latest", async () => {
    const { t, owner, recipeId } = await setup();
    const fake = stubProductionMcp({ revision: "rev-a" });
    await save(owner, recipeId);
    await save(owner, recipeId, { scenes: [{ layout: "split" }] });
    fake.options.revision = "rev-b";
    await owner.action(api.recipe_validation_node.refreshSchema, { instanceId: INSTANCE, templateId: TEMPLATE, missionType: TYPE });
    const latest = new Map<number, string>();
    for (const r of await records(t, recipeId)) latest.set(r.version, r.status);
    expect([...latest.entries()].sort()).toEqual([[2, "stale"], [3, "stale"]]);
  });

  it("invalidates every recipe of the Project on a changed revision, across continuation pages", async () => {
    const { t, owner, recipeId } = await setup();
    const fake = stubProductionMcp({ revision: "rev-a" });
    await save(owner, recipeId);
    const original = await t.run(async (ctx) => (await ctx.db.get(recipeId))!);
    const extra = await t.run(async (ctx) => {
      const ids = [];
      for (let i = 0; i < 45; i++) {
        const { _id, _creationTime, ...row } = original;
        const id = await ctx.db.insert("productionRecipes", { ...row, name: `Extra ${i}` });
        await ctx.db.insert("productionRecipeVersions", { instanceId: INSTANCE, recipeId: id, version: 1, instructions: "i", constraints: [], createdAt: 1 });
        await ctx.db.insert("recipeVersionValidations", { instanceId: INSTANCE, recipeId: id, version: 1, status: "accepted", schemaVersion: "1", validatedAt: 1 });
        ids.push(id);
      }
      return ids;
    });
    vi.useFakeTimers();
    fake.options.revision = "rev-b";
    await owner.action(api.recipe_validation_node.refreshSchema, { instanceId: INSTANCE, templateId: TEMPLATE, missionType: TYPE });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    for (const id of [recipeId, ...extra]) expect((await records(t, id)).at(-1)?.status).toBe("stale");
    expect((await records(t, extra[0]!)).map((r) => r.status)).toEqual(["accepted", "stale"]);
  });

  it("refuses a server whose Recipe Schema has no revision: it speaks the former contract", async () => {
    const { owner } = await setup();
    stubProductionMcp({ v1: true });
    const result = await owner.action(api.recipe_validation_node.refreshSchema, { instanceId: INSTANCE, templateId: TEMPLATE, missionType: TYPE });
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("former contract (v1)") });
    expect(await owner.query(api.recipe_validation.cachedSchema, { instanceId: INSTANCE, templateId: TEMPLATE, missionType: TYPE })).toBeNull();
  });

  it("is not readable by a stranger", async () => {
    const { stranger } = await setup();
    expect(await stranger.query(api.recipe_validation.cachedSchema, { instanceId: INSTANCE, templateId: TEMPLATE, missionType: TYPE })).toBeNull();
  });
});
