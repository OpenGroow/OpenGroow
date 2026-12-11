import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api } from "../_generated/api";
import schema from "../schema";
import type { Doc, Id } from "../_generated/dataModel";
import { insertInstance } from "./instance_fixture";
import { D1 } from "./helpers/decisions.helpers";

// Issue #357 (ADR-100): cancelling an approved Planned Content whose production has not started.

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../content_plan_review.ts": () => import("../content_plan_review.js"),
  "../editorial_calendar.ts": () => import("../editorial_calendar.js"),
  "../planned_content_cancel.ts": () => import("../planned_content_cancel.js"),
};

const INSTANCE = "instance-cancel";
const OWNER = { name: "Owner", email: "o@example.com", tokenIdentifier: "test|owner-cancel", subject: "owner-cancel" };
const STRANGER = { name: "S", email: "s@example.com", tokenIdentifier: "test|stranger-cancel", subject: "stranger-cancel" };
const NOW = Date.UTC(2030, 2, 4, 10, 0, 0);

let t: ReturnType<typeof convexTest>;
let planId: Id<"contentPlans">;
let recipeId: Id<"productionRecipes">;
let missionId: Id<"missions">;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    const now = new Date(NOW).toISOString();
    await insertInstance(ctx, { jobId: "job-cancel", status: "running", createdAt: now, openclawId: INSTANCE, updatedAt: now, userId: OWNER.subject });
    recipeId = await ctx.db.insert("productionRecipes", { instanceId: INSTANCE, templateId: "tpl", missionType: "make_video", name: "R", description: "d" } as never);
    const jobId = await ctx.db.insert("jobs", {
      ownerId: OWNER.subject, instanceId: INSTANCE, templateId: "tpl", type: "custom", state: "active", config: {}, runtime: {},
      unit: "daily", hour: 6, minute: 0, timezone: "UTC", nextRunAt: NOW, createdAt: NOW, updatedAt: NOW,
    });
    const runId = await ctx.db.insert("runs", { jobId, ownerId: OWNER.subject, instanceId: INSTANCE, templateId: "tpl", agentName: "planner", sessionKey: "s", status: "completed", createdAt: NOW, updatedAt: NOW });
    const strategicCycleId = await ctx.db.insert("strategicCycles", {
      ownerId: OWNER.subject, instanceId: INSTANCE, number: 1, status: "active", createdAt: NOW, approvedAt: NOW,
      startedAt: Date.UTC(2030, 2, 5), expectedEndAt: Date.UTC(2030, 2, 12),
      configuration: { cycleDurationDays: 7, observationDays: 30, productionTargets: [], timezone: "UTC" },
    });
    planId = await ctx.db.insert("contentPlans", { ownerId: OWNER.subject, instanceId: INSTANCE, runId, strategicCycleId, rationale: "r", decisions: [D1], status: "approved", createdAt: NOW });
    missionId = await ctx.db.insert("missions", { ownerId: OWNER.subject, instanceId: INSTANCE, templateId: "tpl", type: "make_video", payload: {}, status: "doing", createdAt: NOW, updatedAt: NOW } as never);
  });
});
afterEach(() => {
  vi.useRealTimers();
});

const owner = () => t.withIdentity(OWNER);

const content = (over: Partial<Doc<"plannedContents">> = {}) =>
  t.run((ctx) =>
    ctx.db.insert("plannedContents", {
      ownerId: OWNER.subject, instanceId: INSTANCE, planId, contentType: "video", missionType: "make_video", recipeId,
      publishTargets: [], title: "T", brief: "B", cycleDay: 2, plannedTime: "09:00", publishAt: Date.UTC(2030, 2, 6, 9), decisionId: "d1", rationale: "W", status: "approved", createdAt: 1, ...over,
    }),
  );

const detail = async () => (await owner().query(api.content_plan_review.planDetail, { planId }))!;
const upcoming = async () => (await owner().query(api.editorial_calendar.range, { instanceId: INSTANCE, from: "2030-03-01", to: "2030-03-31" })).items;

describe("planned_content_cancel.cancel", () => {
  it("cancels an approved content: shown as cancelled in the plan, gone from the calendar", async () => {
    const contentId = await content();

    await owner().mutation(api.planned_content_cancel.cancel, { contentId });

    expect(await detail()).toMatchObject([{ _id: contentId, status: "cancelled" }]);
    expect(await upcoming()).toEqual([]);
    expect(await t.run((ctx) => ctx.db.get(contentId))).toMatchObject({ cancelledAt: NOW });
  });

  it("refuses a started content, even once its Mission is deleted", async () => {
    const production = { startedAt: NOW - 1000, missionId, trigger: "manual" as const };
    const contentId = await content({ production });
    await expect(owner().mutation(api.planned_content_cancel.cancel, { contentId })).rejects.toThrow(/production has started/i);
    await t.run((ctx) => ctx.db.delete(missionId));
    await expect(owner().mutation(api.planned_content_cancel.cancel, { contentId })).rejects.toThrow(/production has started/i);
    expect(await detail()).toMatchObject([{ status: "approved", production }]);
  });

  it("refuses a content that is not approved", async () => {
    for (const status of ["proposed", "rejected", "cancelled"] as const) {
      const contentId = await content({ status });
      await expect(owner().mutation(api.planned_content_cancel.cancel, { contentId })).rejects.toThrow(/Only an approved/);
    }
  });

  it("is refused for a stranger", async () => {
    const contentId = await content();
    await expect(t.withIdentity(STRANGER).mutation(api.planned_content_cancel.cancel, { contentId })).rejects.toThrow(/Forbidden/);
    expect(await detail()).toMatchObject([{ status: "approved" }]);
  });
});

describe("the production record", () => {
  it("keeps the former starts", async () => {
    const production = {
      startedAt: NOW, missionId, trigger: "manual" as const,
      previous: [{ startedAt: NOW - 5000, missionId, trigger: "automatic" as const }],
    };
    await content({ production, startError: { message: "The Agent is not active.", fix: "agent" } });
    expect(await detail()).toMatchObject([{ production }]);
  });
});
