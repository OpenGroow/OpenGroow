import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { insertInstance } from "./instance_fixture";
import { fixtureTemplate, installTemplateRegistry } from "./helpers/template_registry.helpers";
import { FAKE_MCP_URL, stubProductionMcp, type CatalogueEntry } from "./helpers/fake_production_mcp.helpers";

// Provided Recipe lifecycle (ADR-093, #255): an action reads the catalogue of the Template's production MCP and validates each
// entry, then a mutation applies the result. A failed answer changes nothing; an identical second sync writes nothing.

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../production_recipes.ts": () => import("../production_recipes.js"),
  "../recipe_validation.ts": () => import("../recipe_validation.js"),
  "../recipe_validation_node.ts": () => import("../recipe_validation_node.js"),
  "../provided_recipes.ts": () => import("../provided_recipes.js"),
  "../provided_recipes_node.ts": () => import("../provided_recipes_node.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../schedules.ts": () => import("../schedules.js"),
  "../bundled_recipes.ts": () => import("../bundled_recipes.js"),
  "../internal_mcp/server.ts": () => import("../internal_mcp/server.js"),
  "../internal_mcp/http.ts": () => import("../internal_mcp/http.js"),
  "../http.ts": () => import("../http.js"),
};

const INSTANCE = "instance-provided";
const TEMPLATE = "@example/video";
const TYPE = "produce_video";
const OWNER = { name: "Owner", email: "o@example.com", tokenIdentifier: "test|owner-pr", subject: "owner-pr" };

const entry = (id: string, extra: Partial<CatalogueEntry> = {}): CatalogueEntry => ({
  id,
  name: `Recipe ${id}`,
  description: `About ${id}`,
  technicalRecipe: { scenes: [{ layout: id }] },
  instructions: "Be calm.",
  constraints: ["No dialogue"],
  ...extra,
});

const template = () =>
  fixtureTemplate(TEMPLATE, {
    mcpServers: [{ name: "video-mcp", transport: "streamable-http", url: FAKE_MCP_URL }],
    recipeProvider: true,
    missionTypes: [{ type: TYPE, label: "Create Video", kind: "creative", fields: [], production: { server: "video-mcp", produceTool: "produce_video" } }],
  } as never);

let restore: () => void;
beforeEach(() => {
  restore = installTemplateRegistry([INSTANCE], [template()]);
});
afterEach(() => {
  restore();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function setup() {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    const now = new Date().toISOString();
    await insertInstance(ctx, { jobId: "job-p", status: "running", createdAt: now, openclawId: INSTANCE, updatedAt: now, userId: OWNER.subject });
    const ms = Date.now();
    await ctx.db.insert("projectAgents", {
      instanceId: INSTANCE, templateId: TEMPLATE, status: "active", workspaceKey: "ws-p", openclawAgentName: "video",
      mcpServerKeys: [], config: { apiKey: "project-key" }, createdAt: ms, updatedAt: ms,
    });
  });
  return t;
}

type T = Awaited<ReturnType<typeof setup>>;
const sync = (t: T) => t.action(internal.provided_recipes_node.sync, { projectId: INSTANCE, templateId: TEMPLATE });
const refresh = (t: T) => t.withIdentity(OWNER).action(api.provided_recipes_node.refresh, { instanceId: INSTANCE, templateId: TEMPLATE });
const rows = (t: T) => t.run((ctx) => ctx.db.query("productionRecipes").collect());
const byId = async (t: T, id: string) => (await rows(t)).find((r) => r.provided?.id === id)!;
const schedule = (t: T, recipeId: Id<"productionRecipes">, extra: Record<string, unknown> = {}) =>
  t.run((ctx) =>
    ctx.db.insert("schedules", {
      ownerId: OWNER.subject, instanceId: INSTANCE, templateId: TEMPLATE, type: TYPE, payload: {}, recipeId, unit: "daily", hour: 9, minute: 0,
      timezone: "UTC", status: "active", nextRunAt: Date.now() + 1000, createdAt: Date.now(), updatedAt: Date.now(), ...extra,
    }),
  );
const get = <I extends Id<"schedules">>(t: T, id: I) => t.run((ctx) => ctx.db.get(id));

describe("withdrawal", () => {
  it("an id missing from a complete catalogue is withdrawn, keeps identity, origin and Versions, and is never turned Custom", async () => {
    const t = await setup();
    const fake = stubProductionMcp({ catalogue: [entry("letter"), entry("chat")] });
    await sync(t);
    fake.options.catalogue = [entry("chat")];
    expect(await sync(t)).toMatchObject({ ok: true, withdrawn: 1 });
    const letter = await byId(t, "letter");
    expect(letter.withdrawnAt).toEqual(expect.any(Number));
    expect(letter.provided).toEqual({ server: "video-mcp", id: "letter" });
    expect((await byId(t, "chat")).withdrawnAt).toBeUndefined();
    expect(await t.run((ctx) => ctx.db.query("productionRecipeVersions").collect())).toHaveLength(2);
    const [shown] = (await t.withIdentity(OWNER).query(api.production_recipes.list, { instanceId: INSTANCE })).filter((r) => r.name === "Recipe letter");
    expect(shown).toMatchObject({ origin: "provided", available: false });
  });

  it("an empty valid catalogue withdraws every provided recipe", async () => {
    const t = await setup();
    const fake = stubProductionMcp({ catalogue: [entry("letter"), entry("chat")] });
    await sync(t);
    fake.options.catalogue = [];
    expect(await sync(t)).toMatchObject({ ok: true, withdrawn: 2 });
    expect((await rows(t)).every((r) => r.withdrawnAt !== undefined)).toBe(true);
  });

  it.each(["invalid", "transient", "unreadable"] as const)("a %s catalogue withdraws nothing", async (catalogueError) => {
    const t = await setup();
    const fake = stubProductionMcp({ catalogue: [entry("letter")] });
    await sync(t);
    fake.options.catalogue = [];
    fake.options.catalogueError = catalogueError;
    expect(await sync(t)).toMatchObject({ ok: false });
    expect((await byId(t, "letter")).withdrawnAt).toBeUndefined();
  });

  it("an entry the validation cannot answer makes the catalogue partial: nothing is withdrawn", async () => {
    const t = await setup();
    const fake = stubProductionMcp({ catalogue: [entry("letter"), entry("chat")] });
    await sync(t);
    fake.options.catalogue = [entry("chat")];
    fake.options.versionMismatch = true;
    expect(await sync(t)).toMatchObject({ ok: false });
    expect((await byId(t, "letter")).withdrawnAt).toBeUndefined();
  });

  it("a returning id restores availability and keeps its Versions; syncing again changes nothing", async () => {
    const t = await setup();
    const fake = stubProductionMcp({ catalogue: [entry("letter")] });
    await sync(t);
    fake.options.catalogue = [];
    await sync(t);
    fake.options.catalogue = [entry("letter")];
    expect(await sync(t)).toMatchObject({ ok: true, restored: 1, created: 0, versionsAdded: 0 });
    expect((await byId(t, "letter")).withdrawnAt).toBeUndefined();
    expect(await t.run((ctx) => ctx.db.query("productionRecipeVersions").collect())).toHaveLength(1);
    expect(await sync(t)).toMatchObject({ restored: 0, withdrawn: 0 });
  });

  it("withdrawing twice keeps the first date", async () => {
    const t = await setup();
    const fake = stubProductionMcp({ catalogue: [entry("letter")] });
    await sync(t);
    fake.options.catalogue = [];
    await sync(t);
    const first = (await byId(t, "letter")).withdrawnAt;
    expect(await sync(t)).toMatchObject({ withdrawn: 0 });
    expect((await byId(t, "letter")).withdrawnAt).toBe(first);
  });
});

describe("selectability", () => {
  it("a withdrawn recipe cannot be selected, a restored one can, and a Custom copy can always be made", async () => {
    const t = await setup();
    const fake = stubProductionMcp({ catalogue: [entry("letter")] });
    await sync(t);
    const owner = t.withIdentity(OWNER);
    const recipe = await byId(t, "letter");
    fake.options.catalogue = [];
    await sync(t);
    const create = () => owner.mutation(api.schedules.create, { instanceId: INSTANCE, templateId: TEMPLATE, type: TYPE, payload: {}, frequency: { unit: "daily", hour: 9, minute: 0 }, timezone: "UTC", recipeId: recipe._id } as never);
    await expect(create()).rejects.toThrow(/withdrawn/);
    const [listed] = await owner.query(api.production_recipes.listForMissionType, { instanceId: INSTANCE, templateId: TEMPLATE, missionType: TYPE });
    expect(listed).toMatchObject({ origin: "provided", available: false, selectable: false });
    const { recipeId: copy } = await owner.mutation(api.production_recipes.duplicate, { instanceId: INSTANCE, recipeId: recipe._id });
    const copied = (await rows(t)).find((r) => r._id === copy)!;
    expect(copied.provided).toBeUndefined();
    expect(copied.withdrawnAt).toBeUndefined();
    fake.options.catalogue = [entry("letter")];
    await sync(t);
    await expect(create()).resolves.toBeDefined();
  });

  it("available but rejected is not selectable either: the two states stay independent", async () => {
    const t = await setup();
    stubProductionMcp({ catalogue: [entry("letter", { technicalRecipe: { type: "letter", scenes: [] } })], disallowedTypes: ["letter"] });
    await sync(t);
    const [listed] = await t.withIdentity(OWNER).query(api.production_recipes.listForMissionType, { instanceId: INSTANCE, templateId: TEMPLATE, missionType: TYPE });
    expect(listed).toMatchObject({ available: true, selectable: false });
  });
});

describe("Schedules of a withdrawn recipe", () => {
  it("are paused with their own reason, keep their recipe, and are not resumed when it returns", async () => {
    const t = await setup();
    const fake = stubProductionMcp({ catalogue: [entry("letter"), entry("chat")] });
    await sync(t);
    const letter = await byId(t, "letter");
    const chat = await byId(t, "chat");
    const mine = await schedule(t, letter._id);
    const ownerPaused = await schedule(t, letter._id, { status: "paused" });
    const other = await schedule(t, chat._id);
    fake.options.catalogue = [entry("chat")];
    await sync(t);
    expect(await get(t, mine)).toMatchObject({ status: "paused", pausedReason: "recipe_withdrawn", recipeId: letter._id });
    expect((await get(t, ownerPaused))!.pausedReason).toBeUndefined();
    expect(await get(t, other)).toMatchObject({ status: "active" });
    fake.options.catalogue = [entry("letter"), entry("chat")];
    await sync(t);
    expect(await get(t, mine)).toMatchObject({ status: "paused", pausedReason: "recipe_withdrawn" });
    // Resumed by hand once the recipe is available again.
    await t.withIdentity(OWNER).mutation(api.schedules.resume, { scheduleId: mine });
    const resumed = await get(t, mine);
    expect(resumed?.status).toBe("active");
    expect(resumed?.pausedReason).toBeUndefined();
  });

  it("cannot be resumed while the recipe stays withdrawn", async () => {
    const t = await setup();
    const fake = stubProductionMcp({ catalogue: [entry("letter")] });
    await sync(t);
    const id = await schedule(t, (await byId(t, "letter"))._id);
    fake.options.catalogue = [];
    await sync(t);
    await expect(t.withIdentity(OWNER).mutation(api.schedules.resume, { scheduleId: id })).rejects.toThrow(/withdrawn/);
  });
});

describe("Refresh", () => {
  it("reports what changed and what did not", async () => {
    const t = await setup();
    const fake = stubProductionMcp({ catalogue: [entry("letter"), entry("chat")] });
    expect(await refresh(t)).toMatchObject({ ok: true, updated: 2, unchanged: 0, created: 2 });
    expect(await refresh(t)).toMatchObject({ ok: true, updated: 0, unchanged: 2 });
    fake.options.catalogue = [entry("chat", { technicalRecipe: { scenes: [{ layout: "x" }] } })];
    expect(await refresh(t)).toMatchObject({ ok: true, updated: 2, unchanged: 0, withdrawn: 1, versionsAdded: 1 });
  });

  it("reports a failure with its reason and MCP error class, changing nothing", async () => {
    const t = await setup();
    const fake = stubProductionMcp({ catalogue: [entry("letter")] });
    await refresh(t);
    fake.options.catalogueError = "transient";
    expect(await refresh(t)).toMatchObject({ ok: false, errorClass: "transient", reason: expect.stringContaining("temporarily") });
    fake.options.catalogueError = "invalid";
    expect(await refresh(t)).toMatchObject({ ok: false, errorClass: "other" });
    fake.options.catalogueError = "unreadable";
    expect(await refresh(t)).toMatchObject({ ok: false, errorClass: "unreadable" });
    expect((await byId(t, "letter")).withdrawnAt).toBeUndefined();
  });

  it("is refused to a stranger and for a Template that is not a Recipe Provider", async () => {
    const t = await setup();
    stubProductionMcp({ catalogue: [] });
    await expect(t.withIdentity({ ...OWNER, subject: "other", tokenIdentifier: "test|other" }).action(api.provided_recipes_node.refresh, { instanceId: INSTANCE, templateId: TEMPLATE })).rejects.toThrow();
    await expect(t.action(api.provided_recipes_node.refresh, { instanceId: INSTANCE, templateId: TEMPLATE })).rejects.toThrow();
    expect(await t.withIdentity(OWNER).action(api.provided_recipes_node.refresh, { instanceId: INSTANCE, templateId: "@example/none" })).toMatchObject({ ok: false, errorClass: "not_provider" });
  });
});
