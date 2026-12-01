import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import { api } from "../_generated/api";
import schema from "../schema";
import { buildRecipeSnapshot } from "../mission_recipe";
import { sameContent } from "../bundled_recipes";
import { parseTechnicalRecipe, serializeTechnicalRecipe } from "../technical_recipe";
import { insertInstance } from "./instance_fixture";
import { fixtureTemplate, installTemplateRegistry } from "./helpers/template_registry.helpers";

// Rows written before the Technical Recipe became JSON text hold it as an object, and deployments keep them: the
// schema accepts both forms, every read tolerates both, every new write is the canonical text. No bulk migration.

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../production_recipes.ts": () => import("../production_recipes.js"),
};

const INSTANCE = "instance-legacy";
const TEMPLATE = "@example/video";
const TYPE = "produce_video";
const OWNER = { name: "Owner", email: "o@example.com", tokenIdentifier: "test|owner-legacy", subject: "owner-legacy" };

// The shape of a real failing document: canvas, scenes, elements delegated to a provider's recipe.
const LEGACY = {
  canvas: { width: 1080, height: 1920, fps: 30 },
  scenes: [
    { id: "s1", durationSeconds: 4, elements: [{ type: "video", source: { provider: "example", recipe: { id: "article-1", preset: "calm" }, type: "delegated" } }] },
  ],
};

let restore: () => void;
beforeEach(() => {
  restore = installTemplateRegistry(
    [INSTANCE],
    [
      fixtureTemplate(TEMPLATE, {
        mcpServers: [{ name: "video-mcp", transport: "streamable-http", url: "http://video.example.com/mcp" }],
        missionTypes: [{ type: TYPE, label: "Create Video", kind: "creative", fields: [], production: { server: "video-mcp", produceTool: "produce_video" } }],
      } as never),
    ],
  );
});
afterEach(() => restore());

async function setup() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const now = new Date().toISOString();
    await insertInstance(ctx, { jobId: "job-l", status: "running", createdAt: now, openclawId: INSTANCE, updatedAt: now, userId: OWNER.subject });
    const recipeId = await ctx.db.insert("productionRecipes", { instanceId: INSTANCE, templateId: TEMPLATE, missionType: TYPE, name: "Legacy", description: "d" });
    await ctx.db.insert("productionRecipeVersions", {
      instanceId: INSTANCE, recipeId, version: 1, technicalRecipe: LEGACY, schemaVersion: "3", instructions: "Be calm.", constraints: [], createdAt: Date.now(),
    });
    await ctx.db.insert("recipeVersionValidations", { instanceId: INSTANCE, recipeId, version: 1, status: "accepted", schemaVersion: "3", validatedAt: Date.now() });
    const missionId = await ctx.db.insert("missions", {
      ownerId: OWNER.subject, instanceId: INSTANCE, templateId: TEMPLATE, type: TYPE, payload: {}, status: "todo",
      recipeSnapshot: { recipeId, recipeName: "Legacy", version: 1, technicalRecipe: LEGACY, schemaVersion: "3", instructions: "Be calm.", constraints: [] },
      brief: "b", createdAt: Date.now(), updatedAt: Date.now(),
    });
    return { recipeId, missionId };
  });
  return { t, ...ids };
}

describe("legacy object Technical Recipes", () => {
  it("are accepted by the schema in a version and in a Recipe Snapshot, and read back as stored", async () => {
    const { t, recipeId, missionId } = await setup();
    const { version, mission } = await t.run(async (ctx) => ({
      version: (await ctx.db.query("productionRecipeVersions").collect())[0]!,
      mission: (await ctx.db.get(missionId))!,
    }));
    expect(version.recipeId).toBe(recipeId);
    expect(parseTechnicalRecipe(version.technicalRecipe!)).toEqual(LEGACY);
    expect(parseTechnicalRecipe(mission.recipeSnapshot!.technicalRecipe!)).toEqual(LEGACY);
  });

  it("are returned as canonical text by the queries the Dashboard reads", async () => {
    const { t, recipeId } = await setup();
    const owner = t.withIdentity(OWNER);
    const versions = await owner.query(api.production_recipes.listVersions, { instanceId: INSTANCE, recipeId });
    expect(versions[0]!.technicalRecipe).toBe(serializeTechnicalRecipe(LEGACY));
    const recipe = await owner.query(api.production_recipes.get, { instanceId: INSTANCE, recipeId });
    expect(recipe!.latest!.technicalRecipe).toBe(serializeTechnicalRecipe(LEGACY));
  });

  it("are copied into a new Recipe Snapshot as text (a lazy normalisation: the stored row is not rewritten)", async () => {
    const { t, recipeId } = await setup();
    const snapshot = await t.run((ctx) =>
      buildRecipeSnapshot(ctx, { instanceId: INSTANCE, templateId: TEMPLATE, type: TYPE, pinnedVersion: undefined, recipe: { recipeId } }),
    );
    expect(snapshot!.technicalRecipe).toBe(serializeTechnicalRecipe(LEGACY));
    const stored = await t.run(async (ctx) => (await ctx.db.query("productionRecipeVersions").collect())[0]!.technicalRecipe);
    expect(typeof stored).toBe("object");
  });

  it("duplicating one writes the new Version as text", async () => {
    const { t, recipeId } = await setup();
    const { recipeId: copy } = await t.withIdentity(OWNER).mutation(api.production_recipes.duplicate, { instanceId: INSTANCE, recipeId, name: "Copy" });
    const stored = await t.run(async (ctx) => (await ctx.db.query("productionRecipeVersions").collect()).find((v) => v.recipeId === copy)!.technicalRecipe);
    expect(stored).toBe(serializeTechnicalRecipe(LEGACY));
  });

  it("sameContent treats a legacy object as equal to its serialised text, whatever the key order", () => {
    const base = { instructions: "i", constraints: [], schemaVersion: "3" };
    const reordered = { scenes: LEGACY.scenes, canvas: { fps: 30, height: 1920, width: 1080 } };
    expect(sameContent({ ...base, technicalRecipe: LEGACY }, { ...base, technicalRecipe: serializeTechnicalRecipe(LEGACY) })).toBe(true);
    expect(sameContent({ ...base, technicalRecipe: serializeTechnicalRecipe(reordered) }, { ...base, technicalRecipe: LEGACY })).toBe(true);
    expect(sameContent({ ...base, technicalRecipe: LEGACY }, { ...base, technicalRecipe: serializeTechnicalRecipe({ canvas: {} }) })).toBe(false);
  });

  it("parseTechnicalRecipe reads a text and an object, and refuses what is not an object", () => {
    expect(parseTechnicalRecipe(serializeTechnicalRecipe(LEGACY))).toEqual(LEGACY);
    expect(parseTechnicalRecipe(LEGACY)).toEqual(LEGACY);
    expect(() => parseTechnicalRecipe("[]")).toThrow(/JSON object/);
    expect(() => parseTechnicalRecipe([] as never)).toThrow(/JSON object/);
  });
});
