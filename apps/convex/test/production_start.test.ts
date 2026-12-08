import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../_generated/api";
import { startProduction } from "../production_start";
import schema from "../schema";
import type { Doc, Id } from "../_generated/dataModel";
import { insertInstance } from "./instance_fixture";
import { fixtureTemplate, installTemplateRegistry } from "./helpers/template_registry.helpers";

// Issue #358 (ADR-100, PRD marketing-loop-v1 §5): Production Start by hand.

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../production_start.ts": () => import("../production_start.js"),
  "../content_plan_review.ts": () => import("../content_plan_review.js"),
  "../publications.ts": () => import("../publications.js"),
  "../missions.ts": () => import("../missions.js"),
  "../runs.ts": () => import("../runs.js"),
  "../commands.ts": () => import("../commands.js"),
  "../commands_node.ts": () => import("../commands_node.js"),
  "../connect_tickets.ts": () => import("../connect_tickets.js"),
  "../connect_tickets_node.ts": () => import("../connect_tickets_node.js"),
  "../events.ts": () => import("../events.js"),
  "../health.ts": () => import("../health.js"),
  "../instances.ts": () => import("../instances.js"),
  "../instances_node.ts": () => import("../instances_node.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../project_agents_node.ts": () => import("../project_agents_node.js"),
  "../runtime_commands_node.ts": () => import("../runtime_commands_node.js"),
  "../mission_dispatcher.ts": () => import("../mission_dispatcher.js"),
  "../mission_dispatcher_node.ts": () => import("../mission_dispatcher_node.js"),
  "../observations_carousel_delegation.ts": () => import("../observations_carousel_delegation.js"),
};

const INSTANCE = "instance-start";
const TEMPLATE = "@example/producer";
const OWNER = { name: "Owner", email: "o@example.com", tokenIdentifier: "test|owner-start", subject: "owner-start" };
const STRANGER = { name: "S", email: "s@example.com", tokenIdentifier: "test|stranger-start", subject: "stranger-start" };
// 2030-03-04 10:00 UTC.
const NOW = Date.UTC(2030, 2, 4, 10, 0, 0);
const SOURCE_CONTEXT = "observation-production-source";

const mission = (type: string, extra: Record<string, unknown> = {}) => ({ type, label: type, kind: "creative", publish: { kind: "video" }, payload: '{"length":15}', ...extra });
const missionTypes = () => [mission("make_video"), mission("make_from_source", { contextProviders: [SOURCE_CONTEXT] })];

let t: ReturnType<typeof convexTest>;
let restoreRegistry: () => void = () => {};
let planId: Id<"contentPlans">;
let recipeId: Id<"productionRecipes">;

/** Serves the producing Template, as an install or an update of it would. */
function serve(types: ReturnType<typeof missionTypes> = missionTypes(), manifest: Record<string, unknown> = {}) {
  restoreRegistry();
  restoreRegistry = installTemplateRegistry([INSTANCE], [fixtureTemplate(TEMPLATE, { missionTypes: types, ...manifest } as never)]);
}

const publisherPackage = (adapter: string, name: string, scheduling: boolean) =>
  t.run((ctx) =>
    ctx.db.insert("hubPackages", {
      packageId: `@example/publisher-${adapter}`, kind: "publisher", version: "1.0.0", tag: `publisher-${adapter}@1.0.0`,
      digest: `sha256:${"0".repeat(64)}`, verification: "official", meta: { adapter, name, scheduling }, provides: adapter, installedAt: NOW,
    } as never),
  );

const newRecipe = (missionType: string) =>
  t.run(async (ctx) => {
    const id = await ctx.db.insert("productionRecipes", { instanceId: INSTANCE, templateId: TEMPLATE, missionType, name: "Reel recipe", description: "d" });
    for (const version of [1, 2]) {
      await ctx.db.insert("productionRecipeVersions", { instanceId: INSTANCE, recipeId: id, version, instructions: `instructions ${version}`, constraints: [], createdAt: NOW });
    }
    return id;
  });

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  serve();
  t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    const now = new Date(NOW).toISOString();
    await insertInstance(ctx, { jobId: "job-start", status: "running", runtimeStatus: "linked", runtimeReady: true, createdAt: now, openclawId: INSTANCE, updatedAt: now, userId: OWNER.subject });
    await ctx.db.insert("projectAgents", { instanceId: INSTANCE, templateId: TEMPLATE, status: "active", openclawAgentName: "producer", workspaceKey: "ws-producer", mcpServerKeys: [], createdAt: NOW, updatedAt: NOW });
    await ctx.db.insert("publishers", { instanceId: INSTANCE, adapter: "example", url: "https://publisher.example.com", targets: [{ target: "social:example" }], updatedAt: NOW });
    await ctx.db.insert("marketingLoops", { instanceId: INSTANCE, automation: false, timezone: "Europe/Paris", publicationTime: "18:30", leadTimeHours: 48, chosenJobs: {}, createdAt: NOW, updatedAt: NOW });
    const jobId = await ctx.db.insert("jobs", {
      ownerId: OWNER.subject, instanceId: INSTANCE, templateId: TEMPLATE, type: "content_planning", state: "active", config: {}, runtime: {},
      unit: "daily", hour: 6, minute: 0, timezone: "UTC", nextRunAt: NOW, createdAt: NOW, updatedAt: NOW,
    });
    const runId = await ctx.db.insert("runs", { jobId, ownerId: OWNER.subject, instanceId: INSTANCE, templateId: TEMPLATE, agentName: "producer", sessionKey: "s", status: "completed", createdAt: NOW, updatedAt: NOW });
    planId = await ctx.db.insert("contentPlans", { ownerId: OWNER.subject, instanceId: INSTANCE, runId, periodStart: "2030-03-05", periodEnd: "2030-03-11", rationale: "r", status: "approved", createdAt: NOW });
  });
  await publisherPackage("example", "Example", true);
  recipeId = await newRecipe("make_video");
});
afterEach(() => {
  vi.useRealTimers();
  restoreRegistry();
});

const owner = () => t.withIdentity(OWNER);

const content = (over: Partial<Doc<"plannedContents">> = {}) =>
  t.run((ctx) =>
    ctx.db.insert("plannedContents", {
      ownerId: OWNER.subject, instanceId: INSTANCE, planId, contentType: "video", missionType: "make_video", recipeId,
      publishTargets: ["social:example"], title: "Reaction to article 1", brief: "Film a reaction.", plannedAt: "2030-03-06",
      intent: "exploit", rationale: "W", status: "approved", createdAt: 1, ...over,
    }),
  );

const start = (contentId: Id<"plannedContents">) => owner().mutation(api.production_start.start, { contentId });
const missions = () => t.run((ctx) => ctx.db.query("missions").collect());
const reload = async (contentId: Id<"plannedContents">) => (await t.run((ctx) => ctx.db.get(contentId)))!;

describe("production_start.start", () => {
  it("creates the Mission of an approved content, linked both ways", async () => {
    const contentId = await content();

    const outcome = await start(contentId);

    const [created] = await missions();
    expect(outcome).toEqual({ ok: true, missionId: created!._id });
    expect(created).toMatchObject({
      ownerId: OWNER.subject, instanceId: INSTANCE, templateId: TEMPLATE, type: "make_video", status: "todo", plannedContentId: contentId,
      name: "Reaction to article 1", brief: "Film a reaction.",
      recipeSnapshot: { recipeId, version: 2, instructions: "instructions 2" },
      // 18:30 in Paris on the planned day.
      payload: { length: 15, publishTargets: ["social:example"], publishAt: Date.UTC(2030, 2, 6, 17, 30) },
    });
    expect(created).not.toHaveProperty("autoPublish");
    expect(created).not.toHaveProperty("sourceObservationId");
    expect((await t.run((ctx) => ctx.db.query("runs").collect())).filter((run) => run.missionId === created!._id)).toHaveLength(1);
    expect((await reload(contentId)).production).toEqual({ startedAt: NOW, missionId: created!._id, trigger: "manual" });
  });
});

const payloadOf = async () => (await missions())[0]!.payload as Record<string, unknown>;

describe("the publication date", () => {
  it("is left out when any destination cannot schedule", async () => {
    await publisherPackage("committer", "Committer", false);
    await t.run((ctx) => ctx.db.insert("publishers", { instanceId: INSTANCE, adapter: "committer", url: "https://committer.example.com", targets: [{ target: "site:example" }], updatedAt: NOW }));

    expect(await start(await content({ publishTargets: ["social:example", "site:example"] }))).toMatchObject({ ok: true });

    expect(await payloadOf()).toEqual({ length: 15, publishTargets: ["social:example", "site:example"] });
  });

  it("is left out once the content's date has passed", async () => {
    expect(await start(await content({ plannedAt: "2030-03-03" }))).toMatchObject({ ok: true });
    expect(await payloadOf()).not.toHaveProperty("publishAt");
  });

  it("is 09:00 UTC for a Project whose Marketing Loop was never configured", async () => {
    await t.run(async (ctx) => ctx.db.delete((await ctx.db.query("marketingLoops").unique())!._id));
    await start(await content());
    expect((await payloadOf()).publishAt).toBe(Date.UTC(2030, 2, 6, 9, 0));
  });
});

describe("a refused start", () => {
  /** The refusal is returned and recorded on the content, and no Mission or Run exists. */
  async function refused(contentId: Id<"plannedContents">, message: RegExp, fix?: string) {
    const outcome = await start(contentId);
    expect(outcome).toMatchObject({ ok: false, message: expect.stringMatching(message), ...(fix ? { fix } : {}) });
    const { ok: _ok, ...startError } = outcome as { ok: false; message: string };
    expect((await reload(contentId)).startError).toEqual(startError);
    expect((await reload(contentId)).production).toBeUndefined();
    expect(await missions()).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("runs").collect())).toHaveLength(1);
  }

  const required = { key: "keyword", label: "Keyword", type: "text", required: true };
  const select = { key: "length", label: "Length", type: "select", options: [{ value: "short", label: "Short" }] };

  it("names a required payload field nothing fills", async () => {
    serve([mission("make_video", { fields: [required] })]);
    await refused(await content(), /nothing fills the required field "keyword"/, "template_update");
  });

  it("names a payload field with a value it does not accept", async () => {
    serve([mission("make_video", { fields: [select], payload: '{"length":"long"}' })]);
    await refused(await content(), /the field "length" must be one of: short/, "template_update");
  });

  it("says the Agent is not active", async () => {
    await t.run(async (ctx) => ctx.db.patch((await ctx.db.query("projectAgents").unique())!._id, { status: "inactive" }));
    await refused(await content(), /no active Agent/, "agent");
  });

  it("says the Mission type is hidden", async () => {
    await t.run(async (ctx) => ctx.db.patch((await ctx.db.query("projectAgents").unique())!._id, { hiddenMissionTypes: ["make_video"] }));
    await refused(await content(), /hidden/, "agent");
  });

  it("says the Template must be updated", async () => {
    serve(missionTypes(), { schemaVersion: 1 });
    await refused(await content(), /must be updated/, "template_update");
  });

  it("says a destination was removed", async () => {
    await refused(await content({ publishTargets: ["social:gone"] }), /Unknown channel "social:gone"/, "publisher");
  });

  it("says the Recipe was deleted", async () => {
    const contentId = await content();
    await t.run((ctx) => ctx.db.delete(recipeId));
    await refused(contentId, /Recipe of this content was deleted/, "recipe");
  });

  it("says the Recipe version is not validated, and writes nothing of the attempt", async () => {
    serve([mission("make_video", { production: { server: "studio", produceTool: "produce" } })], { schemaVersion: 4 });
    await refused(await content(), /not validated/, "recipe");
    expect(await t.run((ctx) => ctx.db.query("projectCounters").collect())).toEqual([]);
  });

  it("is cleared by the next successful start", async () => {
    const contentId = await content({ startError: { message: "The Agent was not active.", fix: "agent" } });
    await start(contentId);
    expect(await reload(contentId)).not.toHaveProperty("startError");
  });
});

describe("the Source", () => {
  const newSource = () =>
    t.run((ctx) =>
      ctx.db.insert("sources", {
        instanceId: INSTANCE, ownerId: OWNER.subject, templateId: TEMPLATE, sourceId: "article", label: "Article 1", family: "article",
        status: "ready", origin: "https://example.com/article-1", capturedAt: NOW, createdAt: NOW, marketing: {}, analysis: {},
      } as never),
    ) as Promise<Id<"sources">>;
  const sourced = async (sourceId: Id<"sources">) => content({ missionType: "make_from_source", recipeId: await newRecipe("make_from_source"), sourceId });

  it("is set on a Mission whose type declares the Source context", async () => {
    const sourceId = await newSource();
    await start(await sourced(sourceId));
    expect((await missions())[0]).toMatchObject({ sourceObservationId: sourceId });
  });

  /** The `context.md` the Agent receives for the one pending Run. */
  async function dispatchedContext() {
    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});
    return await t.run(async (ctx) => {
      const run = (await ctx.db.query("runs").collect()).find((row) => row.missionId)!;
      const command = await ctx.db.get(run.dispatchCommandId!);
      const files = (command!.payload as { filesToWrite: Array<{ filePath: string; content: string }> }).filesToWrite;
      return files.find((file) => file.filePath.endsWith("context.md"))!.content;
    });
  }

  it("reaches the context of the Agent, even when it is not a social post", async () => {
    await start(await sourced(await newSource()));

    const context = await dispatchedContext();

    expect(context).toContain("# Observation Production Source");
    expect(context).toContain("- Source: Article 1");
    expect(context).toContain("- Link: https://example.com/article-1");
    expect(context).not.toContain("Source platform");
  });

  it("is not set on a Mission whose type does not declare it", async () => {
    await start(await content({ sourceId: await newSource() }));
    expect((await missions())[0]).not.toHaveProperty("sourceObservationId");
  });

  it("blocks a type that requires one once deleted", async () => {
    const sourceId = await newSource();
    const contentId = await sourced(sourceId);
    await t.run((ctx) => ctx.db.delete(sourceId));
    expect(await start(contentId)).toMatchObject({ ok: false, message: expect.stringMatching(/needs a Source, and this content's Source was deleted/) });
    expect(await missions()).toEqual([]);
  });

  it("is ignored once deleted by a type that does not require one", async () => {
    const sourceId = await newSource();
    const contentId = await content({ sourceId });
    await t.run((ctx) => ctx.db.delete(sourceId));
    expect(await start(contentId)).toMatchObject({ ok: true });
  });
});

describe("one Mission per content", () => {
  const ALREADY = /already started: its Mission still exists/;

  it("creates one Mission for two concurrent starts", async () => {
    const contentId = await content();
    const outcomes = await Promise.allSettled([start(contentId), start(contentId)]);
    expect(outcomes.map((outcome) => outcome.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await missions()).toHaveLength(1);
    expect((await reload(contentId)).startError).toBeUndefined();
  });

  it("refuses while the Mission exists, then starts again once it is deleted, keeping the former starts", async () => {
    const contentId = await content();
    await start(contentId);
    await expect(start(contentId)).rejects.toThrow(ALREADY);
    const first = (await missions())[0]!._id;
    await owner().mutation(api.missions.deleteMission, { missionId: first });

    vi.setSystemTime(NOW + 1000);
    await start(contentId);
    const second = (await missions())[0]!._id;
    await owner().mutation(api.missions.deleteMission, { missionId: second });
    vi.setSystemTime(NOW + 2000);
    await start(contentId);

    expect((await reload(contentId)).production).toEqual({
      startedAt: NOW + 2000, missionId: (await missions())[0]!._id, trigger: "manual",
      previous: [{ startedAt: NOW, missionId: first, trigger: "manual" }, { startedAt: NOW + 1000, missionId: second, trigger: "manual" }],
    });
  });

  it("never starts a content again automatically, even once its Mission is deleted", async () => {
    const contentId = await content();
    const automatically = () => t.run((ctx) => startProduction(ctx, contentId, "automatic"));
    await automatically();
    expect((await reload(contentId)).production).toMatchObject({ trigger: "automatic" });
    await owner().mutation(api.missions.deleteMission, { missionId: (await missions())[0]!._id });
    await expect(automatically()).rejects.toThrow(/only you can start this content again/);
    expect(await missions()).toEqual([]);
  });

  it("is only for an approved content of the caller's Project", async () => {
    for (const status of ["proposed", "rejected", "cancelled"] as const) {
      await expect(start(await content({ status }))).rejects.toThrow(/Only an approved/);
    }
    const contentId = await content();
    await expect(t.withIdentity(STRANGER).mutation(api.production_start.start, { contentId })).rejects.toThrow(/Forbidden/);
    expect(await missions()).toEqual([]);
  });
});

describe("what the dashboard reads", () => {
  const detail = async () => (await owner().query(api.content_plan_review.planDetail, { planId }))![0]!;

  it("shows the Mission of a started content, and says once it is deleted", async () => {
    const contentId = await content();
    await start(contentId);
    expect(await detail()).toMatchObject({ instanceId: INSTANCE, missionDeleted: false });
    await owner().mutation(api.missions.deleteMission, { missionId: (await missions())[0]!._id });
    expect(await detail()).toMatchObject({ missionDeleted: true, production: { trigger: "manual" } });
  });

  it("shows why the last start was refused", async () => {
    const startError = { message: "no active Agent offers it", fix: "agent" as const };
    await content({ startError });
    expect(await detail()).toMatchObject({ startError });
  });

  it("gives the review of a produced Mission its planned day", async () => {
    await start(await content({ plannedAt: "2030-03-03" }));
    const missionId = (await missions())[0]!._id;
    expect(await t.query(internal.publications.reviewState, { missionId })).toMatchObject({ plannedAt: "2030-03-03" });
  });
});
