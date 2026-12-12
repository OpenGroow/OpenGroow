import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import type { Id } from "../_generated/dataModel";
import { insertInstance } from "./instance_fixture";
import { installTemplateRegistry, loadFixtureTemplate } from "./helpers/template_registry.helpers";
import { buildContentPlanningRunFile } from "../content_planning_dispatch";
import { installAnalyticsAdapter, POSTIZ_ANALYTICS } from "./analytics_fixture";
import { prepareWithoutReview } from "./helpers/planning_request.helpers";

// Issue #419: a Content Plan states its strategy as Strategic decisions; every Planned Content carries one out, and
// each new plan takes a position on every non-drop decision of the reference plan (ADR-108, PRD §11). Checked when
// the Content Planning Run completes.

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

const INSTANCE = "instance-cp-decisions";
const TEMPLATE = "strategy-capable";
const PRODUCER = "producer-capable";
const OWNER = { name: "Owner", email: "owner@example.com", tokenIdentifier: "test|owner-cpdec", subject: "owner-cpdec" };
const NOW = Date.UTC(2030, 2, 4, 10, 0, 0);
const DAY = 86_400_000;
const SUCCESS = { status: "success" as const, summary: "Content Plan received" };

const producer = () => {
  const base = loadFixtureTemplate(TEMPLATE);
  return {
    ...base,
    manifest: { ...base.manifest, id: PRODUCER, jobTypes: [], missionTypes: [{ type: "make_video", label: "make_video", agentsMd: "make_video.md", kind: "creative", publish: { kind: "video" } }] },
  } as unknown as ReturnType<typeof loadFixtureTemplate>;
};

type T = ReturnType<typeof convexTest>;
let t: T;
let restoreRegistry: () => void;
let jobId: Id<"jobs">;
let recipeId: Id<"productionRecipes">;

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
  await t.run(async (ctx) => {
    await ctx.db.insert("publishers", { instanceId: INSTANCE, adapter: "example", url: "https://publisher.example.com", updatedAt: NOW, targets: [{ target: "social:example" }] } as never);
    recipeId = await ctx.db.insert("productionRecipes", { instanceId: INSTANCE, templateId: PRODUCER, missionType: "make_video", name: "R", description: "d" } as never);
  });
  jobId = (await t.run((ctx) => ctx.db.query("jobs").collect())).find((job) => job.type === "content_planning")!._id;
});
afterEach(() => {
  vi.useRealTimers();
  restoreRegistry();
});

const owner = () => t.withIdentity(OWNER);

type Decision = { id: string; kind: string; statement: string; rationale: string; follows: string[] };
const decision = (id: string, kind = "maintain", follows: string[] = []): Decision => ({ id, kind, statement: `Statement ${id}`, rationale: `Rationale ${id}`, follows });
const item = (decisionId: string, over: Record<string, unknown> = {}) => ({
  missionType: "make_video", recipeId, title: `Content of ${decisionId}`, brief: "A brief", cycleDay: 2, plannedTime: "09:00", decision: decisionId, rationale: "Why", ...over,
});

/** A running Content Planning Run of the Project's next cycle (7 days, at most 5 videos). */
async function startRun() {
  await owner().mutation(api.strategic_configuration.save, {
    instanceId: INSTANCE, cycleDurationDays: 7, observationDays: 30, productionTargets: [{ contentType: "video", quantity: 5, publishTargets: ["social:example"] }],
  });
  await prepareWithoutReview(t, owner(), INSTANCE);
  await t.mutation(internal.content_planning_jobs.tick, {});
  const runId = ((await t.run((ctx) => ctx.db.get(jobId)))!.runtime as { inFlightRunId: Id<"runs"> }).inFlightRunId;
  await t.run((ctx) => ctx.db.patch(runId, { status: "running" }));
  return runId;
}

/** An earlier cycle of the Project with its approved plan made of `decisions`, one approved content each but `drop`. */
async function seedApprovedCycle(number: number, status: "active" | "closed" | "cancelled", decisions: Decision[], observationDays = 30, cancelNote?: string) {
  return await t.run(async (ctx) => {
    const strategicCycleId = await ctx.db.insert("strategicCycles", {
      ownerId: OWNER.subject, instanceId: INSTANCE, number, status, createdAt: NOW - 20 * DAY,
      configuration: { cycleDurationDays: 7, observationDays, productionTargets: [], timezone: "UTC" },
      approvedAt: NOW - 10 * DAY, startedAt: NOW - 3 * DAY, expectedEndAt: NOW + 4 * DAY,
      ...(status === "cancelled" ? { cancelledAt: NOW - DAY, ...(cancelNote ? { cancelNote } : {}) } : {}),
    });
    const runId = await ctx.db.insert("runs", { jobId, ownerId: OWNER.subject, instanceId: INSTANCE, templateId: TEMPLATE, agentName: "a", sessionKey: "s", status: "completed", createdAt: NOW, updatedAt: NOW } as never);
    const planId = await ctx.db.insert("contentPlans", {
      ownerId: OWNER.subject, instanceId: INSTANCE, runId, strategicCycleId, rationale: "Earlier plan", decisions, status: status === "cancelled" ? "cancelled" : "approved", createdAt: NOW - 10 * DAY, approvedAt: NOW - 10 * DAY,
    });
    for (const d of decisions.filter((entry) => entry.kind !== "drop")) {
      await ctx.db.insert("plannedContents", {
        ownerId: OWNER.subject, instanceId: INSTANCE, planId, contentType: "video", missionType: "make_video", recipeId, publishTargets: ["social:example"],
        title: `Earlier content of ${d.id}`, brief: "b", cycleDay: 1, plannedTime: "09:00", publishAt: NOW - 2 * DAY, decisionId: d.id, rationale: "r", status: "approved", createdAt: 1,
      });
    }
    return strategicCycleId;
  });
}

const complete = (runId: Id<"runs">, contentPlanEnvelope: unknown) => t.mutation(internal.runs.markCompleted, { runId, result: SUCCESS, contentPlanEnvelope });
const plans = () => t.run((ctx) => ctx.db.query("contentPlans").collect());
const contents = () => t.run((ctx) => ctx.db.query("plannedContents").collect());
const getRun = (id: Id<"runs">) => t.run((ctx) => ctx.db.get(id));
const draft = async () => (await plans()).find((plan) => plan.status === "draft");

describe("a plan made of decisions", () => {
  it("keeps the decisions on the draft and the decision each content carries out", async () => {
    const runId = await startRun();
    const decisions = [decision("d1", "explore"), decision("d2", "adapt")];
    await complete(runId, { rationale: "The plan", decisions, items: [item("d1"), item("d2"), item("d2", { cycleDay: 3 })] });
    expect(await getRun(runId)).toMatchObject({ status: "completed" });
    const plan = await draft();
    expect(plan!.decisions).toEqual(decisions);
    expect((await contents()).map((row) => row.decisionId)).toEqual(["d1", "d2", "d2"]);
  });
});

describe("result validation", () => {
  const refused = async (envelope: unknown) => {
    const runId = await startRun();
    await complete(runId, envelope);
    expect(await draft()).toBeUndefined();
    return (await getRun(runId))!.errorMessage ?? "";
  };

  it("refuses more than 10 decisions", async () => {
    const decisions = Array.from({ length: 11 }, (_, i) => decision(`d${i}`, "drop"));
    expect(await refused({ rationale: "r", decisions, items: [] })).toMatch(/more than 10 decisions/);
  });

  it("refuses an unknown kind and a missing statement, naming the decision", async () => {
    const message = await refused({ rationale: "r", decisions: [{ ...decision("d1"), kind: "exploit" }, { ...decision("d2"), statement: "" }], items: [item("d1"), item("d2")] });
    expect(message).toMatch(/decisions\[0\]: kind must be one of maintain, adapt, explore, drop/);
    expect(message).toMatch(/decisions\[1\]: statement/);
  });

  it("refuses a content that names no decision of the plan", async () => {
    const message = await refused({ rationale: "r", decisions: [decision("d1")], items: [item("d1"), item("d9"), { ...item("d1"), decision: undefined }] });
    expect(message).toMatch(/items\[1\]: decision must be the id of one of the plan's decisions/);
    expect(message).toMatch(/items\[2\]: decision/);
  });

  it("refuses a drop carried out by a content, and another kind carried out by none", async () => {
    const message = await refused({ rationale: "r", decisions: [decision("d1", "drop"), decision("d2", "explore"), decision("d3")], items: [item("d1"), item("d3")] });
    expect(message).toMatch(/Decision "d1" is a drop/);
    expect(message).toMatch(/Decision "d2" \(explore\) has no content/);
  });

  it("refuses a follows that names no decision of an approved plan of the Project", async () => {
    await seedApprovedCycle(1, "active", [decision("d1")]);
    const message = await refused({ rationale: "r", decisions: [decision("n1", "maintain", ["C1-d1", "C1-d7", "C9-d1"])], items: [item("n1")] });
    expect(message).toMatch(/follows C1-d7, which is not a decision/);
    expect(message).toMatch(/follows C9-d1, which is not a decision/);
    expect(message).not.toMatch(/C1-d1,/);
  });

  it("feeds the reasons back to a retry of the Run", async () => {
    const runId = await startRun();
    await complete(runId, { rationale: "r", decisions: [decision("d1", "explore")], items: [] });
    const retry = (await t.run((ctx) => ctx.db.query("runs").collect())).find((run) => run.resumedFromRunId === runId);
    expect(retry).toBeDefined();
    const inputs = await t.query(internal.content_planning_dispatch.loadDispatchInputs, { runId: retry!._id });
    expect(inputs!.feedback).toEqual([expect.stringMatching(/Decision "d1" \(explore\) has no content/)]);
  });
});

describe("continuity with the reference plan", () => {
  it("refuses a plan that takes no position on a decision of the latest approved plan", async () => {
    await seedApprovedCycle(1, "active", [decision("d1"), decision("d2", "explore")]);
    const runId = await startRun();
    await complete(runId, { rationale: "r", decisions: [decision("n1", "adapt", ["C1-d1"])], items: [item("n1")] });
    expect(await draft()).toBeUndefined();
    const message = (await getRun(runId))!.errorMessage!;
    expect(message).toMatch(/Decision C1-d2 of Cycle #1 has no position/);
    expect(message).not.toMatch(/C1-d1 of/);
  });

  it("accepts positions grouped in one decision, a drop as a position, and new decisions", async () => {
    await seedApprovedCycle(1, "active", [decision("d1"), decision("d2"), decision("d3")]);
    const runId = await startRun();
    const decisions = [decision("n1", "maintain", ["C1-d1", "C1-d2"]), decision("n2", "drop", ["C1-d3"]), decision("n3", "explore")];
    await complete(runId, { rationale: "r", decisions, items: [item("n1"), item("n3")] });
    expect(await getRun(runId)).toMatchObject({ status: "completed" });
    expect((await draft())!.decisions).toEqual(decisions);
  });

  it("does not count an explore that follows a decision as a position on it", async () => {
    await seedApprovedCycle(1, "active", [decision("d1")]);
    const runId = await startRun();
    await complete(runId, { rationale: "r", decisions: [decision("n1", "explore", ["C1-d1"])], items: [item("n1")] });
    expect((await getRun(runId))!.errorMessage).toMatch(/Decision C1-d1 of Cycle #1 has no position/);
  });

  it("needs no follow-up of a decision the reference plan already dropped", async () => {
    await seedApprovedCycle(1, "active", [decision("d1"), decision("d2", "drop")]);
    const runId = await startRun();
    await complete(runId, { rationale: "r", decisions: [decision("n1", "maintain", ["C1-d1"])], items: [item("n1")] });
    expect(await getRun(runId)).toMatchObject({ status: "completed" });
  });

  it("takes the latest approved plan of a non-cancelled cycle: a cancelled plan is context only", async () => {
    await seedApprovedCycle(1, "closed", [decision("d1")]);
    await seedApprovedCycle(2, "cancelled", [decision("d1"), decision("d2")]);
    const runId = await startRun();
    await complete(runId, { rationale: "r", decisions: [decision("n1", "maintain", ["C1-d1"])], items: [item("n1")] });
    expect(await getRun(runId)).toMatchObject({ status: "completed" });
  });

  it("may follow a decision of a cancelled plan, which is still a decision of the Project", async () => {
    await seedApprovedCycle(1, "closed", [decision("d1")]);
    await seedApprovedCycle(2, "cancelled", [decision("d5")]);
    const runId = await startRun();
    await complete(runId, { rationale: "r", decisions: [decision("n1", "adapt", ["C1-d1", "C2-d5"])], items: [item("n1")] });
    expect(await getRun(runId)).toMatchObject({ status: "completed" });
  });

  it("asks nothing of a first plan", async () => {
    const runId = await startRun();
    await complete(runId, { rationale: "r", decisions: [decision("n1", "explore")], items: [item("n1")] });
    expect(await getRun(runId)).toMatchObject({ status: "completed" });
  });
});

describe("the planning context", () => {
  const runFile = async (runId: Id<"runs">) => {
    const inputs = await t.query(internal.content_planning_dispatch.loadDispatchInputs, { runId });
    return buildContentPlanningRunFile(inputs!.cycle);
  };

  it("gives the reference plan's decisions by reference, with their contents and execution so far", async () => {
    await seedApprovedCycle(1, "active", [decision("d1"), decision("d2", "explore", ["C0-x"]), decision("d3", "drop")]);
    await t.run(async (ctx) => {
      const [first] = await ctx.db.query("plannedContents").collect();
      const missionId = await ctx.db.insert("missions", { ownerId: OWNER.subject, instanceId: INSTANCE, templateId: PRODUCER, type: "make_video", payload: {}, status: "done", createdAt: NOW, updatedAt: NOW } as never);
      await ctx.db.insert("publications", { missionId, instanceId: INSTANCE, target: "social:example", status: "published", createdAt: NOW, updatedAt: NOW });
      await ctx.db.patch(first!._id, { production: { startedAt: NOW, missionId, trigger: "automatic" } });
    });
    const md = await runFile(await startRun());
    expect(md).toContain("Cycle #1 (active)");
    expect(md).toMatch(/### C1-d1 · Maintain/);
    expect(md).toContain("Statement d1");
    expect(md).toContain("Rationale d1");
    expect(md).toContain("Planned 1, Created 1, Published 1");
    expect(md).toContain("Earlier content of d1");
    expect(md).toMatch(/### C1-d2 · Explore[\s\S]*Planned 1, Created 0, Published 0/);
    expect(md).toMatch(/### C1-d3 · Drop/);
    expect(md).toMatch(/maintain`, `adapt` or `drop`/);
  });

  it("says when there is no earlier approved plan", async () => {
    expect(await runFile(await startRun())).toMatch(/No earlier approved Content Plan/);
  });

  it("labels a cancelled plan after the reference as context, needing no position", async () => {
    await seedApprovedCycle(1, "closed", [decision("d1")]);
    await seedApprovedCycle(2, "cancelled", [decision("d4", "adapt")]);
    const md = await runFile(await startRun());
    expect(md).toMatch(/### C1-d1 · Maintain/);
    expect(md).toMatch(/Cycle #2 was cancelled[\s\S]*context only[\s\S]*### C2-d4 · Adapt/);
  });

  it("gives the note left on a cancelled cycle with its plan, as context for the next planning", async () => {
    await seedApprovedCycle(1, "closed", [decision("d1")]);
    await seedApprovedCycle(2, "cancelled", [decision("d4", "adapt")], 30, "Wrong audience: restart from the newsletter");
    const md = await runFile(await startRun());
    expect(md).toMatch(/Cycle #2 was cancelled[\s\S]*context only[\s\S]*Wrong audience: restart from the newsletter[\s\S]*### C2-d4 · Adapt/);
    expect(md).toMatch(/### C1-d1 · Maintain/);
  });

  it("does not take the plan of a cancelled cycle as the reference, nor lose its decisions to the Project", async () => {
    await seedApprovedCycle(1, "cancelled", [decision("d1")]);
    const runId = await startRun();
    await complete(runId, { rationale: "r", decisions: [decision("n1", "adapt", ["C1-d1"])], items: [item("n1")] });
    expect(await getRun(runId)).toMatchObject({ status: "completed" });
  });

  /** Publishes the first content of the cycle `daysAgo` days ago, with a reading taken `readings` days after. */
  async function publishFirstContent(cycleId: Id<"strategicCycles">, daysAgo: number, readings: { afterDays: number; views: number }[]) {
    await t.run(async (ctx) => {
      const plan = (await ctx.db.query("contentPlans").collect()).find((p) => p.strategicCycleId === cycleId)!;
      const first = (await ctx.db.query("plannedContents").collect()).find((c) => c.planId === plan._id);
      const publishedAt = NOW - daysAgo * DAY;
      const missionId = await ctx.db.insert("missions", { ownerId: OWNER.subject, instanceId: INSTANCE, templateId: PRODUCER, type: "make_video", payload: {}, status: "done", strategicCycleId: cycleId, createdAt: publishedAt, updatedAt: publishedAt } as never);
      const publicationId = await ctx.db.insert("publications", { missionId, instanceId: INSTANCE, target: "social:example", status: "published", createdAt: publishedAt, updatedAt: publishedAt });
      await ctx.db.insert("publicationAnalytics", { publicationId, postSeries: 0, instanceId: INSTANCE, adapter: "postiz-analytics", publisherAdapter: "postiz", publishedAt, delays: [7 * DAY], taken: 0, state: "waiting", nextAt: publishedAt + 7 * DAY, done: false, updatedAt: NOW });
      for (const reading of readings) {
        await ctx.db.insert("performanceSnapshots", { publicationId, postSeries: 0, instanceId: INSTANCE, delayMs: reading.afterDays * DAY, takenAt: publishedAt + reading.afterDays * DAY, metrics: { views: reading.views }, adapter: "postiz-analytics", source: "adapter" });
      }
      await ctx.db.patch(first!._id, { production: { startedAt: publishedAt, missionId, trigger: "automatic" } });
    });
  }

  it("counts a content as Measured once its Publication has a mature observation", async () => {
    await installAnalyticsAdapter(t, POSTIZ_ANALYTICS);
    const cycleId = await seedApprovedCycle(1, "closed", [decision("d1")], 14);
    await publishFirstContent(cycleId, 20, [{ afterDays: 7.5, views: 10 }, { afterDays: 14.5, views: 30 }]);
    const md = await runFile(await startRun());
    expect(md).toContain("Planned 1, Created 1, Published 1, Measured 1");
    expect(md).toMatch(/Observations of Cycle #1[\s\S]*mature/i);
    expect(md).toContain("Measurement coverage: 1 of 1");
  });

  it("labels what only day 7 observed as provisional, never Measured", async () => {
    await installAnalyticsAdapter(t, POSTIZ_ANALYTICS);
    const cycleId = await seedApprovedCycle(1, "active", [decision("d1")], 14);
    await publishFirstContent(cycleId, 9, [{ afterDays: 7.5, views: 10 }]);
    const md = await runFile(await startRun());
    expect(md).toContain("Planned 1, Created 1, Published 1, Measured 0 (1 provisional");
    expect(md).toMatch(/Day 7 \(provisional\): 1 observed/);
    expect(md).toMatch(/Day 14 \(mature\): 0 observed, 1 pending/);
  });

  it("gives up to 2 recent cycles before the reference, with their decisions and observations, and no cancelled one", async () => {
    await installAnalyticsAdapter(t, POSTIZ_ANALYTICS);
    for (const [number, d] of [[1, "d1"], [2, "d2"], [3, "d3"]] as const) await seedApprovedCycle(number, "closed", [decision(d)], 14);
    await seedApprovedCycle(4, "closed", [decision("d4")], 14);
    const md = await runFile(await startRun());
    // Cycle 4 is the reference; 3 and 2 are recent; 1 is left out.
    expect(md).toMatch(/## Recent cycles[\s\S]*C3-d3[\s\S]*C2-d2/);
    expect(md).not.toContain("C1-d1");
    expect(md.indexOf("C4-d4")).toBeLessThan(md.indexOf("## Recent cycles"));
  });

  /** A Review that evaluated `cycleId`, with an assessment for each of its decisions. */
  async function evaluate(cycleId: Id<"strategicCycles">, createdAt: number, markdown: string, assessments: { decisionId: string; verdict: "supported" | "contradicted" | "inconclusive" | "not_executed"; justification: string }[]) {
    await t.run(async (ctx) => {
      const runId = await ctx.db.insert("runs", { jobId, ownerId: OWNER.subject, instanceId: INSTANCE, templateId: TEMPLATE, agentName: "a", sessionKey: `s${createdAt}`, status: "completed", createdAt, updatedAt: createdAt } as never);
      const reviewId = await ctx.db.insert("strategicReviews", {
        ownerId: OWNER.subject, instanceId: INSTANCE, runId, report: "r", consolidatedMemory: "m", references: { recipeIds: [], publicationIds: [] }, memoryChanged: false, createdAt,
        cycleInputs: [{ cycleId, basis: "evaluated", digest: "x" }], cycleFindings: [{ cycleId, digest: "x", markdown, decisionAssessments: assessments }],
      });
      // The cycle keeps the list of its evaluations (ADR-109), the latest being the last.
      const cycle = (await ctx.db.get(cycleId))!;
      await ctx.db.patch(cycleId, { evaluations: [...(cycle.evaluations ?? []), { reviewId, digest: "x", asOf: createdAt }] });
    });
  }

  it("carries the latest findings and assessments of up to 3 evaluated cycles", async () => {
    const ids = [];
    for (const number of [1, 2, 3, 4, 5]) ids.push(await seedApprovedCycle(number, "closed", [decision(`d${number}`), decision(`x${number}`, "drop")], 14));
    for (const [index, id] of ids.entries()) {
      const number = index + 1;
      await evaluate(id, number * 10, `Findings of cycle ${number}`, [{ decisionId: `d${number}`, verdict: "supported", justification: `Views at day 14 of cycle ${number}` }]);
    }
    // A later evaluation of cycle 4 replaces the earlier one in the context.
    await evaluate(ids[3]!, 100, "Second findings of cycle 4", [{ decisionId: "d4", verdict: "contradicted", justification: "Views fell once measured" }]);
    const md = await runFile(await startRun());
    expect(md).toMatch(/## Evaluated cycles/);
    // Cycles 5, 4 and 3: the three latest; the cycles 1 and 2 are left out.
    expect(md).toContain("Findings of cycle 5");
    expect(md).toContain("Second findings of cycle 4");
    expect(md).not.toContain("Findings of cycle 4\n");
    expect(md).toContain("Findings of cycle 3");
    expect(md).not.toContain("Findings of cycle 2");
    expect(md).toMatch(/C4-d4[^\n]*\n[\s\S]*contradicted[\s\S]*Views fell once measured/);
    expect(md).toContain("supported");
    // A drop has no assessment.
    expect(md).not.toMatch(/Assessment: [a-z_]+[^\n]*\n[^\n]*C5-x5/);
  });

  it("gives no evaluated section when no cycle was evaluated, and never a cancelled cycle's findings", async () => {
    const closed = await seedApprovedCycle(1, "closed", [decision("d1")], 14);
    const cancelled = await seedApprovedCycle(2, "cancelled", [decision("d2")], 14);
    expect(await runFile(await startRun())).not.toMatch(/## Evaluated cycles/);
    await evaluate(cancelled, 10, "Findings of the cancelled cycle", [{ decisionId: "d2", verdict: "supported", justification: "j" }]);
    await evaluate(closed, 20, "Findings of cycle 1", [{ decisionId: "d1", verdict: "inconclusive", justification: "Too few readings" }]);
    await t.run(async (ctx) => {
      for (const run of await ctx.db.query("runs").collect()) if (run.status === "pending" || run.status === "running") await ctx.db.patch(run._id, { status: "cancelled" });
      await ctx.db.patch(jobId, { runtime: {} });
    });
    const md = await runFile(await startRun());
    expect(md).toContain("Findings of cycle 1");
    expect(md).toContain("Too few readings");
    expect(md).not.toContain("Findings of the cancelled cycle");
  });
});
