import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import migrationsComponent from "@convex-dev/migrations/test";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import { insertInstance } from "./instance_fixture";
import { offerTemplateUpdate } from "../template_registry_store";
import { applyStagedUpdate, installTemplatePackage } from "../template_install";
import {
  readClawPackageFixture,
  withFile,
  type PackageFile,
} from "../../../packages/agent-templates/src/__fixtures__/claw-package";

// Template contract v4 (ADR-094): a Bundled Recipe carries a Technical Recipe, provisioned as a Recipe Version and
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
  "../mcp_tool_schemas.ts": () => import("../mcp_tool_schemas.js"),
  "../mcp_tool_refresh.ts": () => import("../mcp_tool_refresh.js"),
  "../schedules.ts": () => import("../schedules.js"),
  "../recipe_save.ts": () => import("../recipe_save.js"),
  "../recipe_save_node.ts": () => import("../recipe_save_node.js"),
  "../project_templates.ts": () => import("../project_templates.js"),
  "../migrations.ts": () => import("../migrations.js"),
};

const PROJECT = "openclaw-contract-v4";
const TEMPLATE = "@acme/production";
const OWNER = { name: "Owner", email: "o@example.com", tokenIdentifier: "test|owner-v4", subject: "owner-v4" };
type T = ReturnType<typeof convexTest>;

const QUICK = "recipes/make_clip/quick.yml";

function production(version = "1.0.0", edit: Record<string, (text: string) => string> = {}): PackageFile[] {
  let files = withFile(readClawPackageFixture("production"), "package.json", JSON.stringify({ name: TEMPLATE, version, openclaw: { claw: "CLAW.md" } }));
  for (const [path, change] of Object.entries(edit)) {
    files = withFile(files, path, change(files.find((f) => f.path === path)!.content));
  }
  return files;
}

// Discovery and revalidation are driven explicitly in these tests.
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

async function setup() {
  const t = convexTest(schema, modules);
  migrationsComponent.register(t);
  await t.run(async (ctx) => {
    const now = new Date().toISOString();
    await insertInstance(ctx, { jobId: "job-v4", status: "running", runtimeStatus: "linked", runtimeReady: true, createdAt: now, openclawId: PROJECT, updatedAt: now, userId: OWNER.subject });
    const ms = Date.now();
    await ctx.db.insert("projectAgents", { instanceId: PROJECT, templateId: TEMPLATE, status: "active", workspaceKey: "ws-v4", openclawAgentName: "production", mcpServerKeys: [], createdAt: ms, updatedAt: ms });
  });
  await t.run((ctx) => installTemplatePackage(ctx, { projectId: PROJECT, files: production(), origin: "hub" }));
  return { t, owner: t.withIdentity(OWNER) };
}

const update = (t: T, files: PackageFile[]) =>
  t.run(async (ctx) => {
    const offered = await offerTemplateUpdate(ctx, { projectId: PROJECT, files, origin: "hub" });
    await applyStagedUpdate(ctx, PROJECT, offered.templateId, offered.version);
  });

/** Complete discovery and validate newly provisioned versions before creating a production Mission. */
async function accept(t: T) {
  await t.mutation(internal.mcp_tool_schemas.recordDiscovery, {
    instanceId: PROJECT,
    templateId: TEMPLATE,
    discovered: [{ server: "video-mcp", tools: [{ name: "produce_clip", inputSchemaJson: JSON.stringify({ type: "object" }) }] }],
  });
  const owner = t.withIdentity(OWNER);
  for (const version of await versionRows(t)) {
    if (version.technicalRecipe !== undefined) {
      expect(await owner.action(api.recipe_validation_node.revalidate, { instanceId: PROJECT, recipeId: version.recipeId, version: version.version })).toMatchObject({ ok: true });
    }
  }
}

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
      technicalRecipe: QUICK_TECHNICAL_RECIPE,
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

  it("validates an unchanged Bundled Recipe from v3 after native discovery", async () => {
    const { t, owner } = await setup();
    const recipe = await recipeNamed(owner, "Quick clip");
    await t.run(async (ctx) => {
      const current = await ctx.db.query("installedTemplates").first();
      await ctx.db.patch(current!._id, { manifest: { ...current!.manifest, schemaVersion: 3 } });
      await ctx.db.insert("recipeVersionValidations", {
        instanceId: PROJECT, recipeId: recipe._id, version: 1, status: "accepted", schemaVersion: "2", validatedAt: 1,
      });
    });

    await update(t, production("1.1.0"));
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await owner.query(api.production_recipes.get, { instanceId: PROJECT, recipeId: recipe._id })).toMatchObject({ selectable: false });

    await t.mutation(internal.mcp_tool_schemas.recordDiscovery, {
      instanceId: PROJECT, templateId: TEMPLATE,
      discovered: [{ server: "video-mcp", tools: [{ name: "produce_clip", inputSchemaJson: JSON.stringify({ type: "object" }) }] }],
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(await owner.query(api.production_recipes.get, { instanceId: PROJECT, recipeId: recipe._id }))
      .toMatchObject({ selectable: true, latest: { version: 1 } });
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
    expect(added).toMatchObject({ version: 2, technicalRecipe: { scenes: [{ layout: "title-over-footage", durationSeconds: 12 }] } });
  });

  it("duplicating a Bundled Recipe keeps its Technical Recipe", async () => {
    const { t, owner } = await setup();
    const quick = await recipeNamed(owner, "Quick clip");
    const { recipeId } = await owner.mutation(api.production_recipes.duplicate, { instanceId: PROJECT, recipeId: quick._id });
    const copy = (await owner.query(api.production_recipes.get, { instanceId: PROJECT, recipeId }))!;
    expect(copy.latest).toMatchObject({ technicalRecipe: QUICK_TECHNICAL_RECIPE });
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
      fingerprint: expect.stringMatching(/^sha256:/),
      recipeId: quick._id,
      recipeName: "Quick clip",
      version: 1,
      technicalRecipe: QUICK_TECHNICAL_RECIPE,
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
    expect((await t.run((ctx) => ctx.db.get(missionId)))?.recipeSnapshot).toMatchObject({ version: 1, technicalRecipe: QUICK_TECHNICAL_RECIPE });
    await accept(t);
    const next = await createClip(owner, quick._id);
    expect((await t.run((ctx) => ctx.db.get(next.missionId)))?.recipeSnapshot).toMatchObject({
      version: 2,
      technicalRecipe: { scenes: [{ durationSeconds: 12 }] },
    });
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
    // A production recipe is edited through the validating action (recipe_validation_native.test.ts), never this mutation.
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
