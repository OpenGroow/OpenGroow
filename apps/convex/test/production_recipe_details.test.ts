import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import { api } from "../_generated/api";
import schema from "../schema";
import { insertInstance } from "./instance_fixture";
import { fixtureTemplate, installTemplateRegistry } from "./helpers/template_registry.helpers";
import { insertCustomRecipe } from "./helpers/starting_recipe.helpers";

// Issue #395 (ADR-104): a recipe's name and description are metadata, not versioned content.

let restoreRegistry: () => void;

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../production_recipes.ts": () => import("../production_recipes.js"),
  "../production_recipe_details.ts": () => import("../production_recipe_details.js"),
};

const INSTANCE_ID = "instance-details";
const OTHER_INSTANCE_ID = "instance-details-other";
const OWNER = { name: "Owner", email: "o@example.com", tokenIdentifier: "test|owner-details", subject: "owner-details" };
const STRANGER = { name: "S", email: "s@example.com", tokenIdentifier: "test|stranger-details", subject: "stranger-details" };
const TARGET = { templateId: "@example/video-a", missionType: "create_letter_video" };
const content = { instructions: "Keep it calm.", constraints: ["No dialogue"] };

beforeEach(() => {
  restoreRegistry = installTemplateRegistry(
    [INSTANCE_ID, OTHER_INSTANCE_ID],
    [fixtureTemplate(TARGET.templateId, { missionTypes: [{ type: TARGET.missionType, label: "Letter video", kind: "creative", fields: [] }] } as never)],
  );
});
afterEach(() => restoreRegistry());

async function setup() {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    const now = new Date().toISOString();
    await insertInstance(ctx, { jobId: "job-a", status: "running", createdAt: now, openclawId: INSTANCE_ID, updatedAt: now, userId: OWNER.subject });
    await insertInstance(ctx, { jobId: "job-b", status: "running", createdAt: now, openclawId: OTHER_INSTANCE_ID, updatedAt: now, userId: STRANGER.subject });
  });
  const owner = t.withIdentity(OWNER);
  const recipeId = await t.run((ctx) => insertCustomRecipe(ctx, INSTANCE_ID, { name: "Recipe A", description: "First", ...TARGET, ...content }));
  const args = { instanceId: INSTANCE_ID, recipeId };
  const get = () => owner.query(api.production_recipes.get, args);
  const versions = () => owner.query(api.production_recipes.listVersions, args);
  return { t, owner, recipeId, args, get, versions };
}

describe("production_recipe_details.update", () => {
  it("renames a Custom Recipe and changes its description, normalised as at creation, without a new version", async () => {
    const { owner, args, get, versions } = await setup();
    await owner.mutation(api.production_recipe_details.update, { ...args, name: "  Calm   letter  ", description: "  Slow and quiet.  " });
    expect(await get()).toMatchObject({ name: "Calm letter", description: "Slow and quiet." });
    expect((await versions()).map((v) => v.version)).toEqual([1]);
  });

  it("changes only the field given", async () => {
    const { owner, args, get } = await setup();
    await owner.mutation(api.production_recipe_details.update, { ...args, description: "" });
    expect(await get()).toMatchObject({ name: "Recipe A", description: "" });
    await owner.mutation(api.production_recipe_details.update, { ...args, name: "Renamed" });
    expect(await get()).toMatchObject({ name: "Renamed", description: "" });
  });

  it("refuses an empty name and changes nothing", async () => {
    const { owner, args, get } = await setup();
    await expect(owner.mutation(api.production_recipe_details.update, { ...args, name: "   ", description: "Other" })).rejects.toThrow("needs a name");
    expect(await get()).toMatchObject({ name: "Recipe A", description: "First" });
  });

  it("refuses a Bundled Recipe with the Duplicate it wording", async () => {
    const { t, owner } = await setup();
    const bundled = await t.run((ctx) => ctx.db.insert("productionRecipes", { instanceId: INSTANCE_ID, ...TARGET, name: "Bundled", description: "b", bundledId: "letter" }));
    await expect(owner.mutation(api.production_recipe_details.update, { instanceId: INSTANCE_ID, recipeId: bundled, name: "Mine" })).rejects.toThrow(
      "A Bundled Recipe cannot be renamed: it comes from its Template. Duplicate it to get a Custom Recipe you can change",
    );
    expect(await t.run((ctx) => ctx.db.get(bundled))).toMatchObject({ name: "Bundled" });
  });

  it("refuses a recipe of another Project", async () => {
    const { t, recipeId } = await setup();
    await expect(t.withIdentity(STRANGER).mutation(api.production_recipe_details.update, { instanceId: OTHER_INSTANCE_ID, recipeId, name: "Mine" })).rejects.toThrow("not found");
  });

  it("leaves the Recipe Snapshot of a Mission created before as it was", async () => {
    const { t, owner, recipeId, args } = await setup();
    const missionId = await t.run((ctx) =>
      ctx.db.insert("missions", {
        ownerId: OWNER.subject, instanceId: INSTANCE_ID, templateId: TARGET.templateId, type: TARGET.missionType,
        recipeSnapshot: { recipeId, recipeName: "Recipe A", version: 1, instructions: "i", constraints: [] },
        payload: {}, status: "approved", createdAt: 1, updatedAt: 1,
      } as never),
    );
    await owner.mutation(api.production_recipe_details.update, { ...args, name: "Renamed" });
    const mission = (await t.run((ctx) => ctx.db.get(missionId))) as { recipeSnapshot: unknown };
    expect(mission.recipeSnapshot).toMatchObject({ recipeId, recipeName: "Recipe A", version: 1 });
  });
});
