import { insertInstance } from "./instance_fixture";
import { beforeEach, describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import schema from "../schema";
import { generateAgentToken } from "../internal_mcp/agent_token";
import { fixtureTemplate, useTemplateRegistry } from "./helpers/template_registry.helpers";
import type { Id } from "../_generated/dataModel";
import { api } from "../_generated/api";
import { SOURCE_TEMPLATE_ID } from "../source_agent";
import { insertStartingRecipe } from "./helpers/starting_recipe.helpers";

// ADR-087 (ticket #190): the Internal MCP's Creative Family tools, locked to the running Recipe Generation.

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
  "../sources.ts": () => import("../sources.js"),
};

const PROJECT_A = "project-a";
const PROJECT_B = "project-b";
const STRATEGIST = "example/strategist";
// The Source Agent's Template (the repository fixture, as the source@1.6.0 release declares it), which runs a Family Suggestion.
const SOURCE_AGENT = SOURCE_TEMPLATE_ID;
const TOOLS = ["list_mission_types", "list_sources", "list_generation_sources", "get_source", "get_production_recipe"];
const internalServer = (tools: string[]) => ({ name: "opengroow", transport: "streamable-http", url: "", internal: { tools } });

useTemplateRegistry(
  [PROJECT_A, PROJECT_B],
  [
    fixtureTemplate("example/retired", {
      schemaVersion: 3,
      missionTypes: [{ type: "render", kind: "creative", production: { server: "studio", produceTool: "render" } }],
    } as never),
    SOURCE_AGENT,
    fixtureTemplate(STRATEGIST, {
      schemaVersion: 4,
      mcpServers: [internalServer(TOOLS)],
      missionTypes: [
        { type: "make_image", label: "Make image", agentsMd: "a.md", publish: { kind: "image" }, kind: "creative" },
        { type: "note", label: "Note", agentsMd: "b.md" },
        { type: "make_video", label: "Video", kind: "creative", fields: [], production: { server: "video-mcp", produceTool: "produce_video", artifactOutputs: [{ kind: "video", path: "/structuredContent/url" }] } },
      ],
    } as never),
  ],
);

let t: ReturnType<typeof convexTest>;
beforeEach(() => {
  t = convexTest(schema, modules);
});

/** A Project with a Strategist Agent; `runKind` picks what its running Run is. */
async function seed(projectId: string, runKind: "standalone" | "mission" = "standalone") {
  const token = generateAgentToken(projectId, STRATEGIST);
  const runId = await t.run(async (ctx) => {
    const now = Date.now();
    await insertInstance(ctx, { jobId: `job-${projectId}`, status: "running", runtimeStatus: "linked", runtimeReady: true, createdAt: new Date().toISOString(), openclawId: projectId, updatedAt: new Date().toISOString(), userId: "test|owner" });
    await ctx.db.insert("projectAgents", { instanceId: projectId, templateId: STRATEGIST, status: "active", mcpServerKeys: ["opengroow"], config: { apiKey: token }, createdAt: now, updatedAt: now });
    const base = { ownerId: "owner", instanceId: projectId, templateId: STRATEGIST, agentName: "a", sessionKey: `s-${projectId}`, status: "running" as const, createdAt: now, updatedAt: now };
    if (runKind === "standalone") {
      const startingRecipe = await insertStartingRecipe(ctx, projectId, { templateId: STRATEGIST, missionType: "make_image" });
      return await ctx.db.insert("runs", { ...base, recipeGeneration: { sourceIds: [], tryCount: 1, startingRecipe } });
    }
    const missionId = await ctx.db.insert("missions", { ownerId: "owner", instanceId: projectId, templateId: STRATEGIST, type: "report", payload: {}, status: "doing", createdAt: now, updatedAt: now });
    return await ctx.db.insert("runs", { ...base, missionId });
  });
  return { token, runId };
}

/** Gives these Sources to the running generation, as `generateRecipe` pins them when it starts. */
const give = (runId: Id<"runs">, sourceIds: Id<"sources">[]) =>
  t.run(async (ctx) => {
    const run = (await ctx.db.get(runId))!;
    if (!("recipeGeneration" in run) || !run.recipeGeneration) throw new Error("not a generation");
    await ctx.db.patch(runId, { recipeGeneration: { ...run.recipeGeneration, sourceIds } });
  });

async function raw(token: string, name: string, args: unknown = {}) {
  return t.fetch("/internal-mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
}
/** The tool's parsed result, or its error text under `error`. */
async function call(token: string, name: string, args: unknown = {}) {
  const body = await (await raw(token, name, args)).json();
  const result = body.result;
  if (result.isError) return { error: result.content[0].text as string };
  return JSON.parse(result.content[0].text);
}

async function source(projectId: string, label: string, o: { status?: string; capturedAt?: number; replicationScore?: number; excluded?: boolean; familyId?: Id<"creativeFamilies"> } = {}) {
  const at = o.capturedAt ?? 1000;
  return t.run((ctx) =>
    ctx.db.insert("sources", {
      instanceId: projectId, ownerId: "owner", templateId: "example/source", sourceId: "post", label, family: "fam", status: (o.status ?? "ready") as never,
      origin: "https://example.com/p", capturedAt: at, createdAt: at, marketing: { summary: `about ${label}` }, analysis: { hook: `hook of ${label}` },
      ...(o.replicationScore !== undefined ? { scoring: { replicationScore: o.replicationScore } } : {}),
      ...(o.excluded ? { excluded: true } : {}),
    } as never),
  );
}

describe("generation tools are locked to a running Recipe Generation", () => {
  it("list_generation_sources is refused when the Agent runs a Mission, not a generation", async () => {
    const { token } = await seed(PROJECT_A, "mission");
    expect((await call(token, "list_generation_sources")).error).toMatch(/Recipe Generation/);
  });

  it("get_source is refused outside a generation", async () => {
    const { token } = await seed(PROJECT_A, "mission");
    const id = await source(PROJECT_A, "S");
    expect((await call(token, "get_source", { sourceId: id })).error).toMatch(/Recipe Generation/);
  });

  it("get_creative_family no longer exists", async () => {
    const { token } = await seed(PROJECT_A);
    const body = await (await raw(token, "get_creative_family")).json();
    expect(body.error ?? body.result?.isError).toBeTruthy();
  });

  it("list_sources is refused during a generation: the Agent reads only what it was given", async () => {
    const { token } = await seed(PROJECT_A);
    expect((await call(token, "list_sources")).error).toMatch(/list_generation_sources/);
  });
});

describe("list_generation_sources", () => {
  it("lists only the ready, non-excluded Sources given to the generation, as light rows", async () => {
    const { token, runId } = await seed(PROJECT_A);
    const keep = await source(PROJECT_A, "keep", { replicationScore: 0.7 });
    const processing = await source(PROJECT_A, "processing", { status: "processing" });
    const excluded = await source(PROJECT_A, "excluded", { excluded: true });
    await source(PROJECT_A, "not given");
    await give(runId, [keep, processing, excluded]);
    const out = await call(token, "list_generation_sources");
    expect(out.sources).toEqual([expect.objectContaining({ sourceId: keep, label: "keep" })]);
    expect(out.sources[0]).not.toHaveProperty("replicationScore");
    expect(JSON.stringify(out)).not.toContain("hook of keep");
  });

  it("carries each given Source's Performance as data", async () => {
    const { token, runId } = await seed(PROJECT_A);
    const measured = await source(PROJECT_A, "measured");
    await t.run((ctx) => ctx.db.patch(measured, { performance: { views: 40, shares: 2, shareRate: 0.05 } }));
    const unmeasured = await source(PROJECT_A, "unmeasured");
    await give(runId, [measured, unmeasured]);
    const out = await call(token, "list_generation_sources");
    expect(out.sources.find((s: { label: string }) => s.label === "measured").performance).toEqual({ views: 40, shares: 2, shareRate: 0.05 });
    expect(out.sources.find((s: { label: string }) => s.label === "unmeasured")).not.toHaveProperty("performance");
  });

  it("is empty for a generation started from an idea alone", async () => {
    const { token } = await seed(PROJECT_A);
    await source(PROJECT_A, "not given");
    expect((await call(token, "list_generation_sources")).sources).toEqual([]);
  });

  it("serves the newest first, ignores the retired score arguments, and paginates with a cursor", async () => {
    const { token, runId } = await seed(PROJECT_A);
    const given = [
      await source(PROJECT_A, "old-best", { capturedAt: 1000, replicationScore: 0.9 }),
      await source(PROJECT_A, "mid", { capturedAt: 2000, replicationScore: 0.5 }),
      await source(PROJECT_A, "new-worst", { capturedAt: 3000, replicationScore: 0.1 }),
    ];
    await give(runId, given);
    const labels = (o: { sources: { label: string }[] }) => o.sources.map((s) => s.label);
    expect(labels(await call(token, "list_generation_sources"))).toEqual(["new-worst", "mid", "old-best"]);
    // An Agent installed before ADR-101 may still send them: they change nothing.
    expect(labels(await call(token, "list_generation_sources", { sort: "score", minReplicationScore: 0.5 }))).toEqual(["new-worst", "mid", "old-best"]);
    const first = await call(token, "list_generation_sources", { limit: 2 });
    expect(labels(first)).toEqual(["new-worst", "mid"]);
    expect(first.nextCursor).toBeTypeOf("string");
    const second = await call(token, "list_generation_sources", { limit: 2, cursor: first.nextCursor });
    expect(labels(second)).toEqual(["old-best"]);
    expect(second.nextCursor).toBeUndefined();
  });

  it("caps the page size at 25 and defaults to 10", async () => {
    const { token, runId } = await seed(PROJECT_A);
    const given: Id<"sources">[] = [];
    for (let i = 0; i < 25; i++) given.push(await source(PROJECT_A, `s${i}`, { capturedAt: 1000 + i }));
    await give(runId, given);
    expect((await call(token, "list_generation_sources", { limit: 100 })).sources).toHaveLength(25);
    expect((await call(token, "list_generation_sources")).sources).toHaveLength(10);
  });
});

describe("get_source", () => {
  it("returns a Source given to the generation in full", async () => {
    const { token, runId } = await seed(PROJECT_A);
    const id = await source(PROJECT_A, "full", { replicationScore: 0.8 });
    await give(runId, [id]);
    const out = await call(token, "get_source", { sourceId: id });
    expect(out).toMatchObject({ sourceId: id, label: "full", analysis: { hook: "hook of full" }, marketing: { summary: "about full" } });
    expect(out).not.toHaveProperty("scoring");
  });

  it("returns the marketing representation the owner corrected (ADR-101)", async () => {
    const { token, runId } = await seed(PROJECT_A);
    const id = await source(PROJECT_A, "corrected");
    await t.run((ctx) => ctx.db.patch(id, { ownerId: "test|owner" }));
    await t.withIdentity({ tokenIdentifier: "test|owner" }).mutation(api.sources.correctMarketing, { sourceId: id, field: "topics", value: ["Letters"] });
    await give(runId, [id]);
    expect((await call(token, "get_source", { sourceId: id })).marketing).toEqual({ summary: "about corrected", topics: ["letters"] });
  });

  it("refuses a Source that was not given, not ready, excluded, or of another Project, with a readable reason", async () => {
    const { token, runId } = await seed(PROJECT_A);
    const notGiven = await source(PROJECT_A, "x");
    const unready = await source(PROJECT_A, "y", { status: "processing" });
    const excluded = await source(PROJECT_A, "z", { excluded: true });
    await give(runId, [unready, excluded]);
    await seed(PROJECT_B);
    const foreign = await source(PROJECT_B, "w");
    for (const id of [notGiven, unready, excluded, foreign, "nope"]) {
      expect((await call(token, "get_source", { sourceId: id })).error).toMatch(/given to this generation/);
    }
  });
});

describe("during a Family Suggestion (ADR-103)", () => {
  /** Makes the Agent's running Standalone Run a Family Suggestion pinned on these Sources. */
  const suggestion = (runId: Id<"runs">, sourceIds: Id<"sources">[]) =>
    t.run(async (ctx) => {
      const run = (await ctx.db.get(runId))!;
      await ctx.db.delete(runId);
      const { _id, _creationTime, recipeGeneration, ...rest } = run as typeof run & { recipeGeneration?: unknown };
      return await ctx.db.insert("runs", { ...rest, familySuggestion: { sourceIds, tryCount: 1 } } as never);
    });

  it("list_generation_sources serves exactly the pinned Sources, with their content patterns and reproducible elements", async () => {
    const { token, runId } = await seed(PROJECT_A);
    const pinned = await source(PROJECT_A, "pinned");
    await t.run((ctx) => ctx.db.patch(pinned, { marketing: { summary: "about pinned", contentPatterns: ["before and after"], reproducibleElements: ["split screen"] } }));
    const other = await source(PROJECT_A, "other");
    await source(PROJECT_A, "not pinned");
    await suggestion(runId, [pinned, other]);
    const out = await call(token, "list_generation_sources");
    expect(out.total).toBe(2);
    expect(out.sources.map((s: { label: string }) => s.label).sort()).toEqual(["other", "pinned"]);
    expect(out.sources.find((s: { label: string }) => s.label === "pinned")).toMatchObject({ contentPatterns: ["before and after"], reproducibleElements: ["split screen"] });
    expect(out.sources.find((s: { label: string }) => s.label === "other")).not.toHaveProperty("contentPatterns");
  });

  it("get_source reads a pinned Source and refuses any other", async () => {
    const { token, runId } = await seed(PROJECT_A);
    const pinned = await source(PROJECT_A, "pinned");
    const notPinned = await source(PROJECT_A, "not pinned");
    await suggestion(runId, [pinned]);
    expect(await call(token, "get_source", { sourceId: pinned })).toMatchObject({ sourceId: pinned, label: "pinned" });
    expect((await call(token, "get_source", { sourceId: notPinned })).error).toMatch(/not readable/);
  });

  it("list_sources is refused: the Agent reads only its batch", async () => {
    const { token, runId } = await seed(PROJECT_A);
    await suggestion(runId, []);
    expect((await call(token, "list_sources")).error).toMatch(/list_generation_sources/);
  });

  it("the Source Agent, whose Template declares only the two Source tools, reads its batch", async () => {
    const token = generateAgentToken(PROJECT_A, SOURCE_AGENT);
    const pinned = await source(PROJECT_A, "pinned");
    const notPinned = await source(PROJECT_A, "not pinned");
    await t.run(async (ctx) => {
      const now = Date.now();
      await insertInstance(ctx, { jobId: "job-src", status: "running", runtimeStatus: "linked", runtimeReady: true, createdAt: new Date().toISOString(), openclawId: PROJECT_A, updatedAt: new Date().toISOString(), userId: "test|owner" });
      await ctx.db.insert("projectAgents", { instanceId: PROJECT_A, templateId: SOURCE_AGENT, status: "active", mcpServerKeys: ["opengroow"], config: { apiKey: token }, createdAt: now, updatedAt: now });
      await ctx.db.insert("runs", { ownerId: "owner", instanceId: PROJECT_A, templateId: SOURCE_AGENT, agentName: "source", sessionKey: "s-src", status: "running", createdAt: now, updatedAt: now, familySuggestion: { sourceIds: [pinned], tryCount: 1 } } as never);
    });
    const out = await call(token, "list_generation_sources");
    expect(out.sources.map((s: { label: string }) => s.label)).toEqual(["pinned"]);
    expect(await call(token, "get_source", { sourceId: pinned })).toMatchObject({ sourceId: pinned, label: "pinned" });
    expect((await call(token, "get_source", { sourceId: notPinned })).error).toMatch(/not readable/);
  });

  it("the Source tools still refuse outside a Standalone Run", async () => {
    const { token } = await seed(PROJECT_A, "mission");
    const id = await source(PROJECT_A, "S");
    expect((await call(token, "list_generation_sources")).error).toMatch(/Family Suggestion/);
    expect((await call(token, "get_source", { sourceId: id })).error).toMatch(/Family Suggestion/);
  });
});

describe("get_production_recipe", () => {
  it("returns a recipe with its target and latest version, and refuses another Project's", async () => {
    const { token } = await seed(PROJECT_A);
    const recipeId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("productionRecipes", { instanceId: PROJECT_A, templateId: STRATEGIST, missionType: "make_image", name: "R", description: "d" });
      await ctx.db.insert("productionRecipeVersions", { instanceId: PROJECT_A, recipeId: id, version: 1, instructions: "old", constraints: [], createdAt: 1 });
      await ctx.db.insert("productionRecipeVersions", { instanceId: PROJECT_A, recipeId: id, version: 2, instructions: "new", prompt: "p", constraints: ["c"], createdAt: 2 });
      return id;
    });
    const out = await call(token, "get_production_recipe", { recipeId });
    expect(out).toMatchObject({ recipeId, name: "R", templateId: STRATEGIST, missionType: "make_image", latestVersion: { version: 2, instructions: "new", prompt: "p", constraints: ["c"] } });
    expect(out).not.toHaveProperty("creativeFamily");
    await seed(PROJECT_B);
    const foreign = await t.run((ctx) => ctx.db.insert("productionRecipes", { instanceId: PROJECT_B, templateId: STRATEGIST, missionType: "make_image", name: "F", description: "d" }));
    expect((await call(token, "get_production_recipe", { recipeId: foreign })).error).toMatch(/not found/);
  });
});

describe("native input schema for Recipe Generation", () => {
  const input = { type: "object", properties: { scenes: { $ref: "#/$defs/scenes" } }, $defs: { scenes: { type: "array" } } };
  const target = { templateId: STRATEGIST, missionType: "make_video" };

  it("omits a retired Template from both the catalogue and a targeted lookup", async () => {
    const { token } = await seed(PROJECT_A);
    await t.run((ctx) => ctx.db.insert("projectAgents", {
      instanceId: PROJECT_A, templateId: "example/retired", status: "active", mcpServerKeys: [], createdAt: 0, updatedAt: 0,
    }));
    expect(await call(token, "list_mission_types")).not.toContainEqual(expect.objectContaining({ templateId: "example/retired" }));
    expect(await call(token, "list_mission_types", { templateId: "example/retired", missionType: "render" })).toEqual([]);
  });

  it("exposes the selected tool's effective input schema, scoped to the calling Project", async () => {
    const { token } = await seed(PROJECT_A);
    const other = await seed(PROJECT_B);
    await t.run((ctx) => ctx.db.insert("mcpToolSchemas", {
      instanceId: PROJECT_A, templateId: STRATEGIST, server: "video-mcp", tool: "produce_video", inputOrigin: "override", nativeFingerprint: "original", fingerprint: "overridden", fetchedAt: 5,
      nativeInputSchemaJson: "{}", effectiveInputSchemaJson: JSON.stringify(input),
    }));
    expect(await call(token, "list_mission_types", target)).toMatchObject([{ type: "make_video", production: { inputSchema: input } }]);
    expect(await call(other.token, "list_mission_types", target)).toMatchObject([{ type: "make_video", production: { inputSchema: null } }]);
    expect(await call(token, "list_mission_types", { ...target, missionType: "make_image" })).toEqual([expect.not.objectContaining({ production: expect.anything() })]);
  });

  it("returns the Technical Recipe of a recipe's latest version", async () => {
    const { token } = await seed(PROJECT_A);
    const recipeId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("productionRecipes", { instanceId: PROJECT_A, templateId: STRATEGIST, missionType: "make_video", name: "Reel", description: "" });
      await ctx.db.insert("productionRecipeVersions", { instanceId: PROJECT_A, recipeId: id, version: 1, technicalRecipe: { scenes: [] }, instructions: "Be calm", constraints: [], createdAt: 1 });
      return id;
    });
    expect((await call(token, "get_production_recipe", { recipeId })).latestVersion).toMatchObject({ technicalRecipe: { scenes: [] }, instructions: "Be calm" });
  });

  it("returns the Starting Recipe of the running generation at its pinned version, even after a newer version was saved (ADR-104)", async () => {
    const { token, runId } = await seed(PROJECT_A);
    const run = await t.run((ctx) => ctx.db.get(runId));
    const { recipeId } = (run as { recipeGeneration: { startingRecipe: { recipeId: Id<"productionRecipes"> } } }).recipeGeneration.startingRecipe;
    await t.run((ctx) => ctx.db.insert("productionRecipeVersions", { instanceId: PROJECT_A, recipeId, version: 2, instructions: "Newer", constraints: [], createdAt: 2 }));
    const out = await call(token, "get_production_recipe", { recipeId });
    expect(out).toMatchObject({ recipeId, startingVersion: { version: 1, instructions: "Keep it calm." } });
    expect(out).not.toHaveProperty("latestVersion");
  });
});
