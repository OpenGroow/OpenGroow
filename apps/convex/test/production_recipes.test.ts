import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import { api } from "../_generated/api";
import schema from "../schema";
import { insertInstance } from "./instance_fixture";
import { fixtureTemplate, inMemoryRegistry, installTemplateRegistry } from "./helpers/template_registry.helpers";
import { setTemplateRegistryForTests } from "../template_registry";
import { insertCustomRecipe, insertStartingRecipe, startingPinOf } from "./helpers/starting_recipe.helpers";
import { D1 } from "./helpers/decisions.helpers";

let restoreRegistry: () => void;

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../production_recipes.ts": () => import("../production_recipes.js"),
  "../production_start.ts": () => import("../production_start.js"),
  "../content_plan_review.ts": () => import("../content_plan_review.js"),
};

const INSTANCE_ID = "instance-rec";
const OTHER_INSTANCE_ID = "instance-rec-other";
const OWNER = { name: "Owner", email: "o@example.com", tokenIdentifier: "test|owner-rec", subject: "owner-rec" };
const STRANGER = { name: "S", email: "s@example.com", tokenIdentifier: "test|stranger-rec", subject: "stranger-rec" };

const missionType = (extra: Record<string, unknown> = {}) => ({
  type: "create_letter_video",
  label: "Letter video",
  kind: "creative",
  fields: [],
  ...extra,
});
const template = (id: string, types: unknown[] = [missionType()]) => fixtureTemplate(id, { missionTypes: types } as never);
const TARGET = { templateId: "@example/video-a", missionType: "create_letter_video" };

beforeEach(() => {
  restoreRegistry = installTemplateRegistry(
    [INSTANCE_ID, OTHER_INSTANCE_ID],
    [template("@example/video-a"), template("@example/video-b"), template("@example/operational-only", [missionType({ kind: "operational" })])],
  );
});
afterEach(() => restoreRegistry());

type T = ReturnType<typeof convexTest>;

async function seed(t: T) {
  await t.run(async (ctx) => {
    const now = new Date().toISOString();
    await insertInstance(ctx, { jobId: "job-a", status: "running", createdAt: now, openclawId: INSTANCE_ID, updatedAt: now, userId: OWNER.subject });
    await insertInstance(ctx, { jobId: "job-b", status: "running", createdAt: now, openclawId: OTHER_INSTANCE_ID, updatedAt: now, userId: STRANGER.subject });
  });
}

const content = {
  prompt: "A calm reaction.",
  instructions: "Keep it calm.",
  constraints: ["No dialogue", "  "],
};

/** A Custom Recipe of the owner's Project, written directly (its creation is tested from a Recipe Proposal). */
const customRecipe = (t: T, name: string, target: { templateId: string; missionType: string } = TARGET) =>
  t.run((ctx) => insertCustomRecipe(ctx, INSTANCE_ID, { ...target, name, description: "d", prompt: content.prompt, instructions: content.instructions, constraints: ["No dialogue"] }));

/** A completed Adapt generation whose Recipe Proposal targets `target`: the Run a recipe is created from. */
async function proposalRun(t: T, target: { templateId: string; missionType: string } = TARGET, fields: Record<string, unknown> = {}) {
  const startingRecipe = await t.run((ctx) => insertStartingRecipe(ctx, INSTANCE_ID, target));
  return await t.run((ctx) => {
    const now = Date.now();
    return ctx.db.insert("runs", {
      ownerId: OWNER.subject, instanceId: INSTANCE_ID, templateId: "@example/strategist", agentName: "a", sessionKey: "s", status: "completed", createdAt: now, updatedAt: now,
      recipeGeneration: { sourceIds: [], tryCount: 1, startingRecipe },
      recipeProposal: { proposal: { name: "Generated", ...target, sourceIds: [], rationale: "r" } },
      ...fields,
    } as never);
  });
}

async function setup() {
  const t = convexTest(schema, modules);
  await seed(t);
  const owner = t.withIdentity(OWNER);
  const recipeId = await customRecipe(t, "Recipe A");
  return { t, owner, recipeId };
}

describe("production_recipes", () => {
  it("appends versions and never modifies a saved one", async () => {
    const { owner, recipeId } = await setup();
    const v2 = await owner.mutation(api.production_recipes.saveVersion, {
      instanceId: INSTANCE_ID, recipeId, ...content, prompt: "Another take.",
    });
    expect(v2).toBe(2);
    const versions = await owner.query(api.production_recipes.listVersions, { instanceId: INSTANCE_ID, recipeId });
    expect(versions.map((x) => x.version)).toEqual([2, 1]);
    expect(versions[1]!.prompt).toBe("A calm reaction.");
    expect(versions[0]!.prompt).toBe("Another take.");
  });

  it("deletes a recipe with its versions", async () => {
    const { t, owner, recipeId } = await setup();
    await owner.mutation(api.production_recipes.saveVersion, { instanceId: INSTANCE_ID, recipeId, ...content });
    await owner.mutation(api.production_recipes.remove, { instanceId: INSTANCE_ID, recipeId });
    expect(await owner.query(api.production_recipes.list, { instanceId: INSTANCE_ID })).toEqual([]);
    expect(await owner.query(api.production_recipes.get, { instanceId: INSTANCE_ID, recipeId })).toBeNull();
    expect(await t.run((ctx) => ctx.db.query("productionRecipeVersions").collect())).toEqual([]);
  });

  it("keeps the proposal that created a deleted recipe marked as created, so it cannot create another", async () => {
    const { t, owner, recipeId } = await setup();
    const runId = await t.run(async (ctx) =>
      ctx.db.insert("runs", {
        ownerId: OWNER.subject, instanceId: INSTANCE_ID, templateId: "@example/video", agentName: "strategy", sessionKey: "s", status: "completed",
        createdAt: 1, updatedAt: 1, recipeGeneration: { sourceIds: [], tryCount: 1, startingRecipe: await startingPinOf(ctx, recipeId) }, recipeProposal: { proposal: {} }, recipeId,
      } as never),
    );
    await owner.mutation(api.production_recipes.remove, { instanceId: INSTANCE_ID, recipeId });
    expect(((await t.run((ctx) => ctx.db.get(runId))) as { recipeId?: unknown }).recipeId).toBe(recipeId);
    await expect(owner.mutation(api.production_recipes.create, { instanceId: INSTANCE_ID, name: "Again", description: "d", ...TARGET, ...content, proposalRunId: runId })).rejects.toThrow(/already/i);
  });

  describe("deletion with Planned Contents", () => {
    const DAY = 86_400_000;

    async function withPlans() {
      const ctx = await setup();
      const { t, recipeId } = ctx;
      const ids = await t.run(async (db) => {
        const runId = await db.db.insert("runs", { ownerId: OWNER.subject, instanceId: INSTANCE_ID, templateId: "@example/strategy", agentName: "strategy", sessionKey: "p", status: "completed", createdAt: 1, updatedAt: 1, recipeGeneration: { sourceIds: [], tryCount: 1, startingRecipe: await startingPinOf(db, recipeId) } } as never);
        const strategicCycleId = await db.db.insert("strategicCycles", { ownerId: OWNER.subject, instanceId: INSTANCE_ID, number: 1, status: "active", createdAt: 1, configuration: { cycleDurationDays: 30, observationDays: 30, productionTargets: [], timezone: "UTC" } });
        const plan = (status: "draft" | "approved") => db.db.insert("contentPlans", { ownerId: OWNER.subject, instanceId: INSTANCE_ID, runId, strategicCycleId, rationale: "r", decisions: [D1], status, createdAt: 1 });
        const draft = await plan("draft");
        const approved = await plan("approved");
        // An approved content's planned publication time is `days` from now (an hour later); a draft one has none.
        const content = (planId: typeof draft, status: "proposed" | "approved" | "rejected", days: number, title: string) =>
          db.db.insert("plannedContents", {
            ownerId: OWNER.subject, instanceId: INSTANCE_ID, planId, contentType: "video", missionType: "create_letter_video", recipeId, publishTargets: [], title, brief: "b",
            cycleDay: 1, plannedTime: "09:00", ...(status === "approved" ? { publishAt: Date.now() + days * DAY + 3_600_000 } : {}), decisionId: "d1", rationale: "r", status, createdAt: 1,
          });
        const missionId = await db.db.insert("missions", {
          ownerId: OWNER.subject, instanceId: INSTANCE_ID, templateId: TARGET.templateId, type: TARGET.missionType, payload: {}, status: "doing", createdAt: 1, updatedAt: 1,
          recipeSnapshot: { recipeId, recipeName: "Recipe A", version: 1, instructions: "Keep it calm.", constraints: ["No dialogue"] },
        } as never);
        // Started: it has a production record, even if its date is still to come (ADR-100).
        const started = async (planId: typeof draft, title: string) => {
          const id = await content(planId, "approved", 2, title);
          await db.db.patch(id, { production: { startedAt: 1, missionId, trigger: "manual" } });
          return id;
        };
        return {
          proposed: await content(draft, "proposed", 3, "Proposed"),
          removedProposal: await content(draft, "rejected", 3, "Removed proposal"),
          upcoming: await content(approved, "approved", 0, "Upcoming"),
          past: await content(approved, "approved", -1, "Past"),
          started: await started(approved, "Started"),
          missionId,
        };
      });
      return { ...ctx, ids };
    }

    it("counts the draft contents that go with the recipe and the approved ones that will no longer run, a past-dated unstarted one included", async () => {
      const { owner, recipeId } = await withPlans();
      expect(await owner.query(api.production_recipes.deletionImpact, { instanceId: INSTANCE_ID, recipeId })).toEqual({ draftContents: 1, unstartedContents: 2, schedules: [] });
      expect(await owner.query(api.production_recipes.deletionImpact, { instanceId: OTHER_INSTANCE_ID, recipeId })).toBeNull();
    });

    it("deletes the recipe with its draft proposals, and keeps approved contents, history and Missions", async () => {
      const { t, owner, recipeId, ids } = await withPlans();
      await owner.mutation(api.production_recipes.remove, { instanceId: INSTANCE_ID, recipeId });
      await t.run(async (ctx) => {
        expect(await ctx.db.get(recipeId)).toBeNull();
        expect(await ctx.db.get(ids.proposed)).toBeNull();
        // Approved but not started: kept, it can no longer run and becomes an Unmet target of its cycle (ADR-108).
        expect(await ctx.db.get(ids.upcoming)).toMatchObject({ status: "approved", recipeId });
        expect(await ctx.db.get(ids.past)).not.toBeNull();
        expect(await ctx.db.get(ids.removedProposal)).not.toBeNull();
        expect(await ctx.db.get(ids.missionId)).toMatchObject({ status: "doing", recipeSnapshot: { recipeId, version: 1, instructions: "Keep it calm." } });
      });
    });

    it("leaves a kept approved content that can no longer run, refused with the reason", async () => {
      const { t, owner, recipeId, ids } = await withPlans();
      await owner.mutation(api.production_recipes.remove, { instanceId: INSTANCE_ID, recipeId });
      expect(await owner.mutation(api.production_start.start, { contentId: ids.upcoming })).toMatchObject({
        ok: false, message: "The Production Recipe of this content was deleted.",
      });
      expect(await t.run((ctx) => ctx.db.get(ids.upcoming))).toMatchObject({ status: "approved", startError: { message: "The Production Recipe of this content was deleted." } });
    });

    it("refuses a past-dated unstarted content too, and shows both as 'not produced' Unmet targets once their cycle ended (#421 x #424)", async () => {
      const { t, owner, recipeId, ids } = await withPlans();
      await owner.mutation(api.production_recipes.remove, { instanceId: INSTANCE_ID, recipeId });
      expect(await owner.mutation(api.production_start.start, { contentId: ids.past })).toMatchObject({ ok: false, message: "The Production Recipe of this content was deleted." });

      const planId = (await t.run((ctx) => ctx.db.get(ids.upcoming)))!.planId;
      const shown = async () => Object.fromEntries((await owner.query(api.content_plan_review.planDetail, { planId }))!.map((view) => [view.title, (view as { unmet?: { reason: string } }).unmet?.reason]));
      // While the cycle runs, an unstarted content is not Unmet yet: it may still be started again once a Recipe is chosen.
      expect(await shown()).toMatchObject({ Upcoming: undefined, Past: undefined });
      const cycleId = (await t.run((ctx) => ctx.db.get(planId)))!.strategicCycleId;
      await t.run((ctx) => ctx.db.patch(cycleId, { status: "closed", endedAt: Date.now() }));
      expect(await shown()).toMatchObject({ Upcoming: "not_produced", Past: "not_produced", Started: undefined });
    });

    it("restarts a started content whose Mission was deleted only by hand, and refuses it with the Recipe deleted, leaving it Unmet 'not produced'", async () => {
      const { t, owner, recipeId, ids } = await withPlans();
      await t.run((ctx) => ctx.db.delete(ids.missionId));
      await owner.mutation(api.production_recipes.remove, { instanceId: INSTANCE_ID, recipeId });
      await expect(t.run((ctx) => import("../production_start").then((m) => m.startProduction(ctx as never, ids.started, "automatic")))).rejects.toThrow(/only you can start/);
      expect(await owner.mutation(api.production_start.start, { contentId: ids.started })).toMatchObject({ ok: false, message: "The Production Recipe of this content was deleted." });
      const planId = (await t.run((ctx) => ctx.db.get(ids.started)))!.planId;
      const cycleId = (await t.run((ctx) => ctx.db.get(planId)))!.strategicCycleId;
      await t.run((ctx) => ctx.db.patch(cycleId, { status: "closed", endedAt: Date.now() }));
      const view = (await owner.query(api.content_plan_review.planDetail, { planId }))!.find((entry) => entry.title === "Started");
      expect((view as { unmet?: { reason: string } }).unmet?.reason).toBe("not_produced");
    });

    it("keeps the started contents, even once their Mission is deleted", async () => {
      const { t, owner, recipeId, ids } = await withPlans();
      await t.run((ctx) => ctx.db.delete(ids.missionId));
      expect(await owner.query(api.production_recipes.deletionImpact, { instanceId: INSTANCE_ID, recipeId })).toMatchObject({ draftContents: 1, unstartedContents: 2 });
      await owner.mutation(api.production_recipes.remove, { instanceId: INSTANCE_ID, recipeId });
      expect(await t.run((ctx) => ctx.db.get(ids.started))).toMatchObject({ status: "approved", production: { missionId: ids.missionId } });
    });

    it("deletes nothing when the recipe belongs to another Project", async () => {
      const { t, recipeId, ids } = await withPlans();
      await expect(t.withIdentity(STRANGER).mutation(api.production_recipes.remove, { instanceId: OTHER_INSTANCE_ID, recipeId })).rejects.toThrow("not found");
      expect(await t.run((ctx) => ctx.db.get(ids.proposed))).not.toBeNull();
    });
  });

  it("lists every recipe of the Project", async () => {
    const { t, owner } = await setup();
    await customRecipe(t, "B");
    const listed = await owner.query(api.production_recipes.list, { instanceId: INSTANCE_ID });
    expect(listed.map((recipe) => recipe.name).sort()).toEqual(["B", "Recipe A"]);
    expect(listed[0]).toMatchObject({ latestVersion: 1 });
    expect(listed[0]).not.toHaveProperty("creativeFamilyId");
  });

  it("isolates recipes per Project", async () => {
    const { t, recipeId } = await setup();
    const stranger = t.withIdentity(STRANGER);
    // Stranger cannot act on the owner's Instance.
    await expect(stranger.mutation(api.production_recipes.saveVersion, { instanceId: INSTANCE_ID, recipeId, ...content })).rejects.toThrow();
    expect(await stranger.query(api.production_recipes.list, { instanceId: INSTANCE_ID })).toEqual([]);
    // Nor reach it through their own Instance.
    expect(await stranger.query(api.production_recipes.get, { instanceId: OTHER_INSTANCE_ID, recipeId })).toBeNull();
    expect(await stranger.query(api.production_recipes.listVersions, { instanceId: OTHER_INSTANCE_ID, recipeId })).toEqual([]);
    await expect(stranger.mutation(api.production_recipes.remove, { instanceId: OTHER_INSTANCE_ID, recipeId })).rejects.toThrow("not found");
  });

  it("keeps the target on the recipe and returns it", async () => {
    const { owner, recipeId } = await setup();
    expect(await owner.query(api.production_recipes.get, { instanceId: INSTANCE_ID, recipeId })).toMatchObject(TARGET);
  });


  it("changes the target, validated", async () => {
    const { owner, recipeId } = await setup();
    const args = { instanceId: INSTANCE_ID, recipeId };
    await owner.mutation(api.production_recipes.setTarget, { ...args, templateId: "@example/video-b", missionType: "create_letter_video" });
    expect(await owner.query(api.production_recipes.get, args)).toMatchObject({ templateId: "@example/video-b" });
    await expect(owner.mutation(api.production_recipes.setTarget, { ...args, templateId: "@example/operational-only", missionType: "create_letter_video" })).rejects.toThrow("not creative");
    expect(await owner.query(api.production_recipes.get, args)).toMatchObject({ templateId: "@example/video-b" });
  });

  it("offers the recipes of that Template and Mission type, to the owner", async () => {
    const { t, owner, recipeId } = await setup();
    await customRecipe(t, "Other Template", { templateId: "@example/video-b", missionType: "create_letter_video" });
    const offered = await owner.query(api.production_recipes.listForMissionType, { instanceId: INSTANCE_ID, ...TARGET });
    expect(offered).toEqual([{ selectable: true, _id: recipeId, name: "Recipe A", description: "d", latestVersion: 1, origin: "custom" }]);
    expect(await owner.query(api.production_recipes.listForMissionType, { instanceId: INSTANCE_ID, templateId: TARGET.templateId, missionType: "create_letter_only_video" })).toEqual([]);
    expect(await t.withIdentity(STRANGER).query(api.production_recipes.listForMissionType, { instanceId: INSTANCE_ID, ...TARGET })).toEqual([]);
  });

  it("lists creative targets", async () => {
    const { t, owner } = await setup();
    await t.run(async (ctx) => {
      for (const templateId of ["@example/video-a", "@example/operational-only"]) {
        await ctx.db.insert("installedTemplates", { projectId: INSTANCE_ID, templateId, version: "1.0.0", origin: "hub", digest: "d", manifest: {}, current: true, installedAt: 1 } as never);
      }
    });
    const targets = await owner.query(api.production_recipes.listTargets, { instanceId: INSTANCE_ID });
    expect(targets).toHaveLength(1);
    expect(targets[0]).toMatchObject({ templateId: "@example/video-a", missionType: "create_letter_video", label: "Letter video" });
  });

  it("keeps historical Recipes readable while excluding their retired production target from new work", async () => {
    const { t, owner, recipeId } = await setup();
    const archived = template(TARGET.templateId, [missionType({ production: { server: "studio", produceTool: "render" } })]);
    const current = template("@example/writer");
    setTemplateRegistryForTests(inMemoryRegistry([INSTANCE_ID], [archived, current]));
    await t.run(async (ctx) => {
      for (const { manifest } of [archived, current]) {
        await ctx.db.insert("installedTemplates", { projectId: INSTANCE_ID, templateId: manifest.id, version: "1.0.0", origin: "hub", digest: "d", manifest, current: true, installedAt: 1 });
      }
    });
    const args = { instanceId: INSTANCE_ID };
    expect(await owner.query(api.production_recipes.listTargets, args)).toEqual([expect.objectContaining({ templateId: current.manifest.id })]);
    expect(await owner.query(api.production_recipes.listForMissionType, { ...args, ...TARGET })).toEqual([]);
    expect(await owner.query(api.production_recipes.get, { ...args, recipeId })).toMatchObject({ selectable: false, latest: { version: 1 } });
    const proposalRunId = await proposalRun(t);
    await expect(owner.mutation(api.production_recipes.create, { ...args, ...TARGET, name: "New", description: "", ...content, proposalRunId })).rejects.toThrow(/outdated/i);
  });

  describe("staged Template version", () => {
    const STAGED = { templateId: "@example/video-staged", missionType: "create_letter_video" };

    async function setupStaged() {
      const ctx = await setup();
      // v1 (current) is operational; v2 (staged, not applied) does.
      const v1 = template("@example/video-staged", [missionType({ kind: "operational" })]);
      const v2 = template("@example/video-staged", [missionType()]);
      setTemplateRegistryForTests({
        async resolve(_p, id, version) {
          if (id !== "@example/video-staged") return undefined;
          return version === "2.0.0" ? v2 : version === undefined || version === "1.0.0" ? v1 : undefined;
        },
        async list() {
          return [];
        },
      });
      await ctx.t.run(async (db) => {
        await db.db.insert("installedTemplates", { projectId: INSTANCE_ID, templateId: "@example/video-staged", version: "1.0.0", origin: "hub", digest: "d", manifest: {}, current: true, installedAt: 1 } as never);
        await db.db.insert("installedTemplates", { projectId: INSTANCE_ID, templateId: "@example/video-staged", version: "2.0.0", origin: "hub", digest: "d", manifest: {}, current: false, staged: true, installedAt: 2 } as never);
      });
      return ctx;
    }

    it("offers a target only the staged version declares, and accepts a recipe for it", async () => {
      const { t, owner } = await setupStaged();
      const targets = await owner.query(api.production_recipes.listTargets, { instanceId: INSTANCE_ID });
      expect(targets).toHaveLength(1);
      expect(targets[0]).toMatchObject({ templateId: "@example/video-staged", missionType: "create_letter_video" });
      const proposalRunId = await proposalRun(t, STAGED);
      await expect(owner.mutation(api.production_recipes.create, { instanceId: INSTANCE_ID, name: "S", description: "", ...content, ...STAGED, proposalRunId })).resolves.toBeTruthy();
    });

    it("still refuses when no installed version is creative", async () => {
      const { t, owner } = await setupStaged();
      setTemplateRegistryForTests(inMemoryRegistry([INSTANCE_ID], [template("@example/video-staged", [missionType({ kind: "operational" })])]));
      const proposalRunId = await proposalRun(t, STAGED);
      await expect(owner.mutation(api.production_recipes.create, { instanceId: INSTANCE_ID, name: "S", description: "", ...content, ...STAGED, proposalRunId })).rejects.toThrow("not creative");
    });
  });
});

describe("production_recipes.create from a Recipe Proposal (ADR-087)", () => {
  // The Starting Recipe of the generation is not counted.
  const createdRecipes = (t: ReturnType<typeof convexTest>) => t.run((ctx) => ctx.db.query("productionRecipes").collect().then((rows) => rows.filter((r) => r.name !== "Starting recipe")));

  async function withProposal() {
    const t = convexTest(schema, modules);
    await seed(t);
    const owner = t.withIdentity(OWNER);
    const insertRun = (fields: Record<string, unknown>) => proposalRun(t, TARGET, fields);
    const runId = await insertRun({});
    const args = (proposalRunId: unknown = runId): Record<string, unknown> =>
      ({ instanceId: INSTANCE_ID, name: "Edited name", description: "d", ...TARGET, ...content, proposalRunId });
    return { t, owner, runId, insertRun, args };
  }

  it("creates one Recipe at version 1, with blank constraints dropped, and marks the Run", async () => {
    const { t, owner, runId, args } = await withProposal();
    const created = await owner.mutation(api.production_recipes.create, args() as never);
    expect(created.version).toBe(1);
    const run = await t.run((ctx) => ctx.db.get(runId));
    expect(run && "recipeId" in run ? run.recipeId : undefined).toBe(created.recipeId);
    const got = await owner.query(api.production_recipes.get, { instanceId: INSTANCE_ID, recipeId: created.recipeId });
    expect(got).toMatchObject({ name: "Edited name", origin: "custom", latest: { version: 1, constraints: ["No dialogue"] } });
    expect(got).not.toHaveProperty("status");
  });

  it("creates a recipe that belongs to no Creative Family and keeps no inspiration", async () => {
    const { t, owner, args } = await withProposal();
    const { recipeId } = await owner.mutation(api.production_recipes.create, args() as never);
    const row = (await t.run((ctx) => ctx.db.get(recipeId)))!;
    expect(Object.keys(row).filter((key) => !key.startsWith("_")).sort()).toEqual(["description", "instanceId", "missionType", "name", "templateId"]);
  });

  it("refuses a Mission type that is not creative, an unknown one and a Template that is not installed", async () => {
    const { t, owner, args } = await withProposal();
    const refused = async (target: { templateId: string; missionType: string }, error: string) =>
      expect(owner.mutation(api.production_recipes.create, { ...args(await proposalRun(t, target)), ...target } as never)).rejects.toThrow(error);
    await refused({ templateId: "@example/operational-only", missionType: "create_letter_video" }, "not creative");
    await refused({ templateId: "@example/video-a", missionType: "nope" }, "does not exist");
    await refused({ templateId: "@example/missing", missionType: "create_letter_video" }, "not installed");
    expect(await createdRecipes(t)).toHaveLength(0);
  });

  it("refuses a second creation from the same proposal and creates nothing", async () => {
    const { t, owner, args } = await withProposal();
    await owner.mutation(api.production_recipes.create, args() as never);
    await expect(owner.mutation(api.production_recipes.create, args() as never)).rejects.toThrow(/already/);
    expect(await createdRecipes(t)).toHaveLength(1);
  });

  it("refuses a Modify proposal: it is saved on the recipe it modifies, never as a new recipe", async () => {
    const { t, owner, insertRun, args } = await withProposal();
    const pin = await t.run((ctx) => insertStartingRecipe(ctx, INSTANCE_ID, { ...TARGET, use: "modify" }));
    const modify = await insertRun({ recipeGeneration: { sourceIds: [], tryCount: 1, idea: "Shorter", startingRecipe: pin } });
    await expect(owner.mutation(api.production_recipes.create, args(modify) as never)).rejects.toThrow(/modification/);
    expect(await createdRecipes(t)).toHaveLength(0);
    expect(await t.run((ctx) => ctx.db.get(modify))).not.toHaveProperty("recipeId");
  });

  it("refuses a proposal Run of another Project", async () => {
    const { t, owner, insertRun, args } = await withProposal();
    const other = await insertRun({ instanceId: OTHER_INSTANCE_ID });
    await expect(owner.mutation(api.production_recipes.create, args(other) as never)).rejects.toThrow(/proposal/i);
    expect(await createdRecipes(t)).toHaveLength(0);
  });

  it("refuses a Run that holds no proposal", async () => {
    const { owner, insertRun, args } = await withProposal();
    const none = await insertRun({ recipeProposal: { no_opportunity: { reason: "x" } } });
    const unset = await insertRun({ recipeProposal: undefined });
    await expect(owner.mutation(api.production_recipes.create, args(none) as never)).rejects.toThrow(/proposal/i);
    await expect(owner.mutation(api.production_recipes.create, args(unset) as never)).rejects.toThrow(/proposal/i);
  });

  it("re-validates a changed Template and creates nothing on error", async () => {
    const { t, owner, runId, args } = await withProposal();
    const bad = { ...args(runId), templateId: "@example/operational-only" };
    await expect(owner.mutation(api.production_recipes.create, bad as never)).rejects.toThrow();
    expect(await createdRecipes(t)).toHaveLength(0);
    const run = await t.run((ctx) => ctx.db.get(runId));
    expect(run && "recipeId" in run ? run.recipeId : undefined).toBeUndefined();
  });

  it("refuses a creation with no proposal: a Custom Recipe comes from Duplicate or a Recipe Proposal", async () => {
    const { t, owner } = await withProposal();
    const manual = { instanceId: INSTANCE_ID, name: "M", description: "d", ...TARGET, ...content };
    await expect(owner.mutation(api.production_recipes.create, manual as never)).rejects.toThrow(/proposalRunId/);
    expect(await createdRecipes(t)).toHaveLength(0);
  });
});
