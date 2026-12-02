import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import { buildRecipeSnapshot } from "../mission_recipe";
import { insertInstance } from "./instance_fixture";
import { fixtureTemplate, installTemplateRegistry } from "./helpers/template_registry.helpers";
import { FAKE_MCP_URL, stubProductionMcp, type CatalogueEntry } from "./helpers/fake_production_mcp.helpers";

// Provided Recipes (ADR-093, #254): an action reads the catalogue of the Template's production MCP and validates each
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
const rows = (t: T) => t.run((ctx) => ctx.db.query("productionRecipes").collect());
const versions = (t: T) => t.run((ctx) => ctx.db.query("productionRecipeVersions").collect());
const records = (t: T) => t.run((ctx) => ctx.db.query("recipeVersionValidations").collect());
const snapshot = async (t: T) => JSON.stringify([await rows(t), await versions(t), await records(t)]);

describe("provisioning Provided Recipes", () => {
  it("creates a recipe with Version 1 and an accepted record per catalogue entry, storing the resolved recipe", async () => {
    const t = await setup();
    const fake = stubProductionMcp({ catalogue: [entry("letter"), entry("chat", { instructions: undefined, constraints: undefined })], defaults: { fps: 30 } });
    expect(await sync(t)).toMatchObject({ ok: true, created: 2 });
    const letter = (await rows(t)).find((r) => r.provided?.id === "letter")!;
    expect(letter).toMatchObject({ instanceId: INSTANCE, templateId: TEMPLATE, missionType: TYPE, name: "Recipe letter", description: "About letter", provided: { server: "video-mcp", id: "letter" } });
    expect(letter.bundledId).toBeUndefined();
    const stored = (await versions(t)).filter((v) => v.recipeId === letter._id);
    expect(stored).toEqual([expect.objectContaining({ version: 1, technicalRecipe: { fps: 30, scenes: [{ layout: "letter" }] }, instructions: "Be calm.", constraints: ["No dialogue"] })]);
    const chat = (await rows(t)).find((r) => r.provided?.id === "chat")!;
    expect((await versions(t)).find((v) => v.recipeId === chat._id)).toMatchObject({ instructions: "", constraints: [] });
    expect(await records(t)).toEqual([expect.objectContaining({ status: "accepted" }), expect.objectContaining({ status: "accepted" })]);
    expect(fake.calls.find((c) => c.tool === "list_recipes")).toMatchObject({ authorization: "Bearer project-key" });
  });

  it("serves the description as context in the Recipe Snapshot when the catalogue gives no instructions", async () => {
    const t = await setup();
    stubProductionMcp({ catalogue: [entry("chat", { instructions: undefined }), entry("letter")] });
    await sync(t);
    const snapshotOf = (id: string) =>
      t.run(async (ctx) => {
        const recipe = (await ctx.db.query("productionRecipes").collect()).find((r) => r.provided?.id === id)!;
        return buildRecipeSnapshot(ctx, { instanceId: INSTANCE, templateId: TEMPLATE, type: TYPE, pinnedVersion: undefined, recipe: { recipeId: recipe._id } });
      });
    expect(await snapshotOf("chat")).toMatchObject({ instructions: "About chat" });
    expect(await snapshotOf("letter")).toMatchObject({ instructions: "Be calm." });
  });

  it("is idempotent: a second identical sync writes nothing", async () => {
    const t = await setup();
    stubProductionMcp({ catalogue: [entry("letter")] });
    await sync(t);
    const before = await snapshot(t);
    expect(await sync(t)).toMatchObject({ ok: true, created: 0, versionsAdded: 0 });
    expect(await snapshot(t)).toBe(before);
  });

  it("a changed Technical Recipe writes exactly one new Version and leaves the earlier one intact", async () => {
    const t = await setup();
    const fake = stubProductionMcp({ catalogue: [entry("letter")] });
    await sync(t);
    fake.options.catalogue = [entry("letter", { technicalRecipe: { scenes: [{ layout: "other" }] } })];
    expect(await sync(t)).toMatchObject({ ok: true, created: 0, versionsAdded: 1 });
    const stored = (await versions(t)).sort((a, b) => a.version - b.version);
    expect(stored.map((v) => [v.version, v.technicalRecipe])).toEqual([[1, { scenes: [{ layout: "letter" }] }], [2, { scenes: [{ layout: "other" }] }]]);
    expect(await sync(t)).toMatchObject({ versionsAdded: 0 });
    expect(await versions(t)).toHaveLength(2);
  });

  it.each(["invalid", "transient", "unreadable"] as const)("a %s catalogue leaves every recipe as it was", async (catalogueError) => {
    const t = await setup();
    const fake = stubProductionMcp({ catalogue: [entry("letter")] });
    await sync(t);
    const before = await snapshot(t);
    fake.options.catalogue = [entry("letter", { technicalRecipe: { scenes: [{ layout: "changed" }] } }), entry("new")];
    fake.options.catalogueError = catalogueError;
    expect(await sync(t)).toMatchObject({ ok: false });
    expect(await snapshot(t)).toBe(before);
  });

  it("a catalogue entry holding a key Convex cannot store is refused like an invalid entry: nothing of the catalogue is applied (MVP limitation)", async () => {
    const t = await setup();
    const fake = stubProductionMcp({ catalogue: [entry("letter")] });
    await sync(t);
    const before = await snapshot(t);
    fake.options.catalogue = [entry("letter", { technicalRecipe: { scenes: [{ layout: "changed" }] } }), entry("odd", { technicalRecipe: { scenes: [{ meta: { _x: 1 } }] } })];
    const outcome = await sync(t);
    expect(outcome).toMatchObject({ ok: false, errorClass: "unreadable" });
    expect(outcome.ok === false && outcome.message).toContain('"odd"');
    expect(outcome.ok === false && outcome.message).toContain('technicalRecipe /scenes/0/meta/_x: key "_x" cannot be stored by Convex');
    expect(await snapshot(t)).toBe(before);
  });

  it("an unreachable server, or a validation that cannot be answered, changes nothing", async () => {
    const t = await setup();
    const fake = stubProductionMcp({ catalogue: [entry("letter")] });
    fake.options.unreachable = true;
    expect(await sync(t)).toMatchObject({ ok: false });
    fake.options.unreachable = false;
    fake.options.versionMismatch = true;
    expect(await sync(t)).toMatchObject({ ok: false });
    expect(await rows(t)).toEqual([]);
  });

  it("an empty catalogue is valid and creates nothing", async () => {
    const t = await setup();
    stubProductionMcp({ catalogue: [] });
    expect(await sync(t)).toMatchObject({ ok: true, created: 0 });
    expect(await rows(t)).toEqual([]);
  });

  it("a recipe of a type the Project does not allow is available but incompatible, with the MCP's issue", async () => {
    const t = await setup();
    stubProductionMcp({ catalogue: [entry("letter", { technicalRecipe: { type: "letter", scenes: [] } }), entry("chat")], disallowedTypes: ["letter"] });
    expect(await sync(t)).toMatchObject({ ok: true, created: 2 });
    const letter = (await rows(t)).find((r) => r.provided?.id === "letter")!;
    expect(letter.withdrawnAt).toBeUndefined();
    const record = (await records(t)).find((r) => r.recipeId === letter._id)!;
    expect(record).toMatchObject({ status: "rejected", version: 1 });
    expect(JSON.stringify(record.issues)).toContain("not configured");
    const list = await t.withIdentity(OWNER).query(api.production_recipes.listVersions, { instanceId: INSTANCE, recipeId: letter._id });
    expect(list[0]).toMatchObject({ usable: false });
    // Syncing again writes nothing, the incompatibility included.
    const before = await snapshot(t);
    await sync(t);
    expect(await snapshot(t)).toBe(before);
  });

  it("a Provided Recipe cannot be edited in place and is shown as provided", async () => {
    const t = await setup();
    stubProductionMcp({ catalogue: [entry("letter")] });
    await sync(t);
    const owner = t.withIdentity(OWNER);
    const [recipe] = await owner.query(api.production_recipes.list, { instanceId: INSTANCE });
    expect(recipe).toMatchObject({ origin: "provided" });
    await expect(owner.mutation(api.production_recipes.saveVersion, { instanceId: INSTANCE, recipeId: recipe!._id, instructions: "x", constraints: [] })).rejects.toThrow(/cannot be/);
  });
});

describe("triggers", () => {
  it("provisioning the current Template of a Recipe Provider schedules a sync", async () => {
    vi.useFakeTimers();
    const t = await setup();
    stubProductionMcp({ catalogue: [entry("letter")] });
    await t.run(async (ctx) => {
      const { provisionBundledRecipes } = await import("../bundled_recipes");
      await provisionBundledRecipes(ctx, { projectId: INSTANCE, templateId: TEMPLATE, template: template() });
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await rows(t)).map((r) => r.provided?.id)).toEqual(["letter"]);
  });
});
