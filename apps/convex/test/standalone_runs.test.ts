import { describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import schema from "../schema";
import { runningGenerationRun, standaloneInFlight } from "../recipe_generation_shared";
import type { MutationCtx } from "../_generated/server";

// ADR-087: a Standalone Run has neither a Mission nor a Job, only a recipeGeneration pin.

const modules = { "../_generated/api.ts": () => import("../_generated/api.js") };

const base = (now: number) => ({
  ownerId: "owner",
  instanceId: "project-a",
  templateId: "example/strategist",
  agentName: "a",
  sessionKey: "s",
  status: "pending" as const,
  createdAt: now,
  updatedAt: now,
});

/** A Starting Recipe pinned at its version 1 (ADR-104). */
async function startingRecipe(ctx: MutationCtx) {
  const recipeId = await ctx.db.insert("productionRecipes", { instanceId: "project-a", templateId: "example/video", missionType: "make_post", name: "Example", description: "" });
  const versionId = await ctx.db.insert("productionRecipeVersions", { instanceId: "project-a", recipeId, version: 1, instructions: "x", constraints: [], createdAt: 1 });
  return { recipeId, versionId, version: 1, use: "adapt" as const, name: "Example", description: "" };
}

describe("Standalone Run schema", () => {
  it("inserts and reads back a Run with a recipeGeneration pin", async () => {
    const t = convexTest(schema, modules);
    const run = await t.run(async (ctx) => {
      const familyId = await ctx.db.insert("creativeFamilies", { instanceId: "project-a", slug: "article-1", name: "Example", description: "" });
      const id = await ctx.db.insert("runs", {
        ...base(1),
        recipeGeneration: { familyId, instructions: "short", tryCount: 1, startingRecipe: await startingRecipe(ctx) },
      });
      return await ctx.db.get(id);
    });
    expect(run && "recipeGeneration" in run ? run.recipeGeneration.tryCount : undefined).toBe(1);
  });

  it("finds a Project's Runs of a family through the index", async () => {
    const t = convexTest(schema, modules);
    const found = await t.run(async (ctx) => {
      const familyId = await ctx.db.insert("creativeFamilies", { instanceId: "project-a", slug: "article-1", name: "Example", description: "" });
      await ctx.db.insert("runs", { ...base(1), recipeGeneration: { familyId, tryCount: 1, startingRecipe: await startingRecipe(ctx) } });
      return await ctx.db
        .query("runs")
        .withIndex("by_instance_family", (q) => q.eq("instanceId", "project-a").eq("recipeGeneration.familyId", familyId))
        .collect();
    });
    expect(found).toHaveLength(1);
  });

  it("still rejects a Run with no parent and no pin", async () => {
    const t = convexTest(schema, modules);
    await expect(t.run(async (ctx) => ctx.db.insert("runs", base(1) as never))).rejects.toThrow();
  });

  it("still rejects a Run with both parents", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t.run(async (ctx) => {
        const now = 1;
        const missionId = await ctx.db.insert("missions", { ownerId: "owner", instanceId: "project-a", templateId: "x", type: "report", payload: {}, status: "doing", createdAt: now, updatedAt: now });
        const jobId = await ctx.db.insert("jobs", { ownerId: "owner", instanceId: "project-a", templateId: "x", type: "t", status: "active", createdAt: now, updatedAt: now } as never);
        return ctx.db.insert("runs", { ...base(now), missionId, jobId } as never);
      }),
    ).rejects.toThrow();
  });

  it("sees a Standalone Run behind more than a hundred other Runs of the Agent", async () => {
    const t = convexTest(schema, modules);
    const { inFlight, running, other } = await t.run(async (ctx) => {
      const familyId = await ctx.db.insert("creativeFamilies", { instanceId: "project-a", slug: "article-1", name: "Example", description: "" });
      const missionId = await ctx.db.insert("missions", { ownerId: "owner", instanceId: "project-a", templateId: "example/strategist", type: "report", payload: {}, status: "doing", createdAt: 1, updatedAt: 1 });
      // The Standalone Run is the oldest: 120 Mission Runs of the Agent sit before it in each status range.
      await ctx.db.insert("runs", { ...base(1), status: "running", recipeGeneration: { familyId, tryCount: 1, startingRecipe: await startingRecipe(ctx) } });
      for (let i = 0; i < 120; i++) await ctx.db.insert("runs", { ...base(2 + i), status: "running", missionId } as never);
      return {
        inFlight: await standaloneInFlight(ctx, "project-a", "example/strategist"),
        running: await runningGenerationRun(ctx, "project-a", "example/strategist"),
        other: await standaloneInFlight(ctx, "project-a", "example/other"),
      };
    });
    expect(inFlight).toBe(true);
    expect(running?.status).toBe("running");
    expect(other).toBe(false);
  });

  it("recognises a Family Suggestion as the Agent's Standalone Run (ADR-103)", async () => {
    const t = convexTest(schema, modules);
    const { pending, inFlight, running } = await t.run(async (ctx) => {
      const runId = await ctx.db.insert("runs", { ...base(1), status: "pending", familySuggestion: { sourceIds: [], tryCount: 1 } });
      const pending = await standaloneInFlight(ctx, "project-a", "example/strategist");
      await ctx.db.patch(runId, { status: "running" });
      return { pending, inFlight: await standaloneInFlight(ctx, "project-a", "example/strategist"), running: await runningGenerationRun(ctx, "project-a", "example/strategist") };
    });
    expect(pending).toBe(true);
    expect(inFlight).toBe(true);
    expect(running && "familySuggestion" in running).toBe(true);
  });
});
