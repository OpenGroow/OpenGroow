import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import type { Id } from "../_generated/dataModel";
import { insertInstance } from "./instance_fixture";
import { installTemplateRegistry, loadFixtureTemplate } from "./helpers/template_registry.helpers";
import { D1 } from "./helpers/decisions.helpers";
import { prepareWithoutReview, queuePlanningClaim } from "./helpers/planning_request.helpers";

// Issue #356: Content Planning never proposes, and the user never approves, a content that cannot be produced
// (PRD marketing-loop-v1 §4).

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../instances.ts": () => import("../instances.js"),
  "../jobs.ts": () => import("../jobs.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../runs.ts": () => import("../runs.js"),
  "../content_planning_jobs.ts": () => import("../content_planning_jobs.js"),
  "../strategic_configuration.ts": () => import("../strategic_configuration.js"),
  "../content_planning_dispatch.ts": () => import("../content_planning_dispatch.js"),
  "../content_plan_edit.ts": () => import("../content_plan_edit.js"),
  "../content_plan_decision.ts": () => import("../content_plan_decision.js"),
  "../source_jobs.ts": () => import("../source_jobs.js"),
  "../strategic_cycles.ts": () => import("../strategic_cycles.js"),
};

const INSTANCE = "instance-producible";
const TEMPLATE = "strategy-capable";
const PRODUCER = "producer-capable";
const OWNER = { name: "Owner", email: "owner@example.com", tokenIdentifier: "test|owner-pc", subject: "owner-pc" };
// A Monday, 2030-03-04 10:00 UTC.
const NOW = Date.UTC(2030, 2, 4, 10, 0, 0);

const required = (key: string) => ({ key, label: key, type: "text", required: true });
const mission = (type: string, extra: Record<string, unknown> = {}) => ({ type, label: type, agentsMd: `${type}.md`, kind: "creative", payload: "{}", ...extra });
// `make_video` is producible; each other Mission type misses one condition.
const missionTypes = () => [
  mission("make_video", { publish: { kind: "video" }, payload: '{"length":0}', fields: [{ key: "length", label: "Length", type: "number", required: true }] }),
  mission("make_keyword_post", { publish: { kind: "image" }, payload: '{"keyword":""}', fields: [required("keyword")] }),
  mission("post_by_hand", { publish: { kind: "story" }, kind: "operational" }),
];
const producer = (types = missionTypes()) => {
  const base = loadFixtureTemplate(TEMPLATE);
  return { ...base, manifest: { ...base.manifest, id: PRODUCER, jobTypes: [], missionTypes: types } } as unknown as ReturnType<typeof loadFixtureTemplate>;
};

type T = ReturnType<typeof convexTest>;
let t: T;
let restoreRegistry: () => void;
let jobId: Id<"jobs">;

/** Replaces the manifest of the producing Template, as an update of it would. */
function serve(types: ReturnType<typeof missionTypes>) {
  restoreRegistry();
  restoreRegistry = installTemplateRegistry([INSTANCE], [loadFixtureTemplate(TEMPLATE), producer(types)]);
}
/** Every Mission type producible, so a draft can exist before its type stops being so. */
const lenient = () => missionTypes().map((type) => (type.type === "make_keyword_post" ? { ...type, payload: '{"keyword":"example"}' } : type));

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  restoreRegistry = installTemplateRegistry([INSTANCE], [loadFixtureTemplate(TEMPLATE), producer()]);
  t = convexTest(schema, modules);
  await t.run((ctx) =>
    insertInstance(ctx, {
      jobId: "provisioning", status: "running", runtimeStatus: "linked", runtimeReady: true,
      createdAt: new Date(NOW).toISOString(), openclawId: INSTANCE, updatedAt: new Date(NOW).toISOString(), userId: OWNER.subject,
    }),
  );
  for (const templateId of [TEMPLATE, PRODUCER]) {
    await t.mutation(internal.project_agents.upsert, { instanceId: INSTANCE, templateId, status: "active", workspaceKey: `ws-${templateId}`, openclawAgentName: templateId });
  }
  await t.run((ctx) => ctx.db.insert("publishers", { instanceId: INSTANCE, adapter: "example", url: "https://publisher.example.com", targets: [{ target: "social:example" }], updatedAt: NOW }));
  jobId = (await t.run((ctx) => ctx.db.query("jobs").collect())).find((job) => job.type === "content_planning")!._id;
});
afterEach(() => {
  vi.useRealTimers();
  restoreRegistry();
});

const owner = () => t.withIdentity(OWNER);
const options = () => owner().query(api.content_planning_jobs.options, { instanceId: INSTANCE });
const target = (contentType: string) => ({ contentType, quantity: 2, publishTargets: ["social:example"] });
const configure = (...formats: string[]) => owner().mutation(api.strategic_configuration.save, { instanceId: INSTANCE, cycleDurationDays: 7, observationDays: 30, productionTargets: formats.map(target) });
const recipe = (missionType: string) =>
  t.run((ctx) => ctx.db.insert("productionRecipes", { instanceId: INSTANCE, templateId: PRODUCER, missionType, name: "R", description: "d" } as never));
async function runNow() {
  await prepareWithoutReview(t, owner(), INSTANCE);
  await t.mutation(internal.content_planning_jobs.tick, {});
  return (await t.run((ctx) => ctx.db.get(jobId)))!;
}
/** A running Run planning images, and what it returns for one `make_keyword_post`. */
async function planKeywordPost(beforeResult?: () => void) {
  await configure("image");
  const runId = ((await runNow()).runtime as { inFlightRunId: Id<"runs"> }).inFlightRunId;
  await t.run((ctx) => ctx.db.patch(runId, { status: "running" }));
  beforeResult?.();
  const item = { missionType: "make_keyword_post", recipeId: await recipe("make_keyword_post"), title: "A title", brief: "A brief", cycleDay: 2, plannedTime: "09:00", decision: "d1", rationale: "Why" };
  await t.mutation(internal.runs.markCompleted, { runId, result: { status: "success", summary: "Content Plan received" }, contentPlanEnvelope: { rationale: "r", decisions: [D1], items: [item] } });
  return (await t.run((ctx) => ctx.db.get(runId)))!;
}
const draftContent = async () => (await t.run((ctx) => ctx.db.query("plannedContents").collect()))[0]!;

const KEYWORD_REFUSAL = /Mission type "make_keyword_post" cannot be produced: nothing fills the required field "keyword"/;

describe("planning formats", () => {
  it("offers only the formats of producible Mission types, and says why another is unavailable", async () => {
    expect(await options()).toMatchObject({
      formats: ["video"],
      unavailable: [
        { format: "image", reasons: [expect.stringMatching(KEYWORD_REFUSAL)] },
        { format: "story", reasons: [expect.stringMatching(/"post_by_hand" cannot be produced: it is not creative/)] },
      ],
    });
  });

  it("says a hidden Mission type is the reason", async () => {
    await t.run(async (ctx) => {
      const agent = (await ctx.db.query("projectAgents").collect()).find((row) => row.templateId === PRODUCER)!;
      await ctx.db.patch(agent._id, { hiddenMissionTypes: ["make_video"] });
    });
    const offered = await options();
    expect(offered.formats).toEqual([]);
    expect(offered.unavailable).toContainEqual({ format: "video", reasons: [expect.stringMatching(/"make_video" cannot be produced: it is hidden/)] });
  });

  it("offers no format of a Template that must be updated", async () => {
    restoreRegistry();
    const outdated = producer();
    restoreRegistry = installTemplateRegistry([INSTANCE], [loadFixtureTemplate(TEMPLATE), { ...outdated, manifest: { ...outdated.manifest, schemaVersion: 1 } }]);
    const offered = await options();
    expect(offered.formats).toEqual([]);
    expect(offered.unavailable).toContainEqual({ format: "video", reasons: [expect.stringMatching(/must be updated/)] });
  });

  it("refuses to save a target of an unavailable format, with the reason", async () => {
    await expect(configure("image")).rejects.toThrow(KEYWORD_REFUSAL);
  });

  it("skips a stored target that is no longer producible, and says why", async () => {
    serve(lenient());
    await configure("image");
    serve(missionTypes());
    await queuePlanningClaim(t, INSTANCE);
    await t.mutation(internal.content_planning_jobs.tick, {});
    const job = (await t.run((ctx) => ctx.db.get(jobId)))!;
    expect(job.lastOutcome).toBe("skipped");
    expect(job.lastSummary).toMatch(KEYWORD_REFUSAL);
  });
});

describe("a Mission type that cannot be produced", () => {
  beforeEach(() => serve(lenient()));

  it("is refused in a planning result, with the field", async () => {
    const run = await planKeywordPost(() => serve(missionTypes()));
    expect(run.errorMessage).toMatch(KEYWORD_REFUSAL);
    expect(await t.run((ctx) => ctx.db.query("contentPlans").collect())).toEqual([]);
  });

  it.each([{ title: "Another" }, { brief: "Another" }, { cycleDay: 3 }])("is refused on a draft edit %j", async (change) => {
    await planKeywordPost();
    serve(missionTypes());
    const content = await draftContent();
    await expect(owner().mutation(api.content_plan_edit.update, { contentId: content._id, ...change })).rejects.toThrow(KEYWORD_REFUSAL);
  });

  it("can still be removed from the draft", async () => {
    await planKeywordPost();
    serve(missionTypes());
    await owner().mutation(api.content_plan_edit.remove, { contentId: (await draftContent())._id });
    expect((await draftContent()).status).toBe("rejected");
  });

  it("is refused at approval, with the field", async () => {
    await planKeywordPost();
    serve(missionTypes());
    const decision = await owner().mutation(api.content_plan_decision.approve, { planId: (await draftContent()).planId });
    expect(decision).toMatchObject({ ok: false, reason: "invalid", message: expect.stringMatching(KEYWORD_REFUSAL) });
    expect((await draftContent()).status).toBe("proposed");
  });
});
