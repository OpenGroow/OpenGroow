import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import type { Id } from "../_generated/dataModel";
import { stubFakeMcp } from "./helpers/fake_mcp_server.helpers";
import { insertInstance } from "./instance_fixture";
import { fixtureTemplate, installTemplateRegistry, recipeAgentTemplate } from "./helpers/template_registry.helpers";
import { insertCustomRecipe } from "./helpers/starting_recipe.helpers";
import { RECIPE_AGENT_TEMPLATE_ID } from "../recipe_agent";
import { buildRecipeGenerationRunFile } from "../recipe_generation_run_file";

// ADR-104 (#398): a Recipe Generation adapts a Starting Recipe pinned at its version. The Agent returns Technical
// Recipe changes; OpenGroow applies them to the pinned version and validates the complete recipe.

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../instances.ts": () => import("../instances.js"),
  "../jobs.ts": () => import("../jobs.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../runs.ts": () => import("../runs.js"),
  "../recipe_generation.ts": () => import("../recipe_generation.js"),
  "../recipe_generation_node.ts": () => import("../recipe_generation_node.js"),
  "../production_recipes.ts": () => import("../production_recipes.js"),
  "../production_recipe_details.ts": () => import("../production_recipe_details.js"),
  "../mcp_tool_schemas.ts": () => import("../mcp_tool_schemas.js"),
  "../mcp_tool_refresh.ts": () => import("../mcp_tool_refresh.js"),
  "../project_templates.ts": () => import("../project_templates.js"),
  "../recipe_save.ts": () => import("../recipe_save.js"),
  "../recipe_modification.ts": () => import("../recipe_modification.js"),
  "../recipe_save_node.ts": () => import("../recipe_save_node.js"),
  "../schedules.ts": () => import("../schedules.js"),
  "../bundled_recipes.ts": () => import("../bundled_recipes.js"),
  "../content_planning_jobs.ts": () => import("../content_planning_jobs.js"),
  "../strategic_review_jobs.ts": () => import("../strategic_review_jobs.js"),
  "../source_jobs.ts": () => import("../source_jobs.js"),
  "../commands_node.ts": () => import("../commands_node.js"),
};

const INSTANCE = "instance-rg2";
const VIDEO = "@example/video";
const TYPE = "create_letter_video";
const OWNER = { name: "Owner", email: "o@example.com", tokenIdentifier: "test|owner-rg2", subject: "owner-rg2" };
const SUCCESS = { status: "success" as const, summary: "Recipe Generation result received" };
const GOOD = { scenes: [{ layout: "full" }], style: { tone: "calm" } };
// The production tool's input schema: `style` takes no other key than `tone`; a scene takes any key.
const TOOL_SCHEMA = {
  type: "object",
  properties: { scenes: { type: "array" }, style: { type: "object", properties: { tone: { type: "string" } }, additionalProperties: false } },
  required: ["scenes"],
};

const templates = () => [
  recipeAgentTemplate(),
  fixtureTemplate(VIDEO, {
    schemaVersion: 4,
    mcpServers: [{ name: "video-mcp", transport: "streamable-http", url: "https://example.com/mcp" }],
    missionTypes: [
      { type: TYPE, label: "Video", kind: "creative", fields: [], production: { server: "video-mcp", produceTool: "produce_video", artifactOutputs: [{ kind: "video", path: "/structuredContent/url" }] } },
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
  // A refusal is confirmed on a freshly read schema (ADR-110): the service lists the same tool.
  stubFakeMcp(() => ({ result: { tools: [{ name: "produce_video", inputSchema: TOOL_SCHEMA }] } }));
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
  await t.mutation(internal.mcp_tool_schemas.recordDiscovery, {
    instanceId: INSTANCE, templateId: VIDEO, discovered: [{ server: "video-mcp", tools: [{ name: "produce_video", inputSchemaJson: JSON.stringify(TOOL_SCHEMA) }] }],
  });
  await t.mutation(internal.project_agents.upsert, { instanceId: INSTANCE, templateId: RECIPE_AGENT_TEMPLATE_ID, status: "active", workspaceKey: "ws", openclawAgentName: "recipe" });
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
const versionsOf = (recipeId: Id<"productionRecipes">) => t.run((ctx) => ctx.db.query("productionRecipeVersions").collect().then((rows) => rows.filter((r) => r.recipeId === recipeId)));
const recipes = () => t.run((ctx) => ctx.db.query("productionRecipes").collect());
const nextTry = async (first: Id<"runs">) => (await runs()).find((r) => r._id !== first);

/** A Custom Recipe for the video type: version 1 holds no Technical Recipe, version 2 holds GOOD. */
async function customRecipe(technicalRecipe: Record<string, unknown> = GOOD) {
  const recipeId = await t.run((ctx) =>
    insertCustomRecipe(ctx, INSTANCE, { templateId: VIDEO, missionType: TYPE, name: "Letter video", description: "A letter read aloud", instructions: "Be calm.", constraints: ["No brand names"] }),
  );
  await owner().action(api.recipe_save_node.saveVersion, { instanceId: INSTANCE, recipeId, technicalRecipe, instructions: "Be calm.", constraints: ["No brand names"] });
  return recipeId;
}

/** A Bundled Recipe for the video type, with one version. */
const bundledRecipe = () =>
  t.run(async (ctx) => {
    const recipeId = await ctx.db.insert("productionRecipes", { instanceId: INSTANCE, templateId: VIDEO, missionType: TYPE, name: "Bundled video", description: "From the Template", bundledId: "letter" });
    await ctx.db.insert("productionRecipeVersions", { instanceId: INSTANCE, recipeId, version: 1, technicalRecipe: GOOD, instructions: "Be warm.", constraints: [], createdAt: Date.now() });
    return recipeId;
  });

/** The Agent's answer: the Starting Recipe's editorial fields with a new name, plus `overrides`. */
const proposal = (overrides: Record<string, unknown> = {}) => ({
  kind: "proposal", name: "Postcard video", description: "A letter read aloud", technicalRecipeChanges: { "/style/tone": "bold" },
  instructions: "Be calm.", constraints: ["No brand names"], sourceIds: [], rationale: "because", ...overrides,
});

async function adapting(recipeId: Id<"productionRecipes">, idea = "A postcard instead of a letter") {
  const { runId } = await owner().mutation(api.recipe_generation.generateRecipe, { instanceId: INSTANCE, idea, adaptFromRecipeId: recipeId });
  await running(runId);
  return runId;
}

describe("starting an adaptation", () => {
  it("pins a Custom Recipe as the Starting Recipe with its exact latest version", async () => {
    const recipeId = await customRecipe();
    const [, latest] = await versionsOf(recipeId);
    const runId = await adapting(recipeId);
    expect((await getRun(runId))!).toMatchObject({ recipeGeneration: { startingRecipe: { recipeId, versionId: latest!._id, version: 2, use: "adapt" } } });
  });

  it("pins a Bundled Recipe as well", async () => {
    const recipeId = await bundledRecipe();
    const runId = await adapting(recipeId);
    expect(await getRun(runId)).toMatchObject({ recipeGeneration: { startingRecipe: { recipeId, version: 1, use: "adapt" } } });
  });

  it("refuses a start with no Starting Recipe", async () => {
    await expect(owner().mutation(api.recipe_generation.generateRecipe, { instanceId: INSTANCE, idea: "Anything" })).rejects.toThrow(/Starting Recipe/);
    expect(await runs()).toEqual([]);
  });

  it("refuses a start that both adapts and modifies", async () => {
    const recipeId = await customRecipe();
    await expect(owner().mutation(api.recipe_generation.generateRecipe, { instanceId: INSTANCE, idea: "x", adaptFromRecipeId: recipeId, modifyRecipeId: recipeId })).rejects.toThrow(/one Starting Recipe/);
  });

  it("refuses an adaptation with no idea and no Source", async () => {
    const recipeId = await customRecipe();
    await expect(owner().mutation(api.recipe_generation.generateRecipe, { instanceId: INSTANCE, adaptFromRecipeId: recipeId })).rejects.toThrow(/an idea, a Source or a Creative Family/);
  });
});

describe("the changes of an adaptation", () => {
  it("are applied to the pinned version and stored as a complete proposal with the Starting Recipe's target, nothing saved", async () => {
    const recipeId = await customRecipe();
    const runId = await adapting(recipeId);
    await persist(runId, proposal({ technicalRecipeChanges: { "/style/tone": "bold", "/scenes/0/transition": "fade" } }));
    expect(await getRun(runId)).toMatchObject({
      status: "completed",
      recipeProposal: {
        proposal: {
          name: "Postcard video", templateId: VIDEO, missionType: TYPE,
          technicalRecipe: { scenes: [{ layout: "full", transition: "fade" }], style: { tone: "bold" } },
          startingRecipe: { recipeId, version: 2, use: "adapt" },
        },
      },
    });
    expect(await recipes()).toHaveLength(1);
  });

  it("apply to the pinned version even when a newer version was saved since the start", async () => {
    const recipeId = await customRecipe();
    const runId = await adapting(recipeId);
    await owner().action(api.recipe_save_node.saveVersion, { instanceId: INSTANCE, recipeId, technicalRecipe: { scenes: [] }, instructions: "Newer.", constraints: [] });
    await persist(runId, proposal());
    expect(await getRun(runId)).toMatchObject({ recipeProposal: { proposal: { technicalRecipe: { scenes: [{ layout: "full" }], style: { tone: "bold" } }, startingRecipe: { version: 2 } } } });
  });

  it("are refused by the schema validation when they add a key the schema does not allow, and retried", async () => {
    const runId = await adapting(await customRecipe());
    await persist(runId, proposal({ technicalRecipeChanges: { "/style/font": "Serif" } }));
    expect(await getRun(runId)).toMatchObject({ status: "failed", errorMessage: expect.stringContaining("invalid_result") });
    expect(await nextTry(runId)).toMatchObject({ status: "pending", recipeGeneration: { tryCount: 2, feedback: expect.stringContaining("style") } });
  });

  it("are refused with a reason per pointer for a missing parent, an out-of-range index and overlapping entries, and retried keeping the pin", async () => {
    const recipeId = await customRecipe();
    const runId = await adapting(recipeId);
    await persist(runId, proposal({ technicalRecipeChanges: { "/music/track": "a.mp3", "/scenes/3": { layout: "split" }, "/style": { tone: "bold" }, "/style/tone": "bold" } }));
    expect(await getRun(runId)).toMatchObject({ status: "failed" });
    const retry = await nextTry(runId);
    const feedback = (retry as { recipeGeneration: { feedback: string } }).recipeGeneration.feedback;
    expect(feedback).toMatch(/\/music\/track: .*parent does not exist/);
    expect(feedback).toMatch(/\/scenes\/3: .*1 element/);
    expect(feedback).toMatch(/\/style: overlaps \/style\/tone/);
    expect(retry).toMatchObject({ recipeGeneration: { tryCount: 2, startingRecipe: { recipeId, version: 2, use: "adapt" } } });
  });

  it("are refused when the proposal is identical to the pinned version, and retried", async () => {
    const runId = await adapting(await customRecipe());
    await persist(runId, proposal({ name: "Letter video", technicalRecipeChanges: { "/style/tone": "calm" } }));
    expect(await getRun(runId)).toMatchObject({ status: "failed", errorMessage: expect.stringContaining("identical to the Starting Recipe") });
    expect(await nextTry(runId)).toMatchObject({ recipeGeneration: { tryCount: 2 } });
  });

  it("are compared with the name and description pinned at the start, even when the Starting Recipe is renamed during the adaptation", async () => {
    const recipeId = await customRecipe();
    const runId = await adapting(recipeId);
    expect((await getRun(runId))!).toMatchObject({ recipeGeneration: { startingRecipe: { name: "Letter video", description: "A letter read aloud" } } });
    await owner().mutation(api.production_recipe_details.update, { instanceId: INSTANCE, recipeId, name: "Renamed video", description: "Since" });
    await persist(runId, proposal({ name: "Letter video", technicalRecipeChanges: { "/style/tone": "calm" } }));
    expect(await getRun(runId)).toMatchObject({ status: "failed", errorMessage: expect.stringContaining("identical to the Starting Recipe") });
  });

  it("may be empty when an editorial field alone changes", async () => {
    const runId = await adapting(await customRecipe());
    await persist(runId, proposal({ name: "Letter video", constraints: ["No brand names", "Under 30 seconds"], technicalRecipeChanges: {} }));
    expect(await getRun(runId)).toMatchObject({ status: "completed", recipeProposal: { proposal: { technicalRecipe: GOOD, constraints: ["No brand names", "Under 30 seconds"] } } });
  });

  it("fail the generation without a retry when the Starting Recipe was deleted meanwhile", async () => {
    const recipeId = await customRecipe();
    const runId = await adapting(recipeId);
    await owner().mutation(api.production_recipes.remove, { instanceId: INSTANCE, recipeId });
    await persist(runId, proposal());
    expect(await getRun(runId)).toMatchObject({ status: "failed", errorMessage: expect.stringContaining("Starting Recipe was deleted") });
    expect(await runs()).toHaveLength(1);
  });

  it("are retried with the key problem as their reason when a value holds a key Convex cannot store", async () => {
    const first = await adapting(await customRecipe());
    const keyProblem = 'technicalRecipeChanges /~1scenes~10/_x: key "_x" cannot be stored by Convex';
    await t.action(internal.recipe_generation_node.persistProposal, { runId: first, result: SUCCESS, envelope: proposal({ technicalRecipeChanges: undefined }), keyProblem });
    expect(await getRun(first)).toMatchObject({ status: "failed", errorMessage: expect.stringContaining("cannot be stored by Convex") });
    expect(await nextTry(first)).toMatchObject({ status: "pending", recipeGeneration: { tryCount: 2, feedback: expect.stringContaining('"_x"') } });
  });

  it("end the generation without a retry when discovery holds no schema", async () => {
    const runId = await adapting(await customRecipe());
    await t.run(async (ctx) => {
      const row = await ctx.db.query("mcpToolSchemas").first();
      await ctx.db.delete(row!._id);
    });
    await persist(runId, proposal());
    expect(await getRun(runId)).toMatchObject({ status: "failed", errorMessage: expect.stringContaining("production_unavailable") });
    expect(await runs()).toHaveLength(1);
  });

  it("are refused for a Starting Recipe whose Mission type takes no Technical Recipe", async () => {
    const recipeId = await t.run((ctx) => insertCustomRecipe(ctx, INSTANCE, { templateId: VIDEO, missionType: "plain_post", name: "Post", instructions: "Be calm." }));
    const runId = await adapting(recipeId);
    await persist(runId, proposal({ technicalRecipeChanges: { "/scenes": [] } }));
    expect(await getRun(runId)).toMatchObject({ status: "failed", errorMessage: expect.stringContaining("takes no Technical Recipe") });
  });
});

describe("saving an adaptation", () => {
  it("creates a new, independent Custom Recipe on the Starting Recipe's target, tied to the proposal", async () => {
    const startingId = await bundledRecipe();
    const runId = await adapting(startingId);
    await persist(runId, proposal());
    const saved = await owner().action(api.recipe_generation_node.createFromProposal, {
      instanceId: INSTANCE, proposalRunId: runId, templateId: VIDEO, missionType: TYPE, name: "Postcard video", description: "d",
      technicalRecipe: { ...GOOD, style: { tone: "bold" } }, instructions: "Be warm.", constraints: [],
    });
    expect(saved).toMatchObject({ ok: true, version: 1 });
    const created = (await recipes()).find((r) => r._id !== startingId)!;
    expect(created).toMatchObject({ name: "Postcard video", templateId: VIDEO, missionType: TYPE });
    expect(created.bundledId).toBeUndefined();
    expect(await versionsOf(created._id)).toMatchObject([{ version: 1, technicalRecipe: { style: { tone: "bold" } } }]);
    expect(await versionsOf(startingId)).toHaveLength(1);
    expect(await getRun(runId)).toMatchObject({ recipeId: created._id });
  });

  it("refuses another target than the Starting Recipe's", async () => {
    const runId = await adapting(await customRecipe());
    await persist(runId, proposal());
    await expect(
      owner().mutation(api.production_recipes.create, { instanceId: INSTANCE, proposalRunId: runId, templateId: VIDEO, missionType: "plain_post", name: "x", description: "", instructions: "x", constraints: [] }),
    ).rejects.toThrow(/keeps the target/);
  });

  it("creates nothing when the Technical Recipe holds a key Convex cannot store", async () => {
    const runId = await adapting(await customRecipe());
    await persist(runId, proposal());
    const saved = await owner().action(api.recipe_generation_node.createFromProposal, {
      instanceId: INSTANCE, proposalRunId: runId, templateId: VIDEO, missionType: TYPE, name: "Example video", description: "d",
      technicalRecipe: { scenes: [{ _meta: {} }] }, instructions: "x", constraints: [],
    });
    expect(saved).toMatchObject({ ok: false, kind: "rejected", message: expect.stringContaining('technicalRecipe /scenes/0/_meta: key "_meta" cannot be stored by Convex') });
    expect(await recipes()).toHaveLength(1);
  });

  it("creates nothing when the edited Technical Recipe fails validation", async () => {
    const runId = await adapting(await customRecipe());
    await persist(runId, proposal());
    const saved = await owner().action(api.recipe_generation_node.createFromProposal, {
      instanceId: INSTANCE, proposalRunId: runId, templateId: VIDEO, missionType: TYPE, name: "Example video", description: "d",
      technicalRecipe: {}, instructions: "x", constraints: [],
    });
    expect(saved).toMatchObject({ ok: false, kind: "rejected" });
    expect(await recipes()).toHaveLength(1);
  });
});

describe("modifying a Custom Recipe", () => {
  it("pins the recipe to modify with its name and description, and proposes its next Version without changing any", async () => {
    const recipeId = await customRecipe();
    const before = await versionsOf(recipeId);
    const { runId } = await owner().mutation(api.recipe_generation.generateRecipe, { instanceId: INSTANCE, idea: "Make it bolder", modifyRecipeId: recipeId });
    expect(await getRun(runId)).toMatchObject({
      recipeGeneration: { idea: "Make it bolder", startingRecipe: { recipeId, version: 2, use: "modify", name: "Letter video", description: "A letter read aloud" } },
    });
    await running(runId);
    await persist(runId, proposal({ name: "Letter video" }));
    expect(await getRun(runId)).toMatchObject({ status: "completed", recipeProposal: { proposal: { technicalRecipe: { style: { tone: "bold" } }, startingRecipe: { recipeId, use: "modify" } } } });
    expect(await versionsOf(recipeId)).toEqual(before);
  });

  it("refuses a Bundled Recipe, or no change request", async () => {
    const recipeId = await customRecipe();
    await expect(owner().mutation(api.recipe_generation.generateRecipe, { instanceId: INSTANCE, modifyRecipeId: recipeId })).rejects.toThrow(/Describe the change/);
    const bundled = await bundledRecipe();
    await expect(owner().mutation(api.recipe_generation.generateRecipe, { instanceId: INSTANCE, idea: "x", modifyRecipeId: bundled })).rejects.toThrow(/Bundled/);
  });
});

describe("saving a modification", () => {
  async function modifying(recipeId: Id<"productionRecipes">, answer: Record<string, unknown> = proposal({ name: "Letter video" })) {
    const { runId } = await owner().mutation(api.recipe_generation.generateRecipe, { instanceId: INSTANCE, idea: "Make it bolder", modifyRecipeId: recipeId });
    await running(runId);
    await persist(runId, answer);
    return runId;
  }
  const save = (runId: Id<"runs">, overrides: Record<string, unknown> = {}) =>
    owner().action(api.recipe_generation_node.saveModification, {
      instanceId: INSTANCE, proposalRunId: runId, name: "Bold letter video", description: "A letter read boldly",
      technicalRecipe: { ...GOOD, style: { tone: "bold" } }, instructions: "Be calm.", constraints: ["No brand names"], ...overrides,
    });
  const recipe = (id: Id<"productionRecipes">) => t.run((ctx) => ctx.db.get(id));

  it("writes the name, the description and the next Version together, and ties the Run to the recipe", async () => {
    const recipeId = await customRecipe();
    const runId = await modifying(recipeId);
    expect(await save(runId, { name: "  Bold   letter video " })).toMatchObject({ ok: true, version: 3 });
    expect(await recipe(recipeId)).toMatchObject({ name: "Bold letter video", description: "A letter read boldly" });
    const versions = await versionsOf(recipeId);
    expect(versions.map((v) => v.version)).toEqual([1, 2, 3]);
    expect(versions[2]).toMatchObject({ technicalRecipe: { style: { tone: "bold" } }, instructions: "Be calm.", constraints: ["No brand names"] });
    expect(await getRun(runId)).toMatchObject({ recipeId });
  });

  it("writes no Version when only the name or the description changed", async () => {
    const recipeId = await customRecipe();
    const runId = await modifying(recipeId, proposal({ technicalRecipeChanges: {}, description: "A letter read boldly" }));
    expect(await save(runId, { technicalRecipe: GOOD, constraints: [" No brand names ", ""] })).toMatchObject({ ok: true, version: null });
    expect(await recipe(recipeId)).toMatchObject({ name: "Bold letter video", description: "A letter read boldly" });
    expect((await versionsOf(recipeId)).map((v) => v.version)).toEqual([1, 2]);
    expect(await getRun(runId)).toMatchObject({ recipeId });
  });

  it("is refused when the recipe received a newer Version since the start, and writes nothing", async () => {
    const recipeId = await customRecipe();
    const runId = await modifying(recipeId);
    await owner().action(api.recipe_save_node.saveVersion, { instanceId: INSTANCE, recipeId, technicalRecipe: GOOD, instructions: "Be quiet.", constraints: [] });
    await expect(save(runId)).rejects.toThrow(/the recipe changed since the generation started/i);
    expect(await recipe(recipeId)).toMatchObject({ name: "Letter video", description: "A letter read aloud" });
    expect((await versionsOf(recipeId)).map((v) => v.version)).toEqual([1, 2, 3]);
    expect((await getRun(runId))!.recipeId).toBeUndefined();
  });

  it("is refused after a rename or a description change since the start", async () => {
    const recipeId = await customRecipe();
    const renamed = await modifying(recipeId);
    await owner().mutation(api.production_recipe_details.update, { instanceId: INSTANCE, recipeId, name: "Renamed" });
    await expect(save(renamed)).rejects.toThrow(/the recipe changed since the generation started/i);
    const described = await modifying(recipeId, proposal({ name: "Renamed" }));
    await owner().mutation(api.production_recipe_details.update, { instanceId: INSTANCE, recipeId, description: "Another description" });
    await expect(save(described)).rejects.toThrow(/the recipe changed since the generation started/i);
    expect((await versionsOf(recipeId)).map((v) => v.version)).toEqual([1, 2]);
  });

  it("writes nothing when the edited Technical Recipe fails validation", async () => {
    const recipeId = await customRecipe();
    const runId = await modifying(recipeId);
    expect(await save(runId, { technicalRecipe: { scenes: [], style: { mood: "x" } } })).toMatchObject({ ok: false, kind: "rejected" });
    expect(await recipe(recipeId)).toMatchObject({ name: "Letter video", description: "A letter read aloud" });
    expect((await versionsOf(recipeId)).map((v) => v.version)).toEqual([1, 2]);
    expect((await getRun(runId))!.recipeId).toBeUndefined();
  });

  it("appends the next Version of a recipe whose Mission type takes no Technical Recipe, with no validation", async () => {
    const recipeId = await t.run((ctx) =>
      insertCustomRecipe(ctx, INSTANCE, { templateId: VIDEO, missionType: "plain_post", name: "Post", description: "A short post", instructions: "Be short." }),
    );
    const runId = await modifying(recipeId, proposal({ name: "Post", description: "A short post", technicalRecipeChanges: {}, instructions: "Be shorter.", constraints: [] }));
    expect(await save(runId, { name: "Post", description: "A short post", technicalRecipe: undefined, instructions: "Be shorter.", constraints: [] })).toMatchObject({ ok: true, version: 2 });
    expect((await versionsOf(recipeId))[1]).toMatchObject({ version: 2, instructions: "Be shorter." });
  });

  it("is refused for a proposal already saved, and for an adaptation", async () => {
    const recipeId = await customRecipe();
    const runId = await modifying(recipeId);
    await save(runId);
    await expect(save(runId)).rejects.toThrow(/already saved/);
    const adaptation = await adapting(recipeId);
    await persist(adaptation, proposal());
    await expect(save(adaptation)).rejects.toThrow(/not a modification/);
  });
});

describe("the run file", () => {
  const adapt = buildRecipeGenerationRunFile({ sourceCount: 0, idea: "A postcard", startingRecipe: { recipeId: "rec-1", use: "adapt" } });

  it("asks to read the Starting Recipe, keep its target and return only the changes", () => {
    expect(adapt).toContain("get_production_recipe");
    expect(adapt).toContain("rec-1");
    expect(adapt).toContain("technicalRecipeChanges");
    expect(adapt).toMatch(/keep(s)? its target/i);
    expect(adapt).toContain("A postcard");
  });

  it("no longer describes a generation from scratch", () => {
    expect(adapt).not.toContain('"templateId"');
    expect(adapt).not.toMatch(/pick|choose a target|Target only one of them/i);
  });

  it("frames a change request for a recipe to modify", () => {
    expect(buildRecipeGenerationRunFile({ sourceCount: 0, idea: "Shorter", startingRecipe: { recipeId: "rec-1", use: "modify" } })).toMatch(/change request[\s\S]*Shorter/i);
  });
});
