import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import migrationsComponent from "@convex-dev/migrations/test";
import { runToCompletion } from "@convex-dev/migrations";
import { components, internal } from "../_generated/api";
import schema from "../schema";
import { installTemplatePackage } from "../template_install";
import { computePackageDigest, findSnapshot } from "../template_registry_store";
import { getTemplateRegistry } from "../template_registry";
import { readClawPackageFixture } from "../../../packages/agent-templates/src/__fixtures__/claw-package";

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../migrations.ts": () => import("../migrations.js"),
};

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

it("migrates installed Recipe files so listing Templates remains readable with strict parameters validation", async () => {
  const t = convexTest(schema, modules);
  migrationsComponent.register(t);
  await t.run(async (ctx) => {
    await installTemplatePackage(ctx, { projectId: "example-project", files: readClawPackageFixture("production"), origin: "hub" });
    const files = await ctx.db.query("templateFiles").collect();
    for (const file of files) {
      if (file.path.startsWith("recipes/")) await ctx.db.patch(file._id, { content: file.content.replace(/^parameters:/m, "technicalRecipe:") });
    }
  });
  const list = () => t.run(async (ctx) => JSON.stringify(await getTemplateRegistry(ctx).list("example-project")));
  const read = () => t.run(async (ctx) => {
    const installed = (await ctx.db.query("installedTemplates").collect())[0]!;
    return JSON.stringify(await getTemplateRegistry(ctx).resolve("example-project", installed.templateId));
  });
  await expect(read()).rejects.toThrow(/Installed Template is unreadable.*technicalRecipe/);
  await t.run(async (ctx) => { await runToCompletion(ctx, components.migrations, internal.migrations.renameInstalledRecipeParameters); });
  const templates = JSON.parse(await list());
  expect(templates[0].recipes.find((recipe: { id: string }) => recipe.id === "quick").technicalRecipe.output).toEqual({ width: 1080, height: 1920 });
  const digest = await t.run(async (ctx) => {
    const installed = (await ctx.db.query("installedTemplates").collect())[0]!;
    const snapshot = await findSnapshot(ctx, "example-project", installed.templateId);
    expect(snapshot!.files.find((file) => file.path === "recipes/make_clip/quick.yml")!.content).toContain("parameters:");
    expect(installed.digest).toBe(await computePackageDigest(snapshot!.files));
    return installed.digest;
  });
  await t.run(async (ctx) => { await runToCompletion(ctx, components.migrations, internal.migrations.renameInstalledRecipeParameters); });
  expect(await t.run(async (ctx) => (await ctx.db.query("installedTemplates").collect())[0]!.digest)).toBe(digest);
});
