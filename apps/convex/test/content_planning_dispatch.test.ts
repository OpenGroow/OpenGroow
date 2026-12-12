import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import type { Id } from "../_generated/dataModel";
import { insertInstance } from "./instance_fixture";
import { installTemplateRegistry, loadFixtureTemplate } from "./helpers/template_registry.helpers";
import { buildContentPlanningRunFile } from "../content_planning_dispatch";
import { appendContextProviders } from "../mission_dispatcher/context_providers";
import { D1 } from "./helpers/decisions.helpers";
import { prepareNextCycle, queuePlanningClaim } from "./helpers/planning_request.helpers";

// Issue #175, #416: the Strategic Cycle and targets pinned on a Content Planning Run, and its dispatch (ADR-086, ADR-108).

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../instances.ts": () => import("../instances.js"),
  "../jobs.ts": () => import("../jobs.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../runs.ts": () => import("../runs.js"),
  "../content_planning_jobs.ts": () => import("../content_planning_jobs.js"),
  "../strategic_configuration.ts": () => import("../strategic_configuration.js"),
  "../content_planning_dispatch.ts": () => import("../content_planning_dispatch.js"),
  "../source_jobs.ts": () => import("../source_jobs.js"),
  "../strategic_cycles.ts": () => import("../strategic_cycles.js"),
};

const INSTANCE = "instance-cp-dispatch";
const TEMPLATE = "strategy-capable";
const PRODUCER = "producer-capable";
const OWNER = { name: "Owner", email: "owner@example.com", tokenIdentifier: "test|owner-cpd", subject: "owner-cpd" };
// A Monday, 2030-03-04 10:00 UTC: a cycle approved now starts on 2030-03-05.
const NOW = Date.UTC(2030, 2, 4, 10, 0, 0);
const DAY = 86_400_000;

const mission = (type: string, publish?: { kind: string }) => ({ type, label: type, agentsMd: `${type}.md`, kind: "creative", ...(publish ? { publish } : {}) });
const producer = () => {
  const base = loadFixtureTemplate(TEMPLATE);
  return {
    ...base,
    manifest: { ...base.manifest, id: PRODUCER, jobTypes: [], missionTypes: [mission("make_video", { kind: "video" }), mission("make_post", { kind: "image" })] },
  } as unknown as ReturnType<typeof loadFixtureTemplate>;
};

type T = ReturnType<typeof convexTest>;
let t: T;
let restoreRegistry: () => void;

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
  await activate(TEMPLATE);
  await activate(PRODUCER);
  await t.run((ctx) => ctx.db.insert("publishers", { instanceId: INSTANCE, adapter: "example", url: "https://publisher.example.com", targets: [{ target: "social:example" }, { target: "blog:example" }], updatedAt: NOW }));
});
afterEach(() => {
  vi.useRealTimers();
  restoreRegistry();
});

const activate = (templateId: string) =>
  t.mutation(internal.project_agents.upsert, { instanceId: INSTANCE, templateId, status: "active", workspaceKey: `ws-${templateId}`, openclawAgentName: templateId });
const owner = () => t.withIdentity(OWNER);
const planningJob = async () => (await t.run((ctx) => ctx.db.query("jobs").collect())).find((job) => job.type === "content_planning")!;
const reload = (jobId: Id<"jobs">) => t.run((ctx) => ctx.db.get(jobId));
const runs = () => t.run((ctx) => ctx.db.query("runs").collect());
const target = (contentType: string, quantity: number, publishTargets = ["social:example"]) => ({ contentType, quantity, publishTargets });
const configure = async (productionTargets: ReturnType<typeof target>[], cycleDurationDays = 7) => {
  const job = await planningJob();
  await owner().mutation(api.strategic_configuration.save, { instanceId: INSTANCE, cycleDurationDays, observationDays: 30, productionTargets });
  return job._id;
};
const tickNow = async (jobId: Id<"jobs">) => {
  await queuePlanningClaim(t, INSTANCE);
  await t.mutation(internal.content_planning_jobs.tick, {});
  return (await reload(jobId))!;
};

const seedCycle = (status: "preparing" | "scheduled" | "active", number = 1) =>
  t.run((ctx) =>
    ctx.db.insert("strategicCycles", {
      ownerId: OWNER.subject, instanceId: INSTANCE, number, status, createdAt: NOW,
      configuration: { cycleDurationDays: 7, observationDays: 30, productionTargets: [target("video", 3)], timezone: "UTC" },
    }),
  );
const seedPlan = (status: "draft" | "approved" | "rejected", strategicCycleId: Id<"strategicCycles">) =>
  t.run(async (ctx) => {
    const jobId = (await ctx.db.query("jobs").collect()).find((job) => job.type === "content_planning")!._id;
    const runId = await ctx.db.insert("runs", { jobId, ownerId: OWNER.subject, instanceId: INSTANCE, templateId: TEMPLATE, agentName: "a", sessionKey: "s", status: "completed", createdAt: NOW, updatedAt: NOW } as never);
    return ctx.db.insert("contentPlans", { ownerId: OWNER.subject, instanceId: INSTANCE, runId, strategicCycleId, rationale: "r", decisions: [D1], status, createdAt: NOW });
  });
const cycles = () => t.run((ctx) => ctx.db.query("strategicCycles").collect());
const planningRuns = async () => (await runs()).filter((r) => r.contentPlanning !== undefined);

describe("pre-dispatch skips", () => {
  it("skips while the preparing cycle has a draft: no Run, summary set, Run Now consumed", async () => {
    const jobId = await configure([target("video", 3)]);
    await seedPlan("draft", await seedCycle("preparing"));
    const job = await tickNow(jobId);
    expect(job).toMatchObject({ lastOutcome: "skipped", state: "active" });
    expect(job.lastSummary).toMatch(/draft/i);
    expect(job.runNowAt).toBeUndefined();
    expect(await planningRuns()).toHaveLength(0);
  });

  it("skips when the next cycle is already approved and scheduled", async () => {
    const jobId = await configure([target("video", 3)]);
    await seedCycle("active", 1);
    await seedCycle("scheduled", 2);
    expect(await tickNow(jobId)).toMatchObject({ lastOutcome: "skipped", lastSummary: "the next Strategic Cycle is already approved" });
    expect(await planningRuns()).toHaveLength(0);
  });

  it("plans a preparing cycle again once its draft was rejected", async () => {
    const jobId = await configure([target("video", 3)]);
    const cycleId = await seedCycle("preparing");
    await seedPlan("rejected", cycleId);
    await tickNow(jobId);
    expect((await planningRuns())[0]!.contentPlanning!.strategicCycleId).toBe(cycleId);
    expect(await cycles()).toHaveLength(1);
  });
});

describe("Run with pins", () => {
  it("pins the cycle it prepares and each Content Type's target for the whole cycle", async () => {
    const jobId = await configure([target("video", 5, ["social:example", "blog:example"]), target("image", 2, ["blog:example"])]);
    // Contents approved for another cycle never count: targets are per cycle.
    await seedPlan("approved", await seedCycle("active", 1));
    const job = await tickNow(jobId);
    const [run] = await planningRuns();
    const preparing = (await cycles()).find((cycle) => cycle.status === "preparing")!;
    expect(preparing.number).toBe(2);
    expect(run).toMatchObject({ status: "pending", sessionKey: `mega-run-${run!._id}` });
    expect(run!.contentPlanning).toEqual({
      strategicCycleId: preparing._id,
      targets: [
        { contentType: "video", target: 5, publishTargets: ["social:example", "blog:example"] },
        { contentType: "image", target: 2, publishTargets: ["blog:example"] },
      ],
      ignored: [],
    });
    expect(job.latestRunId).toBe(run!._id);
    expect(job.runtime).toMatchObject({ inFlightRunId: run!._id });
    expect(job.runNowAt).toBeUndefined();
  });

  it("plans with the cycle's Configuration snapshot: a later configuration edit changes neither the cycle nor the Run", async () => {
    const jobId = await configure([target("video", 3)], 14);
    await tickNow(jobId);
    const [run] = await planningRuns();
    const [cycle] = await cycles();
    expect(cycle!.configuration).toMatchObject({ cycleDurationDays: 14, productionTargets: [target("video", 3)] });
    await t.run((ctx) => ctx.db.patch(run!._id, { status: "completed" }));
    await owner().mutation(api.strategic_configuration.save, { instanceId: INSTANCE, cycleDurationDays: 30, observationDays: 30, productionTargets: [target("video", 9)] });
    expect((await t.run((ctx) => ctx.db.get(run!._id)))!.contentPlanning).toEqual(run!.contentPlanning);
    expect((await cycles())[0]!.configuration).toEqual(cycle!.configuration);
  });

  it("ignores a vanished Publish target, reports it on the Run and leaves the stored configuration alone", async () => {
    const jobId = await configure([target("video", 3, ["social:example", "blog:example"])]);
    await t.run(async (ctx) => {
      const publisher = (await ctx.db.query("publishers").collect())[0]!;
      await ctx.db.patch(publisher._id, { targets: [{ target: "social:example" }] });
    });
    await tickNow(jobId);
    const [run] = await planningRuns();
    expect(run!.contentPlanning!.targets[0]!.publishTargets).toEqual(["social:example"]);
    expect(run!.contentPlanning!.ignored.join(" ")).toContain("blog:example");
    expect(await owner().query(api.strategic_configuration.get, { instanceId: INSTANCE })).toMatchObject({ productionTargets: [target("video", 3, ["social:example", "blog:example"])] });
  });

  it("starts no second Run when the cycle is prepared again while a Run is in flight", async () => {
    const jobId = await configure([target("video", 3)]);
    await tickNow(jobId);
    await prepareNextCycle(owner(), INSTANCE);
    await t.mutation(internal.content_planning_jobs.tick, {});
    expect(await planningRuns()).toHaveLength(1);
  });

  it("dispatch inputs carry the Run's pins and its cycle, and a failed Run ends the Job as failed", async () => {
    const jobId = await configure([target("video", 3)]);
    await tickNow(jobId);
    const [run] = await planningRuns();
    const inputs = await t.query(internal.content_planning_dispatch.loadDispatchInputs, { runId: run!._id });
    expect(inputs).toMatchObject({
      workspaceKey: `ws-${TEMPLATE}`, jobId, pins: run!.contentPlanning,
      cycle: { cycleNumber: 1, cycleDurationDays: 7, observationDays: 30, timezone: "UTC", start: { after: "approval", earliest: "2030-03-05" } },
    });
    expect(await t.query(internal.content_planning_dispatch.isContentPlanningRun, { runId: run!._id })).toBe(true);
    await t.run((ctx) => ctx.db.patch(run!._id, { status: "running" }));
    await t.mutation(internal.runs.markFailed, { runId: run!._id, code: "dispatch_failed", message: "boom" });
    expect(await reload(jobId)).toMatchObject({ lastOutcome: "failed", lastError: expect.stringContaining("boom") });
  });

  it("tells a preparation that follows an active cycle when it starts", async () => {
    const jobId = await configure([target("video", 3)]);
    const active = await seedCycle("active", 4);
    await t.run((ctx) => ctx.db.patch(active, { startedAt: Date.UTC(2030, 2, 1), expectedEndAt: Date.UTC(2030, 2, 8) }));
    await tickNow(jobId);
    const [run] = await planningRuns();
    expect((await t.query(internal.content_planning_dispatch.loadDispatchInputs, { runId: run!._id }))!.cycle).toMatchObject({
      cycleNumber: 5, start: { after: "cycle", cycleNumber: 4, date: "2030-03-08" },
    });
  });
});

describe("run.md", () => {
  const cycle = {
    cycleNumber: 2, cycleDurationDays: 7, observationDays: 30, timezone: "Europe/Paris",
    targets: [{ contentType: "video", target: 5, publishTargets: ["social:example"] }],
    ignored: ["image: no longer produced"],
    start: { after: "approval" as const, earliest: "2030-03-05" },
    reference: null, cancelled: null,
  };
  it("shows the cycle, its days, its targets and destinations, and what was ignored", () => {
    const md = buildContentPlanningRunFile(cycle);
    expect(md).toContain("# Strategic Cycle #2");
    expect(md).toContain("7 days: give every content a `cycleDay` from 1 to 7");
    expect(md).toContain("Europe/Paris");
    expect(md).toContain("2030-03-05 if the plan is approved today");
    expect(md).toContain("| video | 5 | social:example |");
    expect(md).toContain("image: no longer produced");
    expect(md).toMatch(/jobs\/content-planning\.md/);
  });
  it("says when a scheduled cycle starts", () => {
    expect(buildContentPlanningRunFile({ ...cycle, start: { after: "cycle", cycleNumber: 1, date: "2030-03-09" } })).toContain("at the end of the active Cycle #1, on 2030-03-09");
  });
  it("is a context provider named strategic-cycle-plan", () => {
    expect(appendContextProviders("base", ["strategic-cycle-plan"], { "strategic-cycle-plan": cycle })).toContain("| video | 5 | social:example |");
    expect(appendContextProviders("base", ["strategic-cycle-plan"], { "strategic-cycle-plan": null })).toBe("base");
  });
});
