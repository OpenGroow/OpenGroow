import { describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import migrationsComponent from "@convex-dev/migrations/test";
import { runToCompletion } from "@convex-dev/migrations";
import { components, internal } from "../_generated/api";
import schema from "../schema";

// ADR-092: the Default Recipe is gone; the flag it left on Production Recipes is cleared everywhere.

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../migrations.ts": () => import("../migrations.js"),
};

async function migrate(t: ReturnType<typeof convexTest>, migration: Parameters<typeof runToCompletion>[2]) {
  await t.run(async (ctx) => {
    await runToCompletion(ctx, components.migrations, migration);
  });
}

describe("migrations.dropRecipeDefaultFlag", () => {
  it("clears the Default flag of every recipe and changes nothing else, idempotently", async () => {
    const t = convexTest(schema, modules);
    migrationsComponent.register(t);
    const base = { instanceId: "project-a", templateId: "@example/studio", missionType: "write_post", description: "d" };
    const ids = await t.run(async (ctx) => ({
      flagged: await ctx.db.insert("productionRecipes", { ...base, name: "Freeform", bundledId: "freeform", isDefault: true } as never),
      unflagged: await ctx.db.insert("productionRecipes", { ...base, name: "Punchy", bundledId: "punchy", isDefault: false } as never),
      custom: await ctx.db.insert("productionRecipes", { ...base, name: "Mine" }),
    }));

    await migrate(t, internal.migrations.dropRecipeDefaultFlag);
    await migrate(t, internal.migrations.dropRecipeDefaultFlag);

    await t.run(async (ctx) => {
      const rows = await Promise.all([ids.flagged, ids.unflagged, ids.custom].map((id) => ctx.db.get(id)));
      for (const row of rows) expect(row).not.toHaveProperty("isDefault");
      expect(rows.map((r) => [r!.name, r!.bundledId])).toEqual([["Freeform", "freeform"], ["Punchy", "punchy"], ["Mine", undefined]]);
    });
  });
});
