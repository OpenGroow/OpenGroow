import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import { api } from "../_generated/api";
import schema from "../schema";
import type { Id } from "../_generated/dataModel";
import { insertInstance } from "./instance_fixture";
import { installTemplateRegistry, loadFixtureTemplate } from "./helpers/template_registry.helpers";
import { D1 } from "./helpers/decisions.helpers";

// Issue #180: editing a draft Content Plan (title, brief, date, Recipe, Publish targets) and removing proposals.

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../content_plan_review.ts": () => import("../content_plan_review.js"),
  "../content_plan_edit.ts": () => import("../content_plan_edit.js"),
};

const INSTANCE = "instance-cpe";
const OTHER_INSTANCE = "instance-cpe-other";
const TEMPLATE = "strategy-capable";
const OWNER = { name: "Owner", email: "o@example.com", tokenIdentifier: "test|owner-cpe", subject: "owner-cpe" };
const STRANGER = { name: "S", email: "s@example.com", tokenIdentifier: "test|stranger-cpe", subject: "stranger-cpe" };

const mission = (type: string, extra: Record<string, unknown> = {}) => ({ type, label: type, agentsMd: `${type}.md`, kind: "creative", ...extra });
const producer = () => {
  const base = loadFixtureTemplate(TEMPLATE);
  return {
    ...base,
    manifest: {
      ...base.manifest, id: "producer-cpe", jobTypes: [],
      missionTypes: [mission("make_video", { publish: { kind: "video" } }), mission("make_post", { publish: { kind: "image" } }), mission("make_sourced", { publish: { kind: "video" }, contextProviders: ["observation-production-source"] }), mission("make_tiktok", { publish: { kind: "video", platforms: ["tiktok"] } })],
    },
  } as unknown as ReturnType<typeof loadFixtureTemplate>;
};

type T = ReturnType<typeof convexTest>;
let t: T;
let restoreRegistry: () => void;
let familyId: Id<"creativeFamilies">;
let recipeId: Id<"productionRecipes">;
let sourceId: Id<"sources">;

beforeEach(async () => {
  restoreRegistry = installTemplateRegistry([INSTANCE, OTHER_INSTANCE], [producer()]);
  t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    const now = new Date().toISOString();
    await insertInstance(ctx, { jobId: "job-cpe", status: "running", createdAt: now, openclawId: INSTANCE, updatedAt: now, userId: OWNER.subject });
    await insertInstance(ctx, { jobId: "job-cpe-2", status: "running", createdAt: now, openclawId: OTHER_INSTANCE, updatedAt: now, userId: STRANGER.subject });
    await ctx.db.insert("publishers", {
      instanceId: INSTANCE, adapter: "example", url: "https://publisher.example.com", updatedAt: 1,
      targets: [{ target: "social:example", channelService: "instagram" }, { target: "blog:example" }],
    } as never);
    await ctx.db.insert("projectAgents", { instanceId: INSTANCE, templateId: "producer-cpe", status: "active", mcpServerKeys: [], createdAt: 1, updatedAt: 1 });
    familyId = await ctx.db.insert("creativeFamilies", { instanceId: INSTANCE, slug: "f", name: "Reaction", description: "d" });
    recipeId = await ctx.db.insert("productionRecipes", { instanceId: INSTANCE, templateId: "producer-cpe", missionType: "make_video", name: "Reel recipe", description: "d" } as never);
    sourceId = await ctx.db.insert("sources", { instanceId: INSTANCE, ownerId: OWNER.subject, templateId: "producer-cpe", sourceId: "s", label: "Article 1", family: "f", marketing: {}, status: "ready", origin: "example", capturedAt: 1, createdAt: 1, analysis: {} } as never);
  });
});
afterEach(() => restoreRegistry());

const owner = () => t.withIdentity(OWNER);
const stranger = () => t.withIdentity(STRANGER);

async function plan(fields: { status?: "draft" | "approved" | "rejected" } = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const strategicCycleId = await ctx.db.insert("strategicCycles", {
      ownerId: OWNER.subject, instanceId: INSTANCE, number: 1, status: "preparing", createdAt: now,
      configuration: { cycleDurationDays: 7, observationDays: 30, productionTargets: [], timezone: "UTC" },
    });
    const jobId = await ctx.db.insert("jobs", {
      ownerId: OWNER.subject, instanceId: INSTANCE, templateId: "tpl", type: "custom", state: "active", config: {}, runtime: {},
      unit: "daily", hour: 6, minute: 0, timezone: "UTC", nextRunAt: now, createdAt: now, updatedAt: now,
    });
    const runId = await ctx.db.insert("runs", {
      jobId, ownerId: OWNER.subject, instanceId: INSTANCE, templateId: "tpl", agentName: "planner", sessionKey: `s-${Math.random()}`,
      status: "running", createdAt: now, updatedAt: now,
      contentPlanning: { strategicCycleId, targets: [{ contentType: "video", target: 5, publishTargets: ["social:example"] }], ignored: [] },
    } as never);
    return await ctx.db.insert("contentPlans", {
      ownerId: OWNER.subject, instanceId: INSTANCE, runId, strategicCycleId,
      rationale: "Because.", decisions: [D1], status: fields.status ?? "draft", createdAt: now,
    });
  });
}

const content = (planId: Id<"contentPlans">, over: Record<string, unknown> = {}) =>
  t.run((ctx) =>
    ctx.db.insert("plannedContents", {
      ownerId: OWNER.subject, instanceId: INSTANCE, planId, contentType: "video", missionType: "make_video", recipeId, sourceId,
      publishTargets: ["social:example", "blog:example"], title: "A title", brief: "A brief", cycleDay: 2, plannedTime: "09:00", decisionId: "d1",
      rationale: "Why", status: "proposed", createdAt: 1, ...over,
    } as never),
  );
const row = (id: Id<"plannedContents">) => t.run((ctx) => ctx.db.get(id));
const IMMUTABLE = "An approved Content Plan cannot be changed: no content is added, removed or edited, and its times and Publish targets are fixed.";

describe("content_plan_edit.update", () => {
  it("edits the title, brief and cycle day, and leaves the rest untouched", async () => {
    const id = await content(await plan());
    await owner().mutation(api.content_plan_edit.update, { contentId: id, title: "New title", brief: "New brief", cycleDay: 5 });
    expect(await row(id)).toMatchObject({ title: "New title", brief: "New brief", cycleDay: 5, recipeId, publishTargets: ["social:example", "blog:example"], decisionId: "d1" });
  });

  it("edits the time, written HH:MM", async () => {
    const id = await content(await plan());
    await owner().mutation(api.content_plan_edit.update, { contentId: id, plannedTime: "07:45" });
    expect(await row(id)).toMatchObject({ cycleDay: 2, plannedTime: "07:45" });
    await expect(owner().mutation(api.content_plan_edit.update, { contentId: id, plannedTime: "25:00" })).rejects.toThrow(/HH:MM/);
  });

  it("refuses an empty or too long title and brief", async () => {
    const id = await content(await plan());
    await expect(owner().mutation(api.content_plan_edit.update, { contentId: id, title: "  " })).rejects.toThrow(/title/);
    await expect(owner().mutation(api.content_plan_edit.update, { contentId: id, title: "x".repeat(201) })).rejects.toThrow(/title/);
    await expect(owner().mutation(api.content_plan_edit.update, { contentId: id, brief: "" })).rejects.toThrow(/brief/);
    await expect(owner().mutation(api.content_plan_edit.update, { contentId: id, brief: "x".repeat(4001) })).rejects.toThrow(/brief/);
  });

  it("refuses a day outside the cycle", async () => {
    const id = await content(await plan());
    for (const cycleDay of [0, 8, 2.5]) {
      await expect(owner().mutation(api.content_plan_edit.update, { contentId: id, cycleDay })).rejects.toThrow("The day must be a day of the cycle, from 1 to 7.");
    }
  });

  it("changes the Recipe to another Recipe of the same Mission type only", async () => {
    const id = await content(await plan());
    const other = await t.run(async (ctx) => ({
      same: await ctx.db.insert("productionRecipes", { instanceId: INSTANCE, templateId: "producer-cpe", missionType: "make_video", name: "Other", description: "d" } as never),
      otherType: await ctx.db.insert("productionRecipes", { instanceId: INSTANCE, templateId: "producer-cpe", missionType: "make_tiktok", name: "Tok", description: "d" } as never),
      foreign: await ctx.db.insert("productionRecipes", { instanceId: OTHER_INSTANCE, templateId: "producer-cpe", missionType: "make_video", name: "F", description: "d" } as never),
    }));
    await expect(owner().mutation(api.content_plan_edit.update, { contentId: id, recipeId: other.otherType })).rejects.toThrow(/Mission type/);
    await expect(owner().mutation(api.content_plan_edit.update, { contentId: id, recipeId: other.foreign })).rejects.toThrow(/Recipe of this Project/);
    expect((await row(id))!.recipeId).toBe(recipeId);
    await owner().mutation(api.content_plan_edit.update, { contentId: id, recipeId: other.same });
    expect((await row(id))!.recipeId).toBe(other.same);
    const options = await owner().query(api.content_plan_edit.recipeOptions, { contentId: id });
    expect(options.map((o) => o.name).sort()).toEqual(["Other", "Reel recipe"]);
    expect(await stranger().query(api.content_plan_edit.recipeOptions, { contentId: id })).toEqual([]);
  });

  it("applies the persistence rules to a new Recipe: a Mission type that needs a Source keeps requiring one", async () => {
    const id = await content(await plan(), { missionType: "make_sourced", sourceId: undefined });
    const sourced = await t.run((ctx) => ctx.db.insert("productionRecipes", { instanceId: INSTANCE, templateId: "producer-cpe", missionType: "make_sourced", name: "Sourced", description: "d" } as never));
    await expect(owner().mutation(api.content_plan_edit.update, { contentId: id, recipeId: sourced })).rejects.toThrow(/needs a Source/);
    const withSource = await content(await plan(), { missionType: "make_sourced", sourceId });
    await owner().mutation(api.content_plan_edit.update, { contentId: withSource, recipeId: sourced });
    expect((await row(withSource))!.recipeId).toBe(sourced);
  });

  it("refuses a Recipe whose Content Type has no Production target in the plan", async () => {
    const id = await content(await plan(), { missionType: "make_post", contentType: "image" });
    const post = await t.run((ctx) => ctx.db.insert("productionRecipes", { instanceId: INSTANCE, templateId: "producer-cpe", missionType: "make_post", name: "Post", description: "d" } as never));
    await expect(owner().mutation(api.content_plan_edit.update, { contentId: id, recipeId: post })).rejects.toThrow(/Content Type "image" has no Production target/);
  });

  it("refuses to remove the Publish targets that are still available, leaving only gone channels", async () => {
    const id = await content(await plan(), { publishTargets: ["social:example", "gone:example"] });
    await expect(owner().mutation(api.content_plan_edit.update, { contentId: id, publishTargets: ["gone:example"] })).rejects.toThrow(/still available/);
    expect((await row(id))!.publishTargets).toEqual(["social:example", "gone:example"]);
  });

  it("lets Publish targets shrink, never grow, and never be emptied", async () => {
    const id = await content(await plan(), { publishTargets: ["social:example", "blog:example"] });
    await expect(owner().mutation(api.content_plan_edit.update, { contentId: id, publishTargets: ["social:example", "other:example"] })).rejects.toThrow(/only be removed/);
    await expect(owner().mutation(api.content_plan_edit.update, { contentId: id, publishTargets: [] })).rejects.toThrow(/at least one/);
    await owner().mutation(api.content_plan_edit.update, { contentId: id, publishTargets: ["blog:example"] });
    expect((await row(id))!.publishTargets).toEqual(["blog:example"]);
    await expect(owner().mutation(api.content_plan_edit.update, { contentId: id, publishTargets: ["social:example"] })).rejects.toThrow(/only be removed/);
  });

  it("is refused outside a draft, for a removed proposal, and for another owner", async () => {
    const approved = await content(await plan({ status: "approved" }), { status: "approved" });
    // Immutable once approved (ADR-108, issue #421): no title, time, Recipe or Publish target changes, with the reason.
    for (const edit of [{ title: "x" }, { cycleDay: 3 }, { plannedTime: "10:00" }, { recipeId }, { publishTargets: ["blog:example"] }]) {
      await expect(owner().mutation(api.content_plan_edit.update, { contentId: approved, ...edit })).rejects.toThrow(IMMUTABLE);
    }
    expect((await row(approved))!).toMatchObject({ title: "A title", cycleDay: 2, plannedTime: "09:00", publishTargets: ["social:example", "blog:example"] });
    const rejectedPlan = await content(await plan({ status: "rejected" }), { status: "rejected" });
    await expect(owner().mutation(api.content_plan_edit.update, { contentId: rejectedPlan, title: "x" })).rejects.toThrow(/draft/);
    const draft = await plan();
    const removed = await content(draft, { status: "rejected" });
    await expect(owner().mutation(api.content_plan_edit.update, { contentId: removed, title: "x" })).rejects.toThrow(/removed/);
    const mine = await content(draft);
    await expect(stranger().mutation(api.content_plan_edit.update, { contentId: mine, title: "x" })).rejects.toThrow(/Forbidden/);
    expect((await row(mine))!.title).toBe("A title");
  });
});

describe("content_plan_edit.remove", () => {
  it("rejects the proposal, keeps it, and excludes it from the draft counts", async () => {
    const planId = await plan();
    const id = await content(planId);
    await content(planId, { decisionId: "d1" });
    await owner().mutation(api.content_plan_edit.remove, { contentId: id });
    expect((await row(id))!.status).toBe("rejected");
    const draft = (await owner().query(api.content_plan_review.current, { instanceId: INSTANCE }))!;
    expect(draft.contents.map((c) => c.status).sort()).toEqual(["proposed", "rejected"]);
    expect(draft.quantities).toEqual([{ contentType: "video", count: 1 }]);
  });

  it("is refused outside a draft and for another owner", async () => {
    const approved = await content(await plan({ status: "approved" }), { status: "approved" });
    await expect(owner().mutation(api.content_plan_edit.remove, { contentId: approved })).rejects.toThrow(IMMUTABLE);
    expect((await row(approved))!.status).toBe("approved");
    const mine = await content(await plan());
    await expect(stranger().mutation(api.content_plan_edit.remove, { contentId: mine })).rejects.toThrow(/Forbidden/);
    expect((await row(mine))!.status).toBe("proposed");
  });
});
