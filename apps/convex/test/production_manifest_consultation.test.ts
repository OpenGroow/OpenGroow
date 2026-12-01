import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import schema from "../schema";
import { generateAgentToken } from "../internal_mcp/agent_token";
import { summarizeByRecipe } from "../analytics_recipe";
import { listPublicationReadings, resolveWindow } from "../analytics_summary";
import { readStrategicMemory } from "../strategic_reviews";
import { recipeCatalog } from "../recipe_usage";
import { traceProduction } from "../production_trace";
import { insertInstance } from "./instance_fixture";
import { fixtureTemplate, useTemplateRegistry } from "./helpers/template_registry.helpers";
import type { Id } from "../_generated/dataModel";
import { serializeTechnicalRecipe } from "../technical_recipe";

// Issue #243 (ADR-092): the Production Manifest is read, never written, from the Internal MCP; a Publication traces
// back to what produced it; analytics and Strategic Memory do not move.

process.env.DASHBOARD_URL = "http://localhost:3001";
process.env.BETTER_AUTH_SECRET = "test-better-auth-secret";
process.env.BROKER_URL = "http://localhost:4000";
process.env.BROKER_KEY_ID = "test-broker-key";
process.env.BROKER_SECRET = "test-broker-secret";
process.env.OPENCLAW_CONTROL_URL = "http://localhost:4001";
process.env.OPENCLAW_CONTROL_KEY_ID = "test-control-key";
process.env.OPENCLAW_CONTROL_SECRET = "test-control-secret";

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../http.ts": () => import("../http.js"),
  "../internal_mcp/server.ts": () => import("../internal_mcp/server.js"),
  "../internal_mcp/http.ts": () => import("../internal_mcp/http.js"),
  "../instances.ts": () => import("../instances.js"),
};

const PROJECT = "project-manifest";
const OTHER = "project-other";
const TEMPLATE = "example/producer";
const OWNER = { tokenIdentifier: "test|owner" };
const DAY = 24 * 3_600_000;
const internalServer = (tools: string[]) => ({ name: "opengroow", transport: "streamable-http", url: "", internal: { tools } });

useTemplateRegistry(
  [PROJECT, OTHER],
  [fixtureTemplate(TEMPLATE, { mcpServers: [internalServer(["get_production_manifest", "get_analytics_summary", "get_strategic_memory", "list_publications"])] })],
);

let t: ReturnType<typeof convexTest>;
beforeEach(() => {
  // Analytics reads are relative to now: pin it so "before" and "after" are comparable to the millisecond.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-20T12:00:00Z"));
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.useRealTimers();
});

const MANIFEST = { schemaVersion: "2", recipe: { layout: "split", style: { palette: "warm" } }, content: { title: "Example title" } };
const TECHNICAL = { layout: "split", style: { palette: "warm" } };

type Fixture = {
  token: string;
  recipeA: Id<"productionRecipes">;
  recipeB: Id<"productionRecipes">;
  /** Attributed to recipe A v1, with a Production Manifest on its Run. */
  produced: { publicationId: Id<"publications">; runId: Id<"runs">; missionId: Id<"missions"> };
  /** Attributed to recipe B v1, Run without a manifest (a Mission made before the manifest existed). */
  legacy: { publicationId: Id<"publications">; runId: Id<"runs">; missionId: Id<"missions"> };
  /** No Recipe Snapshot at all. */
  unattributed: { publicationId: Id<"publications">; runId: Id<"runs">; missionId: Id<"missions"> };
};

async function seed(): Promise<Fixture> {
  const token = generateAgentToken(PROJECT, TEMPLATE);
  return t.run(async (ctx) => {
    const now = Date.now();
    await insertInstance(ctx, { jobId: "job-m", status: "running", runtimeStatus: "linked", runtimeReady: true, createdAt: new Date().toISOString(), openclawId: PROJECT, updatedAt: new Date().toISOString(), userId: OWNER.tokenIdentifier });
    await ctx.db.insert("projectAgents", { instanceId: PROJECT, templateId: TEMPLATE, status: "active", mcpServerKeys: ["opengroow"], config: { apiKey: token }, createdAt: now, updatedAt: now });
    const recipe = async (name: string) => {
      const id = await ctx.db.insert("productionRecipes", { instanceId: PROJECT, templateId: TEMPLATE, missionType: "make_video", name, description: "d" });
      await ctx.db.insert("productionRecipeVersions", { instanceId: PROJECT, recipeId: id, version: 1, technicalRecipe: serializeTechnicalRecipe(TECHNICAL), schemaVersion: "2", instructions: "i", constraints: [], createdAt: now });
      return id;
    };
    const recipeA = await recipe("Recipe A");
    const recipeB = await recipe("Recipe B");
    const publish = async (o: { recipe?: Id<"productionRecipes">; manifest?: unknown; ageDays: number; views: number }) => {
      const at = now - o.ageDays * DAY;
      const missionId = await ctx.db.insert("missions", {
        ownerId: "owner", instanceId: PROJECT, templateId: TEMPLATE, type: "make_video", payload: {}, status: "approved", createdAt: at, updatedAt: at,
        ...(o.recipe ? { recipeSnapshot: { recipeId: o.recipe, recipeName: o.recipe === recipeA ? "Recipe A" : "Recipe B", version: 1, technicalRecipe: serializeTechnicalRecipe(TECHNICAL), schemaVersion: "2", instructions: "i", constraints: [] } } : {}),
      } as never);
      const runId = await ctx.db.insert("runs", {
        missionId, ownerId: "owner", instanceId: PROJECT, templateId: TEMPLATE, agentName: "a", sessionKey: `s-${o.ageDays}`, status: "completed", createdAt: at, updatedAt: at,
        ...(o.manifest ? { production: { manifest: o.manifest, submitAttempts: 1 } } : {}),
      } as never);
      const publicationId = await ctx.db.insert("publications", { missionId, runId, instanceId: PROJECT, target: "instagram:me", status: "published", externalId: `p${o.ageDays}`, createdAt: at, updatedAt: at } as never);
      await ctx.db.insert("performanceSnapshots", { publicationId, postSeries: 0, instanceId: PROJECT, delayMs: DAY, takenAt: now, metrics: { views: o.views }, adapter: "postiz-analytics", source: "adapter" });
      return { publicationId, runId, missionId };
    };
    const produced = await publish({ recipe: recipeA, manifest: MANIFEST, ageDays: 2, views: 100 });
    const legacy = await publish({ recipe: recipeB, ageDays: 3, views: 40 });
    const unattributed = await publish({ ageDays: 4, views: 7 });
    // A running Run so the Agent may call a tool.
    const liveMission = await ctx.db.insert("missions", { ownerId: "owner", instanceId: PROJECT, templateId: TEMPLATE, type: "report", payload: {}, status: "doing", createdAt: now, updatedAt: now });
    await ctx.db.insert("runs", { missionId: liveMission, ownerId: "owner", instanceId: PROJECT, templateId: TEMPLATE, agentName: "a", sessionKey: "live", status: "running", createdAt: now, updatedAt: now });
    // A Strategic Review referencing a recipe and a Publication.
    const reviewRun = await ctx.db.insert("runs", { missionId: liveMission, ownerId: "owner", instanceId: PROJECT, templateId: TEMPLATE, agentName: "s", sessionKey: "review", status: "completed", createdAt: now, updatedAt: now });
    await ctx.db.insert("strategicReviews", {
      ownerId: "owner", instanceId: PROJECT, runId: reviewRun, periodStart: 1, periodEnd: 2, report: "r", consolidatedMemory: "Memory",
      references: { recipeIds: [recipeA], publicationIds: [produced.publicationId] }, memoryChanged: true, createdAt: now,
    });
    return { token, recipeA, recipeB, produced, legacy, unattributed };
  });
}

async function call(token: string, name: string, args: unknown = {}) {
  const response = await t.fetch("/internal-mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const body = await response.json();
  return { isError: Boolean(body.result?.isError), data: body.result?.isError ? body.result.content[0].text : JSON.parse(body.result.content[0].text) };
}

describe("get_production_manifest (Internal MCP)", () => {
  it("returns the manifest exactly as it was stored on the Run, and is listed read-only", async () => {
    const f = await seed();
    const listed = await (await t.fetch("/internal-mcp", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${f.token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) })).json();
    const tool = listed.result.tools.find((x: { name: string }) => x.name === "get_production_manifest");
    expect(tool.annotations.readOnlyHint).toBe(true);

    const { data } = await call(f.token, "get_production_manifest", { runId: f.produced.runId });
    expect(data).toEqual({ runId: f.produced.runId, missionId: f.produced.missionId, manifest: MANIFEST, submitAttempts: 1 });
    expect(JSON.stringify(data)).not.toContain("Bearer");
  });

  it("returns a null manifest for a Run produced without one", async () => {
    const f = await seed();
    const { data } = await call(f.token, "get_production_manifest", { runId: f.legacy.runId });
    expect(data).toMatchObject({ runId: f.legacy.runId, manifest: null });
  });

  it("refuses a Run of another Project and an invalid id", async () => {
    const f = await seed();
    const foreign = await t.run(async (ctx) => {
      const now = Date.now();
      const missionId = await ctx.db.insert("missions", { ownerId: "x", instanceId: OTHER, templateId: TEMPLATE, type: "make_video", payload: {}, status: "doing", createdAt: now, updatedAt: now });
      return ctx.db.insert("runs", { missionId, ownerId: "x", instanceId: OTHER, templateId: TEMPLATE, agentName: "a", sessionKey: "o", status: "completed", createdAt: now, updatedAt: now, production: { manifest: { secret: 1 }, submitAttempts: 0 } } as never);
    });
    expect((await call(f.token, "get_production_manifest", { runId: foreign })).isError).toBe(true);
    expect((await call(f.token, "get_production_manifest", { runId: "nope" })).isError).toBe(true);
  });
});

describe("traceability: Publication -> Run -> Mission -> Recipe Snapshot -> Recipe Version", () => {
  const trace = (id: Id<"publications">) => t.run((ctx) => traceProduction(ctx, id));

  it("resolves the whole chain of a production Mission, with its manifest", async () => {
    const f = await seed();
    expect(await trace(f.produced.publicationId)).toMatchObject({
      runId: f.produced.runId,
      missionId: f.produced.missionId,
      manifest: MANIFEST,
      recipe: { recipeId: f.recipeA, recipeName: "Recipe A", version: 1, technicalRecipe: serializeTechnicalRecipe(TECHNICAL), versionFound: true },
    });
  });

  it("still resolves from the snapshot after the recipe and its versions are deleted", async () => {
    const f = await seed();
    await t.run(async (ctx) => {
      for (const v of await ctx.db.query("productionRecipeVersions").collect()) await ctx.db.delete(v._id);
      await ctx.db.delete(f.recipeA);
    });
    expect(await trace(f.produced.publicationId)).toMatchObject({
      manifest: MANIFEST,
      recipe: { recipeId: f.recipeA, recipeName: "Recipe A", version: 1, technicalRecipe: serializeTechnicalRecipe(TECHNICAL), versionFound: false },
    });
  });

  it("gives a Mission with no manifest and an unattributed Publication what they have, without failing", async () => {
    const f = await seed();
    expect(await trace(f.legacy.publicationId)).toMatchObject({ manifest: null, recipe: { recipeId: f.recipeB } });
    expect(await trace(f.unattributed.publicationId)).toMatchObject({ runId: f.unattributed.runId, manifest: null, recipe: null });
  });
});

describe("non-regression: analytics and Strategic Memory", () => {
  const WINDOW = () => resolveWindow({ days: 30 } as never);
  const figures = (f: Fixture) =>
    t.run(async (ctx) => ({
      byRecipe: await summarizeByRecipe(ctx, PROJECT, WINDOW(), { now: 1_000_000_000_000 }),
      byRecipeAndPlatform: await summarizeByRecipe(ctx, PROJECT, WINDOW(), { platform: "instagram", now: 1_000_000_000_000 }),
      publications: await listPublicationReadings(ctx, PROJECT, WINDOW(), 50, {}),
      catalog: (await recipeCatalog(ctx, PROJECT, WINDOW())).recipes.map((r) => ({ recipeId: r.recipeId, name: r.name })),
      memory: await readStrategicMemory(ctx, { instanceId: PROJECT }),
      f: f.recipeA,
    }));

  it("returns the same figures with attributed and unattributed Publications, whether or not their Runs carry a manifest, and after a recipe deletion", async () => {
    const f = await seed();
    const before = await figures(f);
    // Sanity: the fixture is what the figures are about.
    expect(before.byRecipe.recipes.map((r) => r.recipeName).sort()).toEqual(["Recipe A", "Recipe B"]);
    expect(before.byRecipe.unattributed).toBe(1);

    // Every Run now carries a Production Manifest (what a run produced after #237 holds).
    await t.run(async (ctx) => {
      for (const run of await ctx.db.query("runs").collect()) if (run.production === undefined) await ctx.db.patch(run._id, { production: { manifest: MANIFEST, submitAttempts: 1 } });
    });
    expect(await figures(f)).toEqual(before);

    // Deleting a recipe leaves the figures read through the snapshots, and the Strategic Memory references, as they were.
    await t.run(async (ctx) => {
      for (const v of await ctx.db.query("productionRecipeVersions").collect()) if (v.recipeId === f.recipeB) await ctx.db.delete(v._id);
      await ctx.db.delete(f.recipeB);
    });
    const after = await figures(f);
    expect(after.byRecipe).toEqual(before.byRecipe);
    expect(after.byRecipeAndPlatform).toEqual(before.byRecipeAndPlatform);
    expect(after.publications).toEqual(before.publications);
    expect(after.memory).toEqual(before.memory);
    expect(after.memory).toMatchObject({ exists: true, references: { recipeIds: [f.recipeA], publicationIds: [f.produced.publicationId] } });
  });

  it("serves the same analytics through the Internal MCP before and after manifests are stored", async () => {
    const f = await seed();
    const read = async () => ({
      byRecipe: (await call(f.token, "get_analytics_summary", { groupBy: "recipe" })).data,
      memory: (await call(f.token, "get_strategic_memory")).data,
    });
    const before = await read();
    await t.run(async (ctx) => {
      for (const run of await ctx.db.query("runs").collect()) await ctx.db.patch(run._id, { production: { manifest: MANIFEST, submitAttempts: 1 } });
    });
    expect(await read()).toEqual(before);
  });
});
