import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api } from "../_generated/api";
import schema from "../schema";
import type { Id } from "../_generated/dataModel";
import { insertInstance } from "./instance_fixture";
import { installTemplateRegistry, loadFixtureTemplate } from "./helpers/template_registry.helpers";
import { D1 } from "./helpers/decisions.helpers";

// Issue #181, #416: approving or rejecting a whole Content Plan of a Strategic Cycle, atomically (ADR-086, ADR-108).

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../content_plan_decision.ts": () => import("../content_plan_decision.js"),
  "../strategic_cycles.ts": () => import("../strategic_cycles.js"),
};

const INSTANCE = "instance-cpd";
const TEMPLATE = "producer-cpd";
const OWNER = { name: "Owner", email: "o@example.com", tokenIdentifier: "test|owner-cpd", subject: "owner-cpd" };
const STRANGER = { name: "S", email: "s@example.com", tokenIdentifier: "test|stranger-cpd", subject: "stranger-cpd" };
const NOW = Date.UTC(2030, 2, 4, 10, 0, 0);

const mission = (type: string, extra: Record<string, unknown> = {}) => ({ type, label: type, agentsMd: `${type}.md`, kind: "creative", ...extra });
const producer = () => {
  const base = loadFixtureTemplate("strategy-capable");
  return {
    ...base,
    manifest: { ...base.manifest, id: TEMPLATE, jobTypes: [], missionTypes: [mission("make_video", { publish: { kind: "video" } })] },
  } as unknown as ReturnType<typeof loadFixtureTemplate>;
};

type T = ReturnType<typeof convexTest>;
let t: T;
let restoreRegistry: () => void;
let recipeId: Id<"productionRecipes">;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  restoreRegistry = installTemplateRegistry([INSTANCE], [producer()]);
  t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    const now = new Date(NOW).toISOString();
    await insertInstance(ctx, { jobId: "job-cpd", status: "running", createdAt: now, openclawId: INSTANCE, updatedAt: now, userId: OWNER.subject });
    await ctx.db.insert("publishers", {
      instanceId: INSTANCE, adapter: "example", url: "https://publisher.example.com", updatedAt: 1,
      targets: [{ target: "social:example", channelService: "instagram" }],
    } as never);
    await ctx.db.insert("projectAgents", { instanceId: INSTANCE, templateId: TEMPLATE, status: "active", workspaceKey: "ws", openclawAgentName: "a", mcpServerKeys: [], createdAt: NOW, updatedAt: NOW } as never);
    recipeId = await ctx.db.insert("productionRecipes", { instanceId: INSTANCE, templateId: TEMPLATE, missionType: "make_video", name: "R", description: "d" } as never);
  });
});
afterEach(() => {
  restoreRegistry();
  vi.useRealTimers();
});

const owner = () => t.withIdentity(OWNER);

async function plan(over: { target?: number } = {}) {
  return await t.run(async (ctx) => {
    const strategicCycleId = await ctx.db.insert("strategicCycles", {
      ownerId: OWNER.subject, instanceId: INSTANCE, number: 1, status: "preparing", createdAt: NOW,
      configuration: { cycleDurationDays: 7, observationDays: 30, productionTargets: [], timezone: "UTC" },
    });
    const jobId = await ctx.db.insert("jobs", {
      ownerId: OWNER.subject, instanceId: INSTANCE, templateId: "tpl", type: "custom", state: "active", config: {}, runtime: {},
      unit: "daily", hour: 6, minute: 0, timezone: "UTC", nextRunAt: NOW, createdAt: NOW, updatedAt: NOW,
    });
    const target = over.target ?? 2;
    const runId = await ctx.db.insert("runs", {
      jobId, ownerId: OWNER.subject, instanceId: INSTANCE, templateId: "tpl", agentName: "planner", sessionKey: "s", status: "running", createdAt: NOW, updatedAt: NOW,
      contentPlanning: { strategicCycleId, targets: [{ contentType: "video", target, publishTargets: ["social:example"] }], ignored: [] },
    } as never);
    return await ctx.db.insert("contentPlans", { ownerId: OWNER.subject, instanceId: INSTANCE, runId, strategicCycleId, rationale: "r", decisions: [D1], status: "draft", createdAt: NOW });
  });
}

const content = (planId: Id<"contentPlans">, over: Record<string, unknown> = {}) =>
  t.run((ctx) =>
    ctx.db.insert("plannedContents", {
      ownerId: OWNER.subject, instanceId: INSTANCE, planId, contentType: "video", missionType: "make_video", recipeId,
      publishTargets: ["social:example"], title: "T", brief: "B", cycleDay: 2, plannedTime: "09:00", decisionId: "d1", rationale: "W", status: "proposed", createdAt: 1, ...over,
    } as never),
  );

const statuses = (planId: Id<"contentPlans">) =>
  t.run(async (ctx) => ({
    plan: (await ctx.db.get(planId))!.status,
    contents: (await ctx.db.query("plannedContents").collect()).filter((c) => c.planId === planId).map((c) => c.status),
  }));

describe("content_plan_decision.approve", () => {
  it("approves the plan and its retained contents, below the targets, creating no Mission", async () => {
    const planId = await plan({ target: 3 });
    await content(planId);
    await content(planId, { status: "rejected" });
    const result = await owner().mutation(api.content_plan_decision.approve, { planId });
    expect(result).toEqual({ ok: true });
    expect(await statuses(planId)).toEqual({ plan: "approved", contents: ["approved", "rejected"] });
    expect(await t.run((ctx) => ctx.db.query("missions").collect())).toHaveLength(0);
  });

  it("is refused for a stranger", async () => {
    const planId = await plan();
    await content(planId);
    await expect(t.withIdentity(STRANGER).mutation(api.content_plan_decision.approve, { planId })).rejects.toThrow(/Forbidden/);
  });

  it("is refused without a retained content", async () => {
    const planId = await plan();
    await content(planId, { status: "rejected" });
    const result = await owner().mutation(api.content_plan_decision.approve, { planId });
    expect(result).toMatchObject({ ok: false, reason: "no_content" });
    expect((await statuses(planId)).plan).toBe("draft");
  });

  it("is refused when its cycle is no longer being prepared", async () => {
    const planId = await plan();
    await content(planId);
    await t.run(async (ctx) => ctx.db.patch((await ctx.db.get(planId))!.strategicCycleId, { status: "cancelled" }));
    expect(await owner().mutation(api.content_plan_decision.approve, { planId })).toMatchObject({ ok: false, reason: "not_preparing" });
    expect((await statuses(planId)).plan).toBe("draft");
  });

  it("is refused when every Publish target of a retained content was removed since dispatch", async () => {
    const planId = await plan();
    await content(planId, { publishTargets: ["gone:example"] });
    const result = await owner().mutation(api.content_plan_decision.approve, { planId });
    expect(result).toMatchObject({ ok: false, reason: "invalid" });
    expect((result as { message: string }).message).toMatch(/Publish target/);
    expect((await statuses(planId)).plan).toBe("draft");
  });

  it("is refused when the Recipe was deleted", async () => {
    const planId = await plan();
    await content(planId);
    await t.run((ctx) => ctx.db.delete(recipeId));
    expect(await owner().mutation(api.content_plan_decision.approve, { planId })).toMatchObject({ ok: false, reason: "invalid" });
    expect((await statuses(planId)).plan).toBe("draft");
  });

  it("is refused when the retained contents exceed the cycle's target", async () => {
    const planId = await plan({ target: 1 });
    await content(planId);
    await content(planId);
    expect(await owner().mutation(api.content_plan_decision.approve, { planId })).toMatchObject({
      ok: false, reason: "over_quota", message: 'Content Type "video": 2 contents retained but the cycle\'s target is 1.',
    });
  });

  it("cannot decide a plan twice, and two concurrent approvals leave one decision", async () => {
    const planId = await plan();
    await content(planId);
    const results = await Promise.all([
      owner().mutation(api.content_plan_decision.approve, { planId }),
      owner().mutation(api.content_plan_decision.approve, { planId }),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => !r.ok)).toMatchObject({ reason: "not_draft" });
    expect(await owner().mutation(api.content_plan_decision.reject, { planId })).toMatchObject({ ok: false, reason: "not_draft" });
  });
});

describe("content_plan_decision.reject", () => {
  it("rejects the plan and its proposed contents, then a new draft may exist", async () => {
    const planId = await plan();
    await content(planId);
    expect(await owner().mutation(api.content_plan_decision.reject, { planId })).toEqual({ ok: true });
    expect(await statuses(planId)).toEqual({ plan: "rejected", contents: ["rejected"] });
    expect((await t.run((ctx) => ctx.db.query("contentPlans").collect())).filter((p) => p.status === "draft")).toHaveLength(0);
  });
});

describe("approving after the reference plan changed", () => {
  it("is refused when the draft does not follow the plan that became the reference", async () => {
    const planId = await plan();
    await content(planId);
    // An earlier cycle that is now the reference: the draft, planned against another one, follows none of its decisions.
    await t.run(async (ctx) => {
      const runId = (await ctx.db.get(planId))!.runId;
      const strategicCycleId = await ctx.db.insert("strategicCycles", {
        ownerId: OWNER.subject, instanceId: INSTANCE, number: 0, status: "closed", createdAt: 1,
        configuration: { cycleDurationDays: 7, observationDays: 30, productionTargets: [], timezone: "UTC" },
      });
      await ctx.db.insert("contentPlans", { ownerId: OWNER.subject, instanceId: INSTANCE, runId, strategicCycleId, rationale: "r", decisions: [{ ...D1, id: "d9" }], status: "approved", createdAt: 1 });
    });
    const result = await owner().mutation(api.content_plan_decision.approve, { planId });
    expect(result).toMatchObject({ ok: false, reason: "stale", message: expect.stringMatching(/reference plan changed/) });
  });
});
