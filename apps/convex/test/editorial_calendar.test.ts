import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import { api } from "../_generated/api";
import schema from "../schema";
import type { Id } from "../_generated/dataModel";
import { insertInstance } from "./instance_fixture";
import { D1 } from "./helpers/decisions.helpers";

// Issue #182: the Editorial Calendar read: approved Planned Contents of every plan of the Project, by date range.

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../editorial_calendar.ts": () => import("../editorial_calendar.js"),
};

const INSTANCE = "instance-cal";
const OTHER = "instance-cal-other";
const OWNER = { name: "Owner", email: "o@example.com", tokenIdentifier: "test|owner-cal", subject: "owner-cal" };
const STRANGER = { name: "S", email: "s@example.com", tokenIdentifier: "test|stranger-cal", subject: "stranger-cal" };

type T = ReturnType<typeof convexTest>;
let t: T;
let recipeId: Id<"productionRecipes">;

beforeEach(async () => {
  t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    const now = new Date().toISOString();
    await insertInstance(ctx, { jobId: "job-cal", status: "running", createdAt: now, openclawId: INSTANCE, updatedAt: now, userId: OWNER.subject });
    await insertInstance(ctx, { jobId: "job-cal-2", status: "running", createdAt: now, openclawId: OTHER, updatedAt: now, userId: STRANGER.subject });
    recipeId = await ctx.db.insert("productionRecipes", { instanceId: INSTANCE, templateId: "tpl", missionType: "make_video", name: "Reel recipe", description: "d" } as never);
  });
});
afterEach(() => undefined);

const owner = () => t.withIdentity(OWNER);

async function plan(periodStart: string, periodEnd: string, instanceId = INSTANCE) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const jobId = await ctx.db.insert("jobs", {
      ownerId: OWNER.subject, instanceId, templateId: "tpl", type: "custom", state: "active", config: {}, runtime: {},
      unit: "daily", hour: 6, minute: 0, timezone: "UTC", nextRunAt: now, createdAt: now, updatedAt: now,
    });
    const runId = await ctx.db.insert("runs", {
      jobId, ownerId: OWNER.subject, instanceId, templateId: "tpl", agentName: "planner", sessionKey: `s-${Math.random()}`,
      status: "running", createdAt: now, updatedAt: now,
    });
    // The plan's cycle runs from `periodStart` to `periodEnd` (UTC, the Project's timezone).
    const strategicCycleId = await ctx.db.insert("strategicCycles", {
      ownerId: OWNER.subject, instanceId, number: 1, status: "active", createdAt: now, approvedAt: now,
      startedAt: Date.parse(`${periodStart}T00:00:00Z`), expectedEndAt: Date.parse(`${periodEnd}T00:00:00Z`) + 86_400_000,
      configuration: { cycleDurationDays: 7, observationDays: 30, productionTargets: [], timezone: "UTC" },
    });
    return await ctx.db.insert("contentPlans", { ownerId: OWNER.subject, instanceId, runId, strategicCycleId, rationale: "r", decisions: [D1], status: "approved", createdAt: now });
  });
}

/** An approved content whose planned publication time is 09:00 UTC on `plannedAt`. */
const content = (planId: Id<"contentPlans">, { plannedAt = "2030-03-06", ...over }: Record<string, unknown> = {}) =>
  t.run((ctx) =>
    ctx.db.insert("plannedContents", {
      ownerId: OWNER.subject, instanceId: INSTANCE, planId, contentType: "video", missionType: "make_video", recipeId,
      publishTargets: ["social:example"], title: "A title", brief: "A brief", cycleDay: 1, plannedTime: "09:00", publishAt: Date.parse(`${plannedAt}T09:00:00Z`), decisionId: "d1",
      rationale: "Why", status: "approved", createdAt: 1, ...over,
    } as never),
  );

const range = { instanceId: INSTANCE, from: "2030-03-01", to: "2030-03-31" };

describe("editorial_calendar.range", () => {
  it("returns only approved contents, from several plans, ordered by date, with their plan", async () => {
    const a = await plan("2030-03-04", "2030-03-10");
    const b = await plan("2030-03-11", "2030-03-17");
    await content(a, { title: "Later", plannedAt: "2030-03-12" });
    await content(b, { title: "Sooner", plannedAt: "2030-03-05" });
    await content(a, { title: "Proposed", status: "proposed" });
    await content(a, { title: "Rejected", status: "rejected" });
    const days = await owner().query(api.editorial_calendar.range, range);
    expect(days.truncated).toBe(false);
    expect(days.items.map((c) => c.title)).toEqual(["Sooner", "Later"]);
    expect(days.items[0]).toMatchObject({ planId: b, plan: { cycleNumber: 1, periodStart: "2030-03-11", periodEnd: "2030-03-17" }, contentType: "video", publishTargets: ["social:example"], brief: "A brief" });
    expect(days.items[0]).not.toHaveProperty("ownerId");
  });

  it("resolves each publish target to its label, service and adapter", async () => {
    await t.run((ctx) => ctx.db.insert("publishers", { instanceId: INSTANCE, adapter: "example", url: "https://publisher.example.com", targets: [{ target: "social:example", channelService: "social", channelProfile: "handle1" }], updatedAt: 1 } as never));
    const a = await plan("2030-03-04", "2030-03-10");
    await content(a, { publishTargets: ["social:example", "gone:x"] });
    const [item] = (await owner().query(api.editorial_calendar.range, range)).items;
    expect(item.targets).toEqual([
      { target: "social:example", label: "@handle1", service: "social", adapter: "example" },
      { target: "gone:x", label: "gone:x" },
    ]);
    expect(item).not.toHaveProperty("creativeFamily");
  });

  it("bounds the range inclusively", async () => {
    const a = await plan("2030-03-04", "2030-03-10");
    await content(a, { title: "Before", plannedAt: "2030-02-28" });
    await content(a, { title: "First", plannedAt: "2030-03-01" });
    await content(a, { title: "Last", plannedAt: "2030-03-31" });
    await content(a, { title: "After", plannedAt: "2030-04-01" });
    expect((await owner().query(api.editorial_calendar.range, range)).items.map((c) => c.title)).toEqual(["First", "Last"]);
  });

  it("is empty for a stranger and does not leak other Projects", async () => {
    const a = await plan("2030-03-04", "2030-03-10");
    await content(a);
    expect(await t.withIdentity(STRANGER).query(api.editorial_calendar.range, range)).toEqual({ items: [], truncated: false });
    expect(await owner().query(api.editorial_calendar.range, { ...range, instanceId: OTHER })).toEqual({ items: [], truncated: false });
  });

  it("says when the range holds more contents than it returns", async () => {
    const a = await plan("2030-03-04", "2030-03-10");
    await t.run(async (ctx) => {
      for (let i = 0; i < 501; i++) {
        await ctx.db.insert("plannedContents", {
          ownerId: OWNER.subject, instanceId: INSTANCE, planId: a, contentType: "video", missionType: "make_video", recipeId,
          publishTargets: ["social:example"], title: `T${i}`, brief: "B", cycleDay: 1, plannedTime: "09:00", publishAt: Date.UTC(2030, 2, 6, 9), decisionId: "d1", rationale: "W", status: "approved", createdAt: 1,
        } as never);
      }
    });
    const result = await owner().query(api.editorial_calendar.range, range);
    expect(result.truncated).toBe(true);
    expect(result.items).toHaveLength(500);
  });
});
