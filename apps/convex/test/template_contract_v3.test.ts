import { parseTechnicalRecipe, serializeTechnicalRecipe } from "../technical_recipe";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import migrationsComponent from "@convex-dev/migrations/test";
import { api } from "../_generated/api";
import schema from "../schema";
import { insertInstance } from "./instance_fixture";
import { offerTemplateUpdate } from "../template_registry_store";
import { applyStagedUpdate, installTemplatePackage } from "../template_install";
import {
  readClawPackageFixture,
  withFile,
  type PackageFile,
} from "../../../packages/agent-templates/src/__fixtures__/claw-package";

// Template contract v3 (ADR-092): a Bundled Recipe carries a Technical Recipe, provisioned as a Recipe Version and
// copied in full into the Recipe Snapshot of a Mission. A Recipe Version is never patched.
const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../commands.ts": () => import("../commands.js"),
  "../commands_node.ts": () => import("../commands_node.js"),
  "../connect_tickets.ts": () => import("../connect_tickets.js"),
  "../connect_tickets_node.ts": () => import("../connect_tickets_node.js"),
  "../events.ts": () => import("../events.js"),
  "../health.ts": () => import("../health.js"),
  "../http.ts": () => import("../http.js"),
  "../instances.ts": () => import("../instances.js"),
  "../instances_node.ts": () => import("../instances_node.js"),
  "../missions.ts": () => import("../missions.js"),
  "../missions_node.ts": () => import("../missions_node.js"),
  "../runs.ts": () => import("../runs.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../project_agents_node.ts": () => import("../project_agents_node.js"),
  "../runtime_commands_node.ts": () => import("../runtime_commands_node.js"),
  "../production_recipes.ts": () => import("../production_recipes.js"),
  "../bundled_recipes.ts": () => import("../bundled_recipes.js"),
  "../migrations.ts": () => import("../migrations.js"),
};

const PROJECT = "openclaw-contract-v3";
const TEMPLATE = "@acme/production";
const OWNER = { name: "Owner", email: "o@example.com", tokenIdentifier: "test|owner-v3", subject: "owner-v3" };
type T = ReturnType<typeof convexTest>;

const QUICK = "recipes/make_clip/quick.yml";

function production(version = "1.0.0", edit: Record<string, (text: string) => string> = {}): PackageFile[] {
  let files = withFile(readClawPackageFixture("production"), "package.json", JSON.stringify({ name: TEMPLATE, version, openclaw: { claw: "CLAW.md" } }));
  for (const [path, change] of Object.entries(edit)) {
    files = withFile(files, path, change(files.find((f) => f.path === path)!.content));
  }
  return files;
}

async function setup() {
  const t = convexTest(schema, modules);
  migrationsComponent.register(t);
  await t.run(async (ctx) => {
    const now = new Date().toISOString();
    await insertInstance(ctx, { jobId: "job-v3", status: "running", runtimeStatus: "linked", runtimeReady: true, createdAt: now, openclawId: PROJECT, updatedAt: now, userId: OWNER.subject });
    const ms = Date.now();
    await ctx.db.insert("projectAgents", { instanceId: PROJECT, templateId: TEMPLATE, status: "active", workspaceKey: "ws-v3", openclawAgentName: "production", mcpServerKeys: [], createdAt: ms, updatedAt: ms });
  });
  await t.run((ctx) => installTemplatePackage(ctx, { projectId: PROJECT, files: production(), origin: "hub" }));
  return { t, owner: t.withIdentity(OWNER) };
}

const update = (t: T, files: PackageFile[]) =>
  t.run(async (ctx) => {
    const offered = await offerTemplateUpdate(ctx, { projectId: PROJECT, files, origin: "hub" });
    await applyStagedUpdate(ctx, PROJECT, offered.templateId, offered.version);
  });

/**
 * The scheduled validation of provisioned versions needs the production MCP, which these tests do not run: every version
 * that holds a Technical Recipe gets the accepted record the MCP would have appended (#238).
 */
const accept = (t: T) =>
  t.run(async (ctx) => {
    for (const version of await ctx.db.query("productionRecipeVersions").collect()) {
      if (version.technicalRecipe === undefined) continue;
      const known = (await ctx.db.query("recipeVersionValidations").collect()).find((r) => r.recipeId === version.recipeId && r.version === version.version);
      if (!known) {
        await ctx.db.insert("recipeVersionValidations", {
          instanceId: version.instanceId, recipeId: version.recipeId, version: version.version, status: "accepted", schemaVersion: "1", validatedAt: Date.now(),
        });
      }
    }
  });

const versionRows = (t: T) => t.run((ctx) => ctx.db.query("productionRecipeVersions").collect());
const recipeNamed = async (owner: ReturnType<T["withIdentity"]>, name: string) =>
  (await owner.query(api.production_recipes.list, { instanceId: PROJECT })).find((r) => r.name === name)!;

const QUICK_TECHNICAL_RECIPE = {
  scenes: [{ layout: "title-over-footage", durationSeconds: 8 }],
  output: { width: 1080, height: 1920 },
};

describe("provisioning a Technical Recipe", () => {
  it("stores it with the Creative Instructions in Version 1 of each Bundled Recipe, and none for a type without production", async () => {
    const { t } = await setup();
    const rows = await versionRows(t);
    const quick = rows.find((r) => r.instructions.startsWith("Write the title"))!;
    expect(quick).toMatchObject({
      version: 1,
      technicalRecipe: serializeTechnicalRecipe(QUICK_TECHNICAL_RECIPE),
      schemaVersion: "1",
      constraints: ["Title under 40 characters"],
    });
    expect(quick.prompt).toBeUndefined();
    expect(rows).toHaveLength(3);
    expect(rows.filter((r) => r.technicalRecipe === undefined)).toHaveLength(1);
  });

  it("marks no recipe Default", async () => {
    const { owner } = await setup();
    const list = await owner.query(api.production_recipes.list, { instanceId: PROJECT });
    expect(list.every((r) => !("isDefault" in r))).toBe(true);
  });

  it("adds no Version for an update that changes nothing", async () => {
    const { t } = await setup();
    await update(t, production("1.1.0"));
    expect(await versionRows(t)).toHaveLength(3);
  });

  it("adds exactly one Version when only the Technical Recipe changes, and leaves Version 1 byte for byte as it was", async () => {
    const { t, owner } = await setup();
    const before = await versionRows(t);
    await update(t, production("1.1.0", { [QUICK]: (text) => text.replace("durationSeconds: 8", "durationSeconds: 12") }));
    const after = await versionRows(t);
    expect(after).toHaveLength(4);
    for (const row of before) expect(after.find((r) => r._id === row._id)).toEqual(row);
    const quick = await recipeNamed(owner, "Quick clip");
    expect(quick.latestVersion).toBe(2);
    const added = after.find((r) => !before.some((b) => b._id === r._id))!;
    expect(added).toMatchObject({ version: 2 });
    expect(JSON.parse(added.technicalRecipe!)).toMatchObject({ scenes: [{ layout: "title-over-footage", durationSeconds: 12 }] });
  });

  it("duplicating a Bundled Recipe keeps its Technical Recipe", async () => {
    const { t, owner } = await setup();
    const quick = await recipeNamed(owner, "Quick clip");
    const { recipeId } = await owner.mutation(api.production_recipes.duplicate, { instanceId: PROJECT, recipeId: quick._id });
    const copy = (await owner.query(api.production_recipes.get, { instanceId: PROJECT, recipeId }))!;
    expect(copy.latest).toMatchObject({ technicalRecipe: serializeTechnicalRecipe(QUICK_TECHNICAL_RECIPE), schemaVersion: "1" });
    expect(await versionRows(t)).toHaveLength(4);
  });
});

describe("the Recipe Snapshot of a Mission", () => {
  const createClip = (owner: ReturnType<T["withIdentity"]>, recipeId: unknown, extra: Record<string, unknown> = {}) =>
    owner.mutation(api.missions.create, { instanceId: PROJECT, templateId: TEMPLATE, type: "make_clip", payload: {}, recipe: { recipeId }, ...extra } as never);

  it("holds a full copy of the Technical Recipe and the Creative Instructions, with every former field", async () => {
    const { t, owner } = await setup();
    const quick = await recipeNamed(owner, "Quick clip");
    await accept(t);
    const { missionId } = await createClip(owner, quick._id);
    const mission = await t.run((ctx) => ctx.db.get(missionId));
    expect(mission?.recipeSnapshot).toEqual({
      recipeId: quick._id,
      recipeName: "Quick clip",
      version: 1,
      technicalRecipe: serializeTechnicalRecipe(QUICK_TECHNICAL_RECIPE),
      schemaVersion: "1",
      instructions: "Write the title and the voice-over from the Mission Brief.",
      constraints: ["Title under 40 characters"],
    });
  });

  it("is not changed by a later Version of the recipe", async () => {
    const { t, owner } = await setup();
    const quick = await recipeNamed(owner, "Quick clip");
    await accept(t);
    const { missionId } = await createClip(owner, quick._id);
    await update(t, production("1.1.0", { [QUICK]: (text) => text.replace("durationSeconds: 8", "durationSeconds: 12") }));
    expect((await t.run((ctx) => ctx.db.get(missionId)))?.recipeSnapshot).toMatchObject({ version: 1, technicalRecipe: serializeTechnicalRecipe(QUICK_TECHNICAL_RECIPE) });
    await accept(t);
    const next = await createClip(owner, quick._id);
    const second = (await t.run((ctx) => ctx.db.get(next.missionId)))?.recipeSnapshot;
    expect(second).toMatchObject({ version: 2 });
    expect(parseTechnicalRecipe(second!.technicalRecipe!)).toMatchObject({ scenes: [{ durationSeconds: 12 }] });
  });

  it("copies nothing technical for a Mission type without production", async () => {
    const { t, owner } = await setup();
    const freeform = await recipeNamed(owner, "Freeform");
    const { missionId } = await owner.mutation(api.missions.create, {
      instanceId: PROJECT, templateId: TEMPLATE, type: "write_post", payload: { topic: "x" }, recipe: { recipeId: freeform._id },
    } as never);
    const snapshot = (await t.run((ctx) => ctx.db.get(missionId)))?.recipeSnapshot;
    expect(snapshot).toMatchObject({ recipeName: "Freeform", version: 1 });
    expect(snapshot).not.toHaveProperty("technicalRecipe");
    expect(snapshot).not.toHaveProperty("schemaVersion");
  });
});

describe("Recipe Versions are immutable", () => {
  it("leaves every earlier version byte for byte the same through updates, edits, duplicates and Missions", async () => {
    const { t, owner } = await setup();
    const first = await versionRows(t);
    const quick = await recipeNamed(owner, "Quick clip");
    await accept(t);
    await owner.mutation(api.missions.create, { instanceId: PROJECT, templateId: TEMPLATE, type: "make_clip", payload: {}, recipe: { recipeId: quick._id } } as never);
    const { recipeId: copy } = await owner.mutation(api.production_recipes.duplicate, { instanceId: PROJECT, recipeId: quick._id });
    // A production recipe is edited through the validating action (recipe_validation.test.ts), never this mutation.
    await expect(owner.mutation(api.production_recipes.saveVersion, { instanceId: PROJECT, recipeId: copy, instructions: "Changed.", constraints: [] })).rejects.toThrow(/Recipe Editor/);
    await update(t, production("1.1.0", { [QUICK]: (text) => text.replace("durationSeconds: 8", "durationSeconds: 12") }));
    await update(t, production("1.2.0", { [QUICK]: (text) => text.replace("Quick clip", "Quick clip, renamed") }));
    const after = await versionRows(t);
    for (const row of first) expect(after.find((r) => r._id === row._id)).toEqual(row);
  });

  it("is guarded in the source: no code patches or replaces a Recipe Version", () => {
    const root = join(__dirname, "..");
    const sources = readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith(".ts") && !e.parentPath.includes("test") && !e.parentPath.includes("_generated"))
      .map((e) => join(e.parentPath, e.name));
    const offenders = sources.flatMap((file) => {
      const source = readFileSync(file, "utf8");
      if (!source.includes("productionRecipeVersions")) return [];
      return source.split("\n").flatMap((line, i) =>
        /db\.(patch|replace)\(\s*[\w.?!]*([vV]ersion|latest)\w*(\._id|Id)?\b/.test(line) ? [`${file}:${i + 1}: ${line.trim()}`] : [],
      );
    });
    expect(offenders).toEqual([]);
  });
});
