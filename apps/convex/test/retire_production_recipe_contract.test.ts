import { describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import migrationsComponent from "@convex-dev/migrations/test";
import { runToCompletion } from "@convex-dev/migrations";
import { components, internal } from "../_generated/api";
import schema from "../schema";

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../migrations.ts": () => import("../migrations.js"),
};

async function migrate(t: ReturnType<typeof convexTest>, migration: Parameters<typeof runToCompletion>[2]) {
  await t.run(async (ctx) => {
    await runToCompletion(ctx, components.migrations, migration);
  });
}

describe("retiring the proprietary Recipe contract", () => {
  it("preserves references and creative content, keeps native verdicts, and requires revalidation of old approvals", async () => {
    const t = convexTest(schema, modules);
    migrationsComponent.register(t);
    const instanceId = "example-project";
    const ids = await t.run(async (ctx) => {
      const recipeId = await ctx.db.insert("productionRecipes", {
        instanceId, templateId: "example/studio", missionType: "render", name: "Example", description: "Use a neutral tone.",
        provided: { server: "studio", id: "example" }, isDefault: true,
      });
      const version = await ctx.db.insert("productionRecipeVersions", {
        instanceId, recipeId, version: 1, schemaVersion: "1", technicalRecipe: { scenes: [] }, instructions: "", constraints: [], createdAt: 1,
      });
      const old = await ctx.db.insert("recipeVersionValidations", { instanceId, recipeId, version: 1, schemaVersion: "1", status: "accepted", validatedAt: 1 });
      const native = await ctx.db.insert("recipeVersionValidations", { instanceId, recipeId, version: 2, fingerprint: "native", status: "accepted", validatedAt: 2 });
      const cache = await ctx.db.insert("recipeSchemaCache", { instanceId, templateId: "example/studio", server: "studio", schemaVersion: "1", revision: "r", schema: {}, fetchedAt: 1 });
      const sched = { instanceId, templateId: "example/studio", type: "render", recipeId, ownerId: "example", payload: {}, unit: "daily" as const, hour: 9, minute: 0, timezone: "UTC", nextRunAt: 0, createdAt: 0, updatedAt: 0 };
      const schedule = await ctx.db.insert("schedules", { ...sched, status: "active" });
      const withdrawn = await ctx.db.insert("schedules", { ...sched, status: "paused", pausedReason: "recipe_withdrawn" });
      return { recipeId, version, old, native, schedule, withdrawn, cache };
    });
    const steps = [
      internal.migrations.retireRecipeVersionTag, internal.migrations.retireRecipeCatalogue, internal.migrations.retireRecipeValidationTag,
      internal.migrations.retireRecipeScheduleState, internal.migrations.clearRetiredRecipeSchemaCache,
    ];
    for (const step of steps) await migrate(t, step);
    await t.run(async (ctx) => {
      const recipe = await ctx.db.get(ids.recipeId);
      expect(recipe).not.toHaveProperty("provided");
      expect(recipe).not.toHaveProperty("isDefault");
      expect(await ctx.db.get(ids.version)).toMatchObject({ recipeId: ids.recipeId, version: 1, instructions: "Use a neutral tone.", technicalRecipe: { scenes: [] } });
      expect(await ctx.db.get(ids.version)).not.toHaveProperty("schemaVersion");
      expect(await ctx.db.get(ids.old)).toMatchObject({ status: "stale", validatedAt: 1 });
      expect(await ctx.db.get(ids.native)).toMatchObject({ status: "accepted", fingerprint: "native" });
      expect(await ctx.db.get(ids.schedule)).toMatchObject({ recipeId: ids.recipeId, status: "paused", pausedReason: "recipe unavailable" });
      expect(await ctx.db.get(ids.withdrawn)).not.toHaveProperty("pausedReason");
      expect(await ctx.db.get(ids.withdrawn)).toMatchObject({ status: "paused" });
      expect(await ctx.db.get(ids.cache)).toBeNull();
    });
  });
});
