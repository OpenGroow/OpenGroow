import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import type { Id } from "../_generated/dataModel";
import { insertInstance } from "./instance_fixture";
import { fixtureTemplate, installTemplateRegistry } from "./helpers/template_registry.helpers";
import { FAKE_MCP_URL, stubProductionMcp } from "./helpers/fake_production_mcp.helpers";
import { buildRecipeGenerationRunFile } from "../recipe_generation_run_file";

// Recipe Generation V2 (ADR-092, #244): a proposal carries a complete Technical Recipe, validated by the production MCP in
// the action that persists it, with the three-try loop; a change request proposes the next Version and never modifies one.

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../instances.ts": () => import("../instances.js"),
  "../jobs.ts": () => import("../jobs.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../runs.ts": () => import("../runs.js"),
  "../recipe_generation.ts": () => import("../recipe_generation.js"),
  "../recipe_generation_node.ts": () => import("../recipe_generation_node.js"),
  "../production_recipes.ts": () => import("../production_recipes.js"),
  "../recipe_validation.ts": () => import("../recipe_validation.js"),
  "../recipe_validation_node.ts": () => import("../recipe_validation_node.js"),
  "../schedules.ts": () => import("../schedules.js"),
  "../bundled_recipes.ts": () => import("../bundled_recipes.js"),
  "../content_planning_jobs.ts": () => import("../content_planning_jobs.js"),
  "../strategic_review_jobs.ts": () => import("../strategic_review_jobs.js"),
  "../source_jobs.ts": () => import("../source_jobs.js"),
  "../score_jobs.ts": () => import("../score_jobs.js"),
  "../commands_node.ts": () => import("../commands_node.js"),
};

const INSTANCE = "instance-rg2";
const STRATEGIST = "@example/strategist";
const VIDEO = "@example/video";
const TYPE = "create_letter_video";
const OWNER = { name: "Owner", email: "o@example.com", tokenIdentifier: "test|owner-rg2", subject: "owner-rg2" };
const SUCCESS = { status: "success" as const, summary: "Recipe Generation result received" };
const TOOLS = ["get_brand_core", "list_generation_sources", "get_source", "list_production_recipes", "get_production_recipe", "list_mission_types", "get_recipe_schema"];
const GOOD = { scenes: [{ layout: "full" }] };

const templates = () => [
  fixtureTemplate(STRATEGIST, { mcpServers: [{ name: "opengroow", transport: "streamable-http", url: "", internal: { tools: TOOLS } }] } as never),
  fixtureTemplate(VIDEO, {
    mcpServers: [{ name: "video-mcp", transport: "streamable-http", url: FAKE_MCP_URL }],
    missionTypes: [
      { type: TYPE, label: "Video", kind: "creative", fields: [], production: { server: "video-mcp", produceTool: "produce_video" } },
      { type: "plain_post", label: "Post", kind: "creative", fields: [] },
    ],
  } as never),
];

type T = ReturnType<typeof convexTest>;
let t: T;
let restore: () => void;
const owner = () => t.withIdentity(OWNER);

beforeEach(async () => {
  vi.useFakeTimers();
  restore = installTemplateRegistry([INSTANCE], templates());
  t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    const now = new Date().toISOString();
    await insertInstance(ctx, { jobId: "job-rg2", status: "running", runtimeStatus: "linked", runtimeReady: true, createdAt: now, openclawId: INSTANCE, updatedAt: now, userId: OWNER.subject });
    const ms = Date.now();
    await ctx.db.insert("projectAgents", {
      instanceId: INSTANCE, templateId: VIDEO, status: "active", workspaceKey: "ws-video", openclawAgentName: "video",
      mcpServerKeys: [], config: { apiKey: "project-key" }, createdAt: ms, updatedAt: ms,
    });
  });
  await t.mutation(internal.project_agents.upsert, { instanceId: INSTANCE, templateId: STRATEGIST, status: "active", workspaceKey: "ws", openclawAgentName: "strategist" });
});
afterEach(() => {
  vi.useRealTimers();
  restore();
  vi.unstubAllGlobals();
});

const runs = () => t.run((ctx) => ctx.db.query("runs").collect());
const getRun = (id: Id<"runs">) => t.run((ctx) => ctx.db.get(id));
const running = (runId: Id<"runs">) => t.run((ctx) => ctx.db.patch(runId, { status: "running" }));
const persist = (runId: Id<"runs">, envelope: unknown) => t.action(internal.recipe_generation_node.persistProposal, { runId, result: SUCCESS, envelope });
const proposal = (overrides: Record<string, unknown> = {}) => ({
  kind: "proposal", name: "Example video", description: "d", templateId: VIDEO, missionType: TYPE,
  technicalRecipe: GOOD, instructions: "Write a calm hook", constraints: ["short"], sourceIds: [], rationale: "because", ...overrides,
});
async function started(args: { idea?: string; baseRecipeId?: Id<"productionRecipes"> } = { idea: "A calm reaction" }) {
  const { runId } = await owner().mutation(api.recipe_generation.generateRecipe, { instanceId: INSTANCE, ...args });
  await running(runId);
  return runId;
}
const versionsOf = (recipeId: Id<"productionRecipes">) => t.run((ctx) => ctx.db.query("productionRecipeVersions").collect().then((rows) => rows.filter((r) => r.recipeId === recipeId)));
const recipes = () => t.run((ctx) => ctx.db.query("productionRecipes").collect());

describe("a proposal with a Technical Recipe", () => {
  it("is validated by the production MCP with the Project key, then stored for review and never saved automatically", async () => {
    const fake = stubProductionMcp();
    const runId = await started();
    await persist(runId, proposal());
    expect(fake.calls.filter((c) => c.tool === "validate_recipe")).toEqual([{ tool: "validate_recipe", args: { recipe: GOOD }, authorization: "Bearer project-key" }]);
    expect(await getRun(runId)).toMatchObject({ status: "completed", recipeProposal: { proposal: { technicalRecipe: GOOD, instructions: "Write a calm hook" } } });
    expect(await recipes()).toEqual([]);
  });

  it("is retried with the MCP's reasons when refused, up to three tries, then ends with nothing stored", async () => {
    stubProductionMcp();
    const first = await started();
    await persist(first, proposal({ technicalRecipe: { layouts: [] } }));
    expect(await getRun(first)).toMatchObject({ status: "failed", errorMessage: expect.stringContaining("recipe.scenes") });
    const second = (await runs()).find((r) => r._id !== first)!;
    expect(second).toMatchObject({ status: "pending", recipeGeneration: { tryCount: 2, feedback: expect.stringContaining("recipe.scenes") } });
    await running(second._id);
    await persist(second._id, proposal({ technicalRecipe: {} }));
    const third = (await runs()).find((r) => r._id !== first && r._id !== second._id)!;
    expect(third).toMatchObject({ recipeGeneration: { tryCount: 3 } });
    await running(third._id);
    await persist(third._id, proposal({ technicalRecipe: {} }));
    expect(await runs()).toHaveLength(3);
    expect(await getRun(third._id)).toMatchObject({ status: "failed" });
    expect(await recipes()).toEqual([]);
  });

  it("is retried with the key problem as its reason when the Technical Recipe holds a key Convex cannot store, the MCP never called", async () => {
    const fake = stubProductionMcp();
    const first = await started();
    const keyProblem = 'technicalRecipe /scenes/0/_x: key "_x" cannot be stored by Convex (MVP limitation: a key must not be empty, start with "$" or "_", or hold a character outside printable ASCII)';
    await t.action(internal.recipe_generation_node.persistProposal, { runId: first, result: SUCCESS, envelope: proposal({ technicalRecipe: undefined }), keyProblem });
    expect(fake.calls.filter((c) => c.tool === "validate_recipe")).toHaveLength(0);
    expect(await getRun(first)).toMatchObject({ status: "failed", errorMessage: expect.stringContaining("cannot be stored by Convex") });
    expect((await runs()).find((r) => r._id !== first)).toMatchObject({ status: "pending", recipeGeneration: { tryCount: 2, feedback: expect.stringContaining('"_x"') } });
  });

  it("is accepted on a retry once the Technical Recipe is valid", async () => {
    stubProductionMcp();
    const first = await started();
    await persist(first, proposal({ technicalRecipe: {} }));
    const second = (await runs()).find((r) => r._id !== first)!;
    await running(second._id);
    await persist(second._id, proposal());
    expect(await getRun(second._id)).toMatchObject({ status: "completed", recipeProposal: { proposal: { technicalRecipe: GOOD } } });
  });

  it("ends the generation without a retry when the production server cannot be reached", async () => {
    stubProductionMcp({ unreachable: true });
    const runId = await started();
    await persist(runId, proposal());
    expect(await getRun(runId)).toMatchObject({ status: "failed", errorMessage: expect.stringContaining("validation_unavailable") });
    expect(await runs()).toHaveLength(1);
  });

  it("is refused without a Technical Recipe for a Mission type produced through an MCP", async () => {
    const fake = stubProductionMcp();
    const runId = await started();
    await persist(runId, proposal({ technicalRecipe: undefined }));
    expect(fake.calls).toEqual([]);
    expect(await getRun(runId)).toMatchObject({ status: "failed", errorMessage: expect.stringContaining("technicalRecipe: required") });
  });

  it("is refused for a Mission type with no production server", async () => {
    const fake = stubProductionMcp();
    const runId = await started();
    await persist(runId, proposal({ missionType: "plain_post" }));
    expect(fake.calls).toEqual([]);
    expect(await getRun(runId)).toMatchObject({ status: "failed", errorMessage: expect.stringContaining("takes no Technical Recipe") });
  });
});

describe("the Recipe Schema tool", () => {
  it("is among the tools a generation needs", async () => {
    restore();
    restore = installTemplateRegistry([INSTANCE], [
      fixtureTemplate(STRATEGIST, { mcpServers: [{ name: "opengroow", transport: "streamable-http", url: "", internal: { tools: TOOLS.filter((x) => x !== "get_recipe_schema") } }] } as never),
    ]);
    await expect(owner().mutation(api.recipe_generation.generateRecipe, { instanceId: INSTANCE, idea: "x" })).rejects.toThrow(/declares the tools/);
  });

  it("is served from the cache the generation warms from the production server", async () => {
    const fake = stubProductionMcp();
    await owner().mutation(api.recipe_generation.generateRecipe, { instanceId: INSTANCE, idea: "x" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(fake.calls.map((c) => c.tool)).toContain("get_recipe_schema");
    const cached = await t.run((ctx) => ctx.db.query("recipeSchemaCache").collect());
    expect(cached).toHaveLength(1);
  });
});

describe("changing an existing recipe", () => {
  async function recipeWithVersion() {
    stubProductionMcp();
    const { recipeId } = await owner().mutation(api.production_recipes.create, {
      instanceId: INSTANCE, templateId: VIDEO, missionType: TYPE, name: "Reel", description: "", instructions: "Be calm.", constraints: [],
    });
    await owner().action(api.recipe_validation_node.saveVersion, { instanceId: INSTANCE, recipeId, technicalRecipe: GOOD, instructions: "Be calm.", constraints: [] });
    return recipeId;
  }

  it("proposes the next Version from the change request and modifies no existing Version", async () => {
    const recipeId = await recipeWithVersion();
    const before = await versionsOf(recipeId);
    const runId = await started({ idea: "Make it shorter", baseRecipeId: recipeId });
    expect(await getRun(runId)).toMatchObject({ recipeGeneration: { idea: "Make it shorter", baseRecipeId: recipeId, sourceIds: [] } });
    await persist(runId, proposal({ technicalRecipe: { scenes: [] }, instructions: "Be calm, shorter." }));
    expect(await getRun(runId)).toMatchObject({ status: "completed", recipeProposal: { proposal: { baseRecipeId: recipeId, instructions: "Be calm, shorter." } } });
    expect(await versionsOf(recipeId)).toEqual(before);
  });

  it("saves the accepted change as the next Version, history kept", async () => {
    const recipeId = await recipeWithVersion();
    const before = await versionsOf(recipeId);
    const next = await owner().action(api.recipe_validation_node.saveVersion, { instanceId: INSTANCE, recipeId, technicalRecipe: { scenes: [] }, instructions: "Shorter", constraints: [] });
    expect(next).toMatchObject({ ok: true, version: before.length + 1 });
    expect(await versionsOf(recipeId)).toEqual([...before, expect.objectContaining({ instructions: "Shorter" })]);
  });

  it("refuses to change a recipe of another Project, a Bundled one, or with no change request", async () => {
    const recipeId = await recipeWithVersion();
    await expect(owner().mutation(api.recipe_generation.generateRecipe, { instanceId: INSTANCE, baseRecipeId: recipeId })).rejects.toThrow(/Describe the change/);
    await t.run((ctx) => ctx.db.patch(recipeId, { bundledId: "b1" }));
    await expect(owner().mutation(api.recipe_generation.generateRecipe, { instanceId: INSTANCE, idea: "x", baseRecipeId: recipeId })).rejects.toThrow(/Bundled/);
  });

  it("fails a proposal that retargets the recipe it changes", async () => {
    const recipeId = await recipeWithVersion();
    const runId = await started({ idea: "Change", baseRecipeId: recipeId });
    await persist(runId, proposal({ missionType: "plain_post", technicalRecipe: undefined }));
    expect(await getRun(runId)).toMatchObject({ status: "failed", errorMessage: expect.stringContaining("keeps its target") });
  });
});

describe("saving a proposal as a new recipe", () => {
  it("validates first, then creates the recipe, version 1 and its accepted record together, tied to the proposal", async () => {
    stubProductionMcp();
    const runId = await started();
    await persist(runId, proposal());
    const saved = await owner().action(api.recipe_generation_node.createFromProposal, {
      instanceId: INSTANCE, proposalRunId: runId, templateId: VIDEO, missionType: TYPE, name: "Example video", description: "d",
      technicalRecipe: GOOD, instructions: "Write a calm hook", constraints: ["short"],
    });
    expect(saved).toMatchObject({ ok: true, version: 1 });
    const [recipe] = await recipes();
    expect(await versionsOf(recipe!._id)).toMatchObject([{ version: 1, technicalRecipe: GOOD }]);
    expect(await t.run((ctx) => ctx.db.query("recipeVersionValidations").collect())).toMatchObject([{ recipeId: recipe!._id, status: "accepted" }]);
    expect(await getRun(runId)).toMatchObject({ recipeId: recipe!._id });
  });

  it("creates nothing when the Technical Recipe holds a key Convex cannot store, and never calls the production server", async () => {
    const fake = stubProductionMcp();
    const runId = await started();
    await persist(runId, proposal());
    const validated = fake.calls.filter((c) => c.tool === "validate_recipe").length;
    const saved = await owner().action(api.recipe_generation_node.createFromProposal, {
      instanceId: INSTANCE, proposalRunId: runId, templateId: VIDEO, missionType: TYPE, name: "Example video", description: "d",
      technicalRecipe: { scenes: [{ _meta: {} }] }, instructions: "x", constraints: [],
    });
    expect(saved).toMatchObject({ ok: false, kind: "rejected", message: expect.stringContaining('technicalRecipe /scenes/0/_meta: key "_meta" cannot be stored by Convex') });
    expect(fake.calls.filter((c) => c.tool === "validate_recipe")).toHaveLength(validated);
    expect(await recipes()).toEqual([]);
  });

  it("creates nothing when the production server refuses an edited Technical Recipe", async () => {
    stubProductionMcp();
    const runId = await started();
    await persist(runId, proposal());
    const saved = await owner().action(api.recipe_generation_node.createFromProposal, {
      instanceId: INSTANCE, proposalRunId: runId, templateId: VIDEO, missionType: TYPE, name: "Example video", description: "d",
      technicalRecipe: {}, instructions: "x", constraints: [],
    });
    expect(saved).toMatchObject({ ok: false, kind: "rejected" });
    expect(await recipes()).toEqual([]);
  });
});

describe("the generation rules", () => {
  const file = buildRecipeGenerationRunFile({ sourceCount: 0 });
  it("say technical fields belong in the Technical Recipe only, read from the Recipe Schema", () => {
    expect(file).toContain("get_recipe_schema");
    expect(file).toContain("belong in `technicalRecipe` and nowhere else");
    expect(file).not.toContain("Never set technical or schema fields in the prompt");
  });
  it("tell a change request to return the complete recipe and keep its target", () => {
    expect(buildRecipeGenerationRunFile({ sourceCount: 0, idea: "Shorter", baseRecipeId: "rec-1" })).toMatch(/COMPLETE recipe[\s\S]*Shorter/);
  });
});
