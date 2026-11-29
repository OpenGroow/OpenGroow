import { describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import { internal } from "../_generated/api";
import schema from "../schema";
import type { Id } from "../_generated/dataModel";
import { insertInstance } from "./instance_fixture";

// Migration to the Generic Video Agent (ADR-093): the Freeform Bundled Recipes of the former video Templates are
// deleted, their Agents deactivated and their Schedules paused with a reason. Custom recipes and history stay.
const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../video_migration.ts": () => import("../video_migration.js"),
};

const PROJECT = "openclaw-video-migration";
const FORMER = "@example/former-video";
const OTHER = "@example/other-video";
const GENERIC = "@example/generic-video";
const FORMER_IDS = [FORMER, OTHER];
type T = ReturnType<typeof convexTest>;

async function seed() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const now = Date.now();
    await insertInstance(ctx, { jobId: "job-vm", status: "running", createdAt: new Date().toISOString(), openclawId: PROJECT, updatedAt: new Date().toISOString(), userId: "owner-vm" });
    const recipe = (templateId: string, name: string, extra: Record<string, unknown> = {}) =>
      ctx.db.insert("productionRecipes", { instanceId: PROJECT, templateId, missionType: "create_video", name, description: "", ...extra });
    const version = (recipeId: Id<"productionRecipes">) =>
      ctx.db.insert("productionRecipeVersions", { instanceId: PROJECT, recipeId, version: 1, instructions: "i", constraints: [], createdAt: now });
    const freeform = await recipe(FORMER, "Name does not matter", { bundledId: "freeform" });
    const freeformOther = await recipe(OTHER, "Freeform", { bundledId: "freeform" });
    const bundled = await recipe(FORMER, "Freeform", { bundledId: "punchy" });
    const custom = await recipe(FORMER, "Freeform", {});
    const genericFreeform = await recipe(GENERIC, "Freeform", { bundledId: "freeform" });
    const provided = await recipe(FORMER, "P", { provided: { server: "video", id: "freeform" } });
    for (const id of [freeform, freeformOther, bundled, custom, genericFreeform, provided]) await version(id);
    await ctx.db.insert("recipeVersionValidations", { instanceId: PROJECT, recipeId: freeform, version: 1, status: "accepted", schemaVersion: "1", validatedAt: now, issues: [] });

    const agent = (templateId: string) =>
      ctx.db.insert("projectAgents", { instanceId: PROJECT, templateId, status: "active", mcpServerKeys: [], createdAt: now, updatedAt: now });
    const agents = { former: await agent(FORMER), other: await agent(OTHER), generic: await agent(GENERIC) };

    const mission = await ctx.db.insert("missions", {
      ownerId: "owner-vm", instanceId: PROJECT, templateId: FORMER, type: "create_video", payload: {}, status: "done", createdAt: now, updatedAt: now,
      recipeSnapshot: { recipeId: freeform, recipeName: "Freeform", version: 1, instructions: "i", constraints: [] },
    });
    const schedule = (templateId: string, extra: Record<string, unknown> = {}) =>
      ctx.db.insert("schedules", {
        ownerId: "owner-vm", instanceId: PROJECT, templateId, type: "create_video", payload: {}, unit: "daily", hour: 9, minute: 0, timezone: "UTC",
        status: "active", nextRunAt: now + 1000, createdAt: now, updatedAt: now, ...extra,
      });
    const schedules = {
      onFreeform: await schedule(FORMER, { recipeId: freeform }),
      onCustom: await schedule(FORMER, { recipeId: custom }),
      generic: await schedule(GENERIC, { recipeId: genericFreeform }),
      ownerPaused: await schedule(OTHER, { recipeId: bundled, status: "paused" }),
    };
    return { freeform, freeformOther, bundled, custom, genericFreeform, provided, mission, agents, schedules };
  });
  return { t, ids };
}

const run = (t: T, dryRun: boolean) => t.action(internal.video_migration.run, { formerTemplateIds: FORMER_IDS, dryRun });
const exists = (t: T, id: Id<"productionRecipes">) => t.run(async (ctx) => (await ctx.db.get(id)) !== null);
const snapshot = (t: T) =>
  t.run(async (ctx) => ({
    recipes: await ctx.db.query("productionRecipes").collect(),
    versions: await ctx.db.query("productionRecipeVersions").collect(),
    agents: await ctx.db.query("projectAgents").collect(),
    schedules: await ctx.db.query("schedules").collect(),
    missions: await ctx.db.query("missions").collect(),
  }));

describe("video migration", () => {
  it("dry run lists what it would do and changes nothing", async () => {
    const { t, ids } = await seed();
    const before = await snapshot(t);
    const report = await run(t, true);
    expect(await snapshot(t)).toEqual(before);
    expect(report.dryRun).toBe(true);
    expect(report.recipesDeleted.map((r) => r.recipeId).sort()).toEqual([ids.freeform, ids.freeformOther].sort());
    expect(report.agentsDeactivated.map((a) => a.templateId).sort()).toEqual([FORMER, OTHER].sort());
    expect(report.schedulesPaused.map((s) => s.scheduleId).sort()).toEqual(
      [ids.schedules.onFreeform, ids.schedules.onCustom, ids.schedules.ownerPaused].sort(),
    );
  });

  it("deletes only the Freeform Bundled Recipes of the former Templates, with their versions", async () => {
    const { t, ids } = await seed();
    await run(t, false);
    expect(await exists(t, ids.freeform)).toBe(false);
    expect(await exists(t, ids.freeformOther)).toBe(false);
    for (const kept of [ids.bundled, ids.custom, ids.genericFreeform, ids.provided]) expect(await exists(t, kept)).toBe(true);
    const versions = await t.run((ctx) => ctx.db.query("productionRecipeVersions").collect());
    expect(versions).toHaveLength(4);
    expect(versions.some((v) => v.recipeId === ids.freeform)).toBe(false);
  });

  it("keeps the Mission and its Recipe Snapshot", async () => {
    const { t, ids } = await seed();
    await run(t, false);
    const mission = await t.run((ctx) => ctx.db.get(ids.mission));
    expect(mission?.recipeSnapshot).toEqual({ recipeId: ids.freeform, recipeName: "Freeform", version: 1, instructions: "i", constraints: [] });
  });

  it("deactivates the former Agents and leaves the Generic Video Agent", async () => {
    const { t, ids } = await seed();
    await run(t, false);
    const status = (id: Id<"projectAgents">) => t.run(async (ctx) => (await ctx.db.get(id))?.status);
    expect(await status(ids.agents.former)).toBe("inactive");
    expect(await status(ids.agents.other)).toBe("inactive");
    expect(await status(ids.agents.generic)).toBe("active");
  });

  it("pauses the Schedules of the former Templates with a reason, dropping a deleted recipe and never switching", async () => {
    const { t, ids } = await seed();
    await run(t, false);
    const get = (id: Id<"schedules">) => t.run((ctx) => ctx.db.get(id));
    const onFreeform = await get(ids.schedules.onFreeform);
    expect(onFreeform).toMatchObject({ status: "paused", pausedReason: "migrated to the Generic Video Agent" });
    expect(onFreeform?.recipeId).toBeUndefined();
    const onCustom = await get(ids.schedules.onCustom);
    expect(onCustom).toMatchObject({ status: "paused", pausedReason: "migrated to the Generic Video Agent", recipeId: ids.custom });
    expect(await get(ids.schedules.ownerPaused)).toMatchObject({ pausedReason: "migrated to the Generic Video Agent", recipeId: ids.bundled });
    expect(await get(ids.schedules.generic)).toMatchObject({ status: "active", recipeId: ids.genericFreeform });
  });

  it("finishes a recipe with more rows than one transaction handles, reporting it once", async () => {
    const { t, ids } = await seed();
    await t.run(async (ctx) => {
      for (let n = 2; n <= 250; n++) {
        await ctx.db.insert("productionRecipeVersions", { instanceId: PROJECT, recipeId: ids.freeform, version: n, instructions: "i", constraints: [], createdAt: 1 });
        await ctx.db.insert("recipeVersionValidations", { instanceId: PROJECT, recipeId: ids.freeform, version: n, status: "accepted", schemaVersion: "1", validatedAt: 1 });
      }
    });
    const report = await run(t, false);
    expect(report.recipesDeleted.filter((r) => r.recipeId === ids.freeform)).toHaveLength(1);
    expect(await exists(t, ids.freeform)).toBe(false);
    const left = await t.run(async (ctx) => ({
      versions: (await ctx.db.query("productionRecipeVersions").collect()).filter((v) => v.recipeId === ids.freeform).length,
      validations: (await ctx.db.query("recipeVersionValidations").collect()).filter((v) => v.recipeId === ids.freeform).length,
    }));
    expect(left).toEqual({ versions: 0, validations: 0 });
  });

  it("changes nothing the second time", async () => {
    const { t } = await seed();
    await run(t, false);
    const after = await snapshot(t);
    const second = await run(t, false);
    expect(await snapshot(t)).toEqual(after);
    expect(second.recipesDeleted).toEqual([]);
    expect(second.agentsDeactivated).toEqual([]);
    expect(second.schedulesPaused).toEqual([]);
  });

  it("covers more rows than one page", async () => {
    const { t } = await seed();
    await t.run(async (ctx) => {
      for (let i = 0; i < 120; i++) {
        await ctx.db.insert("productionRecipes", { instanceId: PROJECT, templateId: FORMER, missionType: `type_${i}`, name: "x", description: "", bundledId: "freeform" });
      }
    });
    const report = await run(t, false);
    expect(report.recipesDeleted).toHaveLength(122);
    expect((await run(t, false)).recipesDeleted).toEqual([]);
  });

  it("does nothing without former Template ids", async () => {
    const { t } = await seed();
    const before = await snapshot(t);
    await t.action(internal.video_migration.run, { formerTemplateIds: [], dryRun: false });
    expect(await snapshot(t)).toEqual(before);
  });
});
