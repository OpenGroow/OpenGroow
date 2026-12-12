import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import { api } from "../_generated/api";
import schema from "../schema";
import type { Id } from "../_generated/dataModel";
import { insertInstance } from "./instance_fixture";
import { installTemplateRegistry, loadFixtureTemplate } from "./helpers/template_registry.helpers";
import { D1 } from "./helpers/decisions.helpers";

// Issue #179: the dashboard reads of Content Plans (current draft with its contents, then the history).

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../content_plan_review.ts": () => import("../content_plan_review.js"),
};

const INSTANCE = "instance-cpv";
const OTHER_INSTANCE = "instance-cpv-other";
const TEMPLATE = "strategy-capable";
const OWNER = { name: "Owner", email: "o@example.com", tokenIdentifier: "test|owner-cpv", subject: "owner-cpv" };
const STRANGER = { name: "S", email: "s@example.com", tokenIdentifier: "test|stranger-cpv", subject: "stranger-cpv" };

const mission = (type: string, extra: Record<string, unknown> = {}) => ({ type, label: type, agentsMd: `${type}.md`, ...extra });
const producer = () => {
  const base = loadFixtureTemplate(TEMPLATE);
  return {
    ...base,
    manifest: {
      ...base.manifest, id: "producer-cpv", jobTypes: [],
      missionTypes: [mission("make_video", { publish: { kind: "video" } }), mission("make_tiktok", { publish: { kind: "video", platforms: ["tiktok"] } })],
    },
  } as unknown as ReturnType<typeof loadFixtureTemplate>;
};

type T = ReturnType<typeof convexTest>;
let t: T;
let restoreRegistry: () => void;
let recipeId: Id<"productionRecipes">;
let sourceId: Id<"sources">;

beforeEach(async () => {
  restoreRegistry = installTemplateRegistry([INSTANCE, OTHER_INSTANCE], [producer()]);
  t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    const now = new Date().toISOString();
    await insertInstance(ctx, { jobId: "job-cpv", status: "running", createdAt: now, openclawId: INSTANCE, updatedAt: now, userId: OWNER.subject });
    await insertInstance(ctx, { jobId: "job-cpv-2", status: "running", createdAt: now, openclawId: OTHER_INSTANCE, updatedAt: now, userId: STRANGER.subject });
    await ctx.db.insert("publishers", {
      instanceId: INSTANCE, adapter: "example", url: "https://publisher.example.com", updatedAt: 1,
      targets: [{ target: "social:example", channelService: "instagram" }, { target: "blog:example" }],
    } as never);
    recipeId = await ctx.db.insert("productionRecipes", { instanceId: INSTANCE, templateId: "producer-cpv", missionType: "make_video", name: "Reel recipe", description: "d" } as never);
    sourceId = await ctx.db.insert("sources", { instanceId: INSTANCE, ownerId: OWNER.subject, templateId: "producer-cpv", sourceId: "s", label: "Article 1", family: "f", marketing: {}, status: "ready", origin: "example", capturedAt: 1, createdAt: 1, analysis: {} } as never);
  });
});
afterEach(() => restoreRegistry());

const owner = () => t.withIdentity(OWNER);
const stranger = () => t.withIdentity(STRANGER);

async function plan(fields: { status?: "draft" | "approved" | "rejected"; createdAt?: number; instanceId?: string } = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const instanceId = fields.instanceId ?? INSTANCE;
    const status = fields.status ?? "draft";
    // An approved plan's cycle runs from 2030-03-05 to 2030-03-11; a draft's cycle has no dates yet.
    const dates = status === "approved" ? { approvedAt: now, startedAt: Date.UTC(2030, 2, 5), expectedEndAt: Date.UTC(2030, 2, 12) } : {};
    const strategicCycleId = await ctx.db.insert("strategicCycles", {
      ownerId: OWNER.subject, instanceId, number: 1, status: status === "approved" ? "active" : "preparing", createdAt: now, ...dates,
      configuration: { cycleDurationDays: 7, observationDays: 30, productionTargets: [], timezone: "UTC" },
    });
    const jobId = await ctx.db.insert("jobs", {
      ownerId: OWNER.subject, instanceId, templateId: "tpl", type: "custom", state: "active", config: {}, runtime: {},
      unit: "daily", hour: 6, minute: 0, timezone: "UTC", nextRunAt: now, createdAt: now, updatedAt: now,
    });
    const runId = await ctx.db.insert("runs", {
      jobId, ownerId: OWNER.subject, instanceId, templateId: "tpl", agentName: "planner", sessionKey: `s-${Math.random()}`,
      status: "running", createdAt: now, updatedAt: now,
    });
    return await ctx.db.insert("contentPlans", {
      ownerId: OWNER.subject, instanceId, runId, strategicCycleId,
      rationale: "## Why\n\nBecause.", decisions: [D1], status, createdAt: fields.createdAt ?? now,
    });
  });
}

const content = (planId: Id<"contentPlans">, over: Record<string, unknown> = {}) =>
  t.run((ctx) =>
    ctx.db.insert("plannedContents", {
      ownerId: OWNER.subject, instanceId: INSTANCE, planId, contentType: "video", missionType: "make_video", recipeId, sourceId,
      publishTargets: ["social:example"], title: "A title", brief: "A brief", cycleDay: 2, plannedTime: "09:00", decisionId: "d1",
      rationale: "Why", status: "proposed", createdAt: 1, ...over,
    } as never),
  );

describe("content_plan_review.current", () => {
  it("is null without a draft, and for a Project the caller does not own", async () => {
    expect(await owner().query(api.content_plan_review.current, { instanceId: INSTANCE })).toBeNull();
    await content(await plan());
    expect(await stranger().query(api.content_plan_review.current, { instanceId: INSTANCE })).toBeNull();
  });

  it("returns the draft with its contents, Recipe and Source resolved", async () => {
    const planId = await plan();
    await content(planId, { cycleDay: 4, title: "Later" });
    await content(planId, { cycleDay: 2, plannedTime: "18:00", title: "Sooner", decisionId: "d1" });
    const draft = (await owner().query(api.content_plan_review.current, { instanceId: INSTANCE }))!;
    expect(draft).toMatchObject({ cycle: { number: 1, status: "preparing", durationDays: 7 }, rationale: "## Why\n\nBecause.", status: "draft" });
    // Its cycle starts at approval: a draft has no dates, its contents a cycle day and a local time.
    expect(draft).not.toHaveProperty("periodStart");
    expect(draft.contents[0]).toMatchObject({ cycleDay: 2, plannedTime: "18:00" });
    expect(draft.contents[0]!.plannedAt).toBeUndefined();
    expect(draft).not.toHaveProperty("ownerId");
    expect(draft.contents.map((c) => c.title)).toEqual(["Sooner", "Later"]);
    expect(draft.contents[0]).toMatchObject({
      contentType: "video", decisionId: "d1", brief: "A brief", rationale: "Why",
      recipe: { id: recipeId, name: "Reel recipe" }, source: { id: sourceId, label: "Article 1" },
    });
    expect(draft.contents[0]).not.toHaveProperty("ownerId");
    expect(draft.quantities).toEqual([{ contentType: "video", count: 2 }]);
    // Its strategy, each decision with the reference later plans follow it by (issue #419).
    expect(draft.decisions).toEqual([{ ...D1, ref: "C1-d1" }]);
  });

  it("recomputes Publisher compatibility: a channel the capabilities do not state is flagged uncertain", async () => {
    await content(await plan());
    const draft = (await owner().query(api.content_plan_review.current, { instanceId: INSTANCE }))!;
    expect(draft.contents[0]!.publishTargets).toEqual([{ target: "social:example", uncertain: true, reason: expect.any(String), service: "instagram", adapter: "example", label: "@example" }]);
  });

  it("flags a destination removed since as unavailable rather than failing", async () => {
    await content(await plan(), { publishTargets: ["gone:example"] });
    const draft = (await owner().query(api.content_plan_review.current, { instanceId: INSTANCE }))!;
    expect(draft.contents[0]!.publishTargets).toEqual([{ target: "gone:example", uncertain: false, unavailable: true }]);
  });

  it("tolerates a Recipe or Source that is gone", async () => {
    await content(await plan());
    await t.run(async (ctx) => {
      await ctx.db.delete(sourceId);
      await ctx.db.delete(recipeId);
    });
    const draft = (await owner().query(api.content_plan_review.current, { instanceId: INSTANCE }))!;
    expect(draft.contents[0]).toMatchObject({ recipe: null, source: null });
  });
});

describe("content_plan_review.history", () => {
  it("lists approved and rejected plans, newest first, with counts, never the draft", async () => {
    const old = await plan({ status: "approved", createdAt: 10 });
    await content(old, { status: "approved" });
    await content(old, { status: "rejected" });
    await plan({ status: "rejected", createdAt: 20 });
    await plan({ status: "draft", createdAt: 30 });
    await plan({ status: "approved", createdAt: 40, instanceId: OTHER_INSTANCE });
    const history = await owner().query(api.content_plan_review.history, { instanceId: INSTANCE });
    expect(history.map((p) => [p.status, p.createdAt])).toEqual([["rejected", 20], ["approved", 10]]);
    expect(history[1]).toMatchObject({ cycle: { number: 1 }, periodStart: "2030-03-05", periodEnd: "2030-03-11", rationale: "## Why\n\nBecause.", counts: { total: 2, approved: 1, rejected: 1 } });
    expect(history[0]).not.toHaveProperty("ownerId");
    expect(await stranger().query(api.content_plan_review.history, { instanceId: INSTANCE })).toEqual([]);
  });
});

describe("content_plan_review.planDetail", () => {
  it("returns the contents of a decided plan by date, rejected ones included, with references resolved", async () => {
    const planId = await plan({ status: "approved" });
    await content(planId, { cycleDay: 4, title: "Later", status: "approved", publishAt: Date.UTC(2030, 2, 8, 9) });
    await content(planId, { cycleDay: 2, title: "Sooner", status: "rejected" });
    const contents = (await owner().query(api.content_plan_review.planDetail, { planId }))!;
    expect(contents.map((c) => [c.title, c.status])).toEqual([["Sooner", "rejected"], ["Later", "approved"]]);
    expect(contents[0]).toMatchObject({
      recipe: { id: recipeId, name: "Reel recipe" }, source: { id: sourceId, label: "Article 1" },
      publishTargets: [{ target: "social:example", uncertain: true, reason: expect.any(String), service: "instagram", adapter: "example", label: "@example" }],
    });
    expect(contents[0]).not.toHaveProperty("ownerId");
  });

  it("is null for a stranger", async () => {
    const planId = await plan({ status: "rejected" });
    await content(planId);
    expect(await stranger().query(api.content_plan_review.planDetail, { planId })).toBeNull();
  });

  it("is null for a plan that no longer exists", async () => {
    const planId = await plan({ status: "rejected" });
    await t.run((ctx) => ctx.db.delete(planId));
    expect(await owner().query(api.content_plan_review.planDetail, { planId })).toBeNull();
  });
});

describe("Unmet targets of an approved plan (ADR-108, issue #421)", () => {
  /** A Mission of the content, in the given status, linked as its production. */
  const produced = async (contentId: Id<"plannedContents">, status: string) =>
    t.run(async (ctx) => {
      const missionId = await ctx.db.insert("missions", {
        ownerId: OWNER.subject, instanceId: INSTANCE, templateId: "producer-cpv", type: "make_video", payload: {}, status, createdAt: 1, updatedAt: 1,
      } as never);
      await ctx.db.patch(contentId, { production: { startedAt: 1, missionId, trigger: "automatic" } });
      return missionId;
    });
  const setCycle = (planId: Id<"contentPlans">, status: "active" | "closed") =>
    t.run(async (ctx) => ctx.db.patch((await ctx.db.get(planId))!.strategicCycleId, { status }));
  const unmetOf = async (planId: Id<"contentPlans">) =>
    Object.fromEntries((await owner().query(api.content_plan_review.planDetail, { planId }))!.map((c) => [c.title, c.unmet ?? null]));

  it("while the cycle runs: only a stopped Mission and a cancelled content are Unmet, with their reason", async () => {
    const planId = await plan({ status: "approved" });
    await content(planId, { title: "Waiting", status: "approved" });
    await produced(await content(planId, { title: "Producing", status: "approved" }), "doing");
    await produced(await content(planId, { title: "Stopped", status: "approved" }), "cancelled");
    await content(planId, { title: "Cancelled", status: "cancelled" });
    expect(await unmetOf(planId)).toEqual({
      Waiting: null,
      Producing: null,
      Stopped: { reason: "stopped", message: "Its Mission was stopped." },
      Cancelled: { reason: "cancelled", message: "Cancelled with its cycle." },
    });
  });

  it("once the cycle is closed: every content not published is Unmet, with its reason", async () => {
    const planId = await plan({ status: "approved" });
    await content(planId, { title: "Never started", status: "approved" });
    const deleted = await produced(await content(planId, { title: "Mission gone", status: "approved" }), "todo");
    await t.run((ctx) => ctx.db.delete(deleted));
    await produced(await content(planId, { title: "In review", status: "approved" }), "to_validate");
    await produced(await content(planId, { title: "Failed", status: "approved" }), "failed");
    await produced(await content(planId, { title: "Approved", status: "approved" }), "approved");
    await produced(await content(planId, { title: "Published", status: "approved" }), "done");
    await content(planId, { title: "Removed", status: "rejected" });
    await setCycle(planId, "closed");
    expect(await unmetOf(planId)).toEqual({
      "Never started": { reason: "not_produced", message: "It was never produced." },
      "Mission gone": { reason: "not_produced", message: "It was never produced." },
      "In review": { reason: "not_approved", message: "Its deliverable was never approved." },
      Failed: { reason: "not_approved", message: "Its deliverable was never approved." },
      Approved: { reason: "not_published", message: "It was approved but not published within its cycle." },
      Published: null,
      Removed: null,
    });
  });
});
