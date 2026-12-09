import { describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import migrationsComponent from "@convex-dev/migrations/test";
import { runToCompletion } from "@convex-dev/migrations";
import { components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import schema from "../schema";

// ADR-101: Source Scoring is removed; the scores, the scoring Jobs and the Marketing Loop's scoring choice go with it.

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../migrations.ts": () => import("../migrations.js"),
};

const INSTANCE = "instance-mig";
const OWNER = "owner-mig";
const NOW = Date.UTC(2030, 2, 4, 10, 0, 0);

type Harness = ReturnType<typeof convexTest>;

async function migrateTwice(t: Harness, migration: Parameters<typeof runToCompletion>[2]) {
  for (let pass = 0; pass < 2; pass++) {
    await t.run(async (ctx) => {
      await runToCompletion(ctx, components.migrations, migration);
    });
  }
}

const job = (ctx: MutationCtx, type: string) =>
  ctx.db.insert("jobs", {
    ownerId: OWNER, instanceId: INSTANCE, templateId: "tpl", type, state: "active", config: {}, runtime: {},
    unit: "daily", hour: 6, minute: 0, timezone: "UTC", nextRunAt: NOW, createdAt: NOW, updatedAt: NOW,
  });

const run = (ctx: MutationCtx, jobId: Id<"jobs">, status: "running" | "completed") =>
  ctx.db.insert("runs", { jobId, ownerId: OWNER, instanceId: INSTANCE, templateId: "tpl", agentName: "a", sessionKey: "s", status, createdAt: NOW, updatedAt: NOW });

const event = (ctx: MutationCtx, runId: Id<"runs">) =>
  ctx.db.insert("runReconcileEvents", { runId, decision: { type: "wait" }, createdAt: NOW });

/** Everything the scoring migrations must leave as it is. */
async function untouched(t: Harness) {
  return await t.run(async (ctx) => ({
    missions: await ctx.db.query("missions").collect(),
    schedules: await ctx.db.query("schedules").collect(),
    creativeFamilies: await ctx.db.query("creativeFamilies").collect(),
    contentPlans: await ctx.db.query("contentPlans").collect(),
  }));
}

async function seed(t: Harness) {
  return await t.run(async (ctx) => {
    const missionId = await ctx.db.insert("missions", { ownerId: OWNER, instanceId: INSTANCE, templateId: "tpl", type: "make_post", payload: {}, status: "done", createdAt: NOW, updatedAt: NOW });
    await ctx.db.insert("schedules", {
      ownerId: OWNER, instanceId: INSTANCE, templateId: "tpl", type: "make_post", payload: {},
      unit: "daily", hour: 6, minute: 0, timezone: "UTC", status: "active", nextRunAt: NOW, createdAt: NOW, updatedAt: NOW,
    });
    const familyId = await ctx.db.insert("creativeFamilies", { instanceId: INSTANCE, slug: "how-to", name: "How-to", description: "Step by step" });

    const scoring = await job(ctx, "source_scoring");
    const inFlight = await run(ctx, scoring, "running");
    const done = await run(ctx, scoring, "completed");
    await ctx.db.patch(scoring, { latestRunId: inFlight, runtime: { inFlightRunId: inFlight } });
    await event(ctx, inFlight);
    await event(ctx, done);

    const enrichment = await job(ctx, "source_enrichment");
    const review = await job(ctx, "strategic_review");
    const enrichmentRun = await run(ctx, enrichment, "completed");
    const enrichmentEvent = await event(ctx, enrichmentRun);
    await ctx.db.insert("contentPlans", { ownerId: OWNER, instanceId: INSTANCE, runId: enrichmentRun, periodStart: "2030-03-04", periodEnd: "2030-03-10", rationale: "Plan", status: "draft", createdAt: NOW });

    const loopId = await ctx.db.insert("marketingLoops", {
      instanceId: INSTANCE,
      chosenJobs: { source_enrichment: enrichment, source_scoring: scoring, strategic_review: review },
      createdAt: NOW, updatedAt: NOW,
    });

    const base = {
      instanceId: INSTANCE, ownerId: OWNER, templateId: "example/source", sourceId: "post", label: "Example source", family: "fam", status: "ready" as const,
      marketing: { summary: "about" }, analysis: { viewCount: 10 }, origin: "https://example.com/p", capturedAt: NOW, createdAt: NOW,
    };
    const scored = await ctx.db.insert("sources", {
      ...base, creativeFamilyId: familyId, scoring: { productFit: 1, replicability: 0.5, creativeStrength: 0.75, replicationScore: 0.8 }, scoreMissionId: missionId,
    });
    const unscored = await ctx.db.insert("sources", { ...base, label: "Never scored" });

    return { scoring, inFlight, done, enrichment, review, enrichmentRun, enrichmentEvent, loopId, scored, unscored };
  });
}

describe("migrations.clearSourceScores", () => {
  it("clears the scores and the score Mission claim of every Source, and nothing else", async () => {
    const t = convexTest(schema, modules);
    migrationsComponent.register(t);
    const ids = await seed(t);
    const before = await untouched(t);
    const unscoredBefore = await t.run((ctx) => ctx.db.get(ids.unscored));

    await migrateTwice(t, internal.migrations.clearSourceScores);

    await t.run(async (ctx) => {
      const source = (await ctx.db.get(ids.scored))!;
      expect(source).not.toHaveProperty("scoring");
      expect(source).not.toHaveProperty("scoreMissionId");
      expect(source).toMatchObject({ label: "Example source", status: "ready", analysis: { viewCount: 10 }, creativeFamilyId: expect.any(String) });
      expect(await ctx.db.get(ids.unscored)).toEqual(unscoredBefore);
    });
    expect(await untouched(t)).toEqual(before);
  });
});

describe("migrations.deleteSourceScoringJobs", () => {
  it("deletes the source_scoring Jobs with their Runs, in flight included, and their events, and leaves everything else", async () => {
    const t = convexTest(schema, modules);
    migrationsComponent.register(t);
    const ids = await seed(t);
    const before = await untouched(t);

    await migrateTwice(t, internal.migrations.deleteSourceScoringJobs);

    await t.run(async (ctx) => {
      expect(await ctx.db.get(ids.scoring)).toBeNull();
      expect(await ctx.db.get(ids.inFlight)).toBeNull();
      expect(await ctx.db.get(ids.done)).toBeNull();
      expect((await ctx.db.query("jobs").collect()).map((row) => row._id)).toEqual([ids.enrichment, ids.review]);
      expect((await ctx.db.query("runs").collect()).map((row) => row._id)).toEqual([ids.enrichmentRun]);
      expect((await ctx.db.query("runReconcileEvents").collect()).map((row) => row._id)).toEqual([ids.enrichmentEvent]);
      expect((await ctx.db.get(ids.loopId))!.chosenJobs).toMatchObject({ source_enrichment: ids.enrichment, strategic_review: ids.review });
    });
    expect(await untouched(t)).toEqual(before);
  });
});

describe("migrations.dropLoopScoringChoice", () => {
  it("removes the scoring choice from every Marketing Loop and keeps the other choices", async () => {
    const t = convexTest(schema, modules);
    migrationsComponent.register(t);
    const ids = await seed(t);
    const before = await untouched(t);

    await migrateTwice(t, internal.migrations.dropLoopScoringChoice);

    await t.run(async (ctx) => {
      expect((await ctx.db.get(ids.loopId))!.chosenJobs).toEqual({ source_enrichment: ids.enrichment, strategic_review: ids.review });
      expect(await ctx.db.get(ids.scoring)).not.toBeNull();
    });
    expect(await untouched(t)).toEqual(before);
  });
});
