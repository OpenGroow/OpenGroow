import { expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import migrationsComponent from "@convex-dev/migrations/test";
import { api } from "../_generated/api";
import schema from "../schema";
import { insertInstance } from "./instance_fixture";
import { installTemplatePackage } from "../template_install";
import { getTemplateRegistry } from "../template_registry";
import { readClawPackageFixture, withFile } from "../../../packages/agent-templates/src/__fixtures__/claw-package";

// An installed package the current manifest reader refuses (a key dropped since its install) must not take the
// Project's other Templates down with it.
const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../production_recipes.ts": () => import("../production_recipes.js"),
  "../bundled_recipes.ts": () => import("../bundled_recipes.js"),
};

const PROJECT = "openclaw-unreadable";
const OWNER = { name: "Owner", email: "o@example.com", tokenIdentifier: "test|owner-unreadable", subject: "owner-unreadable" };

const named = (name: string) =>
  withFile(readClawPackageFixture("studio"), "package.json", JSON.stringify({ name, version: "1.0.0", openclaw: { claw: "CLAW.md" } }));

it("leaves an unreadable Template out of the listings and keeps the others", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const t = convexTest(schema, modules);
  migrationsComponent.register(t);
  await t.run(async (ctx) => {
    const now = new Date().toISOString();
    await insertInstance(ctx, { jobId: "job-unreadable", status: "running", createdAt: now, openclawId: PROJECT, updatedAt: now, userId: OWNER.subject });
    await installTemplatePackage(ctx, { projectId: PROJECT, files: named("@acme/readable"), origin: "hub" });
    await installTemplatePackage(ctx, { projectId: PROJECT, files: named("@acme/broken"), origin: "hub" });
    const broken = (await ctx.db.query("installedTemplates").collect()).find((row) => row.templateId === "@acme/broken")!;
    const profile = (await ctx.db.query("templateFiles").collect()).find((f) => f.installedTemplateId === broken._id && f.path === "profiles/opengroow.yml")!;
    await ctx.db.patch(profile._id, { content: `${profile.content}\nretiredKey: true\n` });
  });

  const listed = await t.run(async (ctx) => (await getTemplateRegistry(ctx).list(PROJECT)).map((template) => template.manifest.id));
  expect(listed).toEqual(["@acme/readable"]);

  const targets = await t.withIdentity(OWNER).query(api.production_recipes.listTargets, { instanceId: PROJECT });
  expect([...new Set(targets.map((target) => target.templateId))]).toEqual(["@acme/readable"]);

  expect(warn).toHaveBeenCalledWith(expect.stringMatching(/@acme\/broken|retiredKey/));
  warn.mockRestore();
});
