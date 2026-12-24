import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import type { Id } from "../_generated/dataModel";
import { insertInstance } from "./instance_fixture";
import { installTemplateRegistry, loadFixtureTemplate } from "./helpers/template_registry.helpers";
import { stubFakeMcp, type FakeAnswer, type RpcRequest } from "./helpers/fake_mcp_server.helpers";
import { prepareWithoutReview } from "./helpers/planning_request.helpers";
import { D1 } from "./helpers/decisions.helpers";
import { insertCustomRecipe } from "./helpers/starting_recipe.helpers";
import { earlierPlanInfo } from "../strategic_decision_history";
import { parseCycleFindings } from "../strategic_review_rules";
import { buildContentPlanningRunFile } from "../content_planning_dispatch";

// ADR-111 (#458): the Planned Contents of a Mission type declaring a Feasibility Check are planned by its service
// before the draft is shown. The fake MCP server plays that service.

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../automatic_start.ts": () => import("../automatic_start"),
  "../content_plan_decision.ts": () => import("../content_plan_decision"),
  "../content_plan_edit.ts": () => import("../content_plan_edit"),
  "../content_plan_review.ts": () => import("../content_plan_review"),
  "../content_planning_dispatch.ts": () => import("../content_planning_dispatch"),
  "../content_planning_jobs.ts": () => import("../content_planning_jobs"),
  "../engine_control.ts": () => import("../engine_control"),
  "../feasibility_checks.ts": () => import("../feasibility_checks"),
  "../feasibility_checks_node.ts": () => import("../feasibility_checks_node"),
  "../jobs.ts": () => import("../jobs"),
  "../loop_outcomes.ts": () => import("../loop_outcomes"),
  "../missions.ts": () => import("../missions"),
  "../production_start.ts": () => import("../production_start"),
  "../project_agents.ts": () => import("../project_agents"),
  "../runs.ts": () => import("../runs"),
  "../source_jobs.ts": () => import("../source_jobs"),
  "../strategic_configuration.ts": () => import("../strategic_configuration"),
  "../strategic_cycles.ts": () => import("../strategic_cycles"),
};

const INSTANCE = "instance-feasibility";
const STRATEGY = "strategy-capable";
const PRODUCER = "producer-checked";
const OWNER = { name: "Owner", email: "owner@example.com", tokenIdentifier: "test|owner-fc", subject: "owner-fc" };
const NOW = Date.UTC(2030, 2, 4, 10);
const D2 = { id: "d2", kind: "explore" as const, statement: "Try the other subject", rationale: "Never tried", follows: [] as string[] };
const PLAN_PAYLOAD = { keyword: "letter", articlePlan: { steps: ["outline"], words: 900 } };

function producer() {
  const base = loadFixtureTemplate(STRATEGY);
  const type = (name: string, extra: Record<string, unknown> = {}) => ({ type: name, label: name, agentsMd: `${name}.md`, kind: "creative", publish: { kind: "video" }, ...extra });
  return {
    ...base,
    manifest: {
      ...base.manifest, id: PRODUCER, jobTypes: [],
      mcpServers: [{ name: "producer-mcp", transport: "streamable-http", url: "https://producer.example.com/mcp" }],
      missionTypes: [
        type("make_checked", {
          payload: JSON.stringify({ keyword: "", articlePlan: null, publishTargets: [] }),
          feasibility: { server: "producer-mcp", mcpTool: "check_feasibility", statusTool: "get_feasibility_status" },
        }),
        type("make_plain"),
        type("make_image", { publish: { kind: "image" } }),
      ],
    },
  } as unknown as ReturnType<typeof loadFixtureTemplate>;
}

type T = ReturnType<typeof convexTest>;
let t: T;
let restoreRegistry: () => void;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  restoreRegistry = installTemplateRegistry([INSTANCE], [loadFixtureTemplate(STRATEGY), producer()]);
  t = convexTest(schema, modules);
  const at = new Date(NOW).toISOString();
  await t.run((ctx) =>
    insertInstance(ctx, { jobId: "provisioning", status: "running", runtimeStatus: "linked", runtimeReady: true, createdAt: at, openclawId: INSTANCE, updatedAt: at, userId: OWNER.subject }),
  );
  for (const templateId of [STRATEGY, PRODUCER]) {
    const agent = { instanceId: INSTANCE, templateId, status: "active" as const, workspaceKey: `ws-${templateId}`, openclawAgentName: templateId };
    const agentId = await t.mutation(internal.project_agents.upsert, agent);
    await t.run((ctx) => ctx.db.patch(agentId, { config: { apiKey: "key-1" } }));
  }
  await t.run((ctx) => ctx.db.insert("publishers", { instanceId: INSTANCE, adapter: "example", url: "https://publisher.example.com", updatedAt: NOW, targets: [{ target: "blog:example" }] } as never));
  await owner().mutation(api.strategic_configuration.save, { instanceId: INSTANCE, cycleDurationDays: 7, observationDays: 30, productionTargets: [{ contentType: "video", quantity: 3, publishTargets: ["blog:example"] }] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  restoreRegistry();
});

const owner = () => t.withIdentity(OWNER);
const tool = (structuredContent: unknown): FakeAnswer => ({ result: { content: [{ type: "text", text: JSON.stringify(structuredContent) }], structuredContent } });
const completed = (output: unknown) => ({ status: "completed", output });
const feasible = (payload: Record<string, unknown> = PLAN_PAYLOAD) => completed({ feasible: true, summary: "Plan of 900 words", payload });

type Service = { start?: (args: Record<string, unknown>, index: number) => FakeAnswer; status?: (runId: string) => unknown };

/** The production service: each check is a run named after its position, `run-1`, `run-2`... */
function service({ start, status = () => feasible() }: Service = {}) {
  const started: Array<Record<string, unknown>> = [];
  const fake = stubFakeMcp((request: RpcRequest) => {
    const args = (request.params?.arguments ?? {}) as Record<string, unknown>;
    if (request.params?.name === "check_feasibility") {
      started.push(args);
      return start ? start(args, started.length) : tool({ runId: `run-${started.length}` });
    }
    return tool(status(args.runId as string));
  });
  return { ...fake, started };
}

/** A planning Run returns `titles` of one Mission type; the result is persisted, no check has run yet. */
async function planned(titles: string[] = ["First", "Second"], missionType = "make_checked", decisions: Array<typeof D1 | typeof D2> = [D1]) {
  await prepareWithoutReview(t, owner(), INSTANCE);
  await t.mutation(internal.content_planning_jobs.tick, {});
  const job = (await t.run((ctx) => ctx.db.query("jobs").collect())).find((row) => row.type === "content_planning")!;
  const runId = (job.runtime as { inFlightRunId: Id<"runs"> }).inFlightRunId;
  await t.run((ctx) => ctx.db.patch(runId, { status: "running" }));
  const recipeId = await t.run((ctx) => insertCustomRecipe(ctx, INSTANCE, { templateId: PRODUCER, missionType }));
  await t.mutation(internal.runs.markCompleted, {
    runId, result: { status: "success", summary: "ok" },
    contentPlanEnvelope: {
      rationale: "plan", decisions,
      // Each decision is carried out by the title at its position, the last one by every title left.
      items: titles.map((title, index) => ({ missionType, recipeId, title, brief: `Brief of ${title}`, cycleDay: index + 1, plannedTime: "09:00", decision: decisions[Math.min(index, decisions.length - 1)]!.id, rationale: "w" })),
    },
  });
  return runId;
}

/** Time passes in steps, so that a call is answered before a later timer fires, until no check is left to make. */
async function runChecks() {
  for (let step = 0; step < 200; step += 1) {
    await vi.advanceTimersByTimeAsync(5_000);
    await t.finishInProgressScheduledFunctions();
    const rows = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    if (!rows.some((row) => row.state.kind === "pending" || row.state.kind === "inProgress")) return;
  }
  throw new Error("The checks never ended.");
}
const draft = () => owner().query(api.content_plan_review.current, { instanceId: INSTANCE });
const engine = () => owner().query(api.engine_control.get, { instanceId: INSTANCE });
const checksOf = async () => (await draft())!.contents.map((content) => content.feasibility);
const approve = async () => owner().mutation(api.content_plan_decision.approve, { planId: (await draft())!._id as Id<"contentPlans"> });

async function missionOfFirstContent() {
  const content = (await t.run((ctx) => ctx.db.query("plannedContents").collect())).find((row) => row.title === "First")!;
  const started = await owner().mutation(api.production_start.start, { contentId: content._id });
  if (!started.ok) throw new Error(started.message);
  return (await t.run((ctx) => ctx.db.get(started.missionId)))!;
}

describe("a plan of checked contents", () => {
  it("shows the draft only once every content is checked, and The Engine says the preparation is checking", async () => {
    const { started, seen } = service();
    await planned();

    expect(await draft()).toBeNull();
    expect(await engine()).toMatchObject({ nextAction: null, preparation: { number: 1, step: "checking" } });

    await runChecks();

    expect(await checksOf()).toEqual([
      { status: "feasible", summary: "Plan of 900 words" },
      { status: "feasible", summary: "Plan of 900 words" },
    ]);
    expect(await engine()).toMatchObject({ nextAction: { kind: "review_plan" }, preparation: null });
    // One content after the other, each told what is already taken.
    expect(started).toEqual([
      { key: expect.any(String), title: "First", brief: "Brief of First", taken: [] },
      { key: expect.any(String), title: "Second", brief: "Brief of Second", taken: [PLAN_PAYLOAD] },
    ]);
    expect(started[0]!.key).not.toBe(started[1]!.key);
    expect(seen.find((request) => request.method === "tools/call")!.headers.authorization).toBe("Bearer key-1");
  });

  it("keeps polling while the service is running", async () => {
    let polls = 0;
    service({ status: () => (++polls < 3 ? { status: "running" } : feasible()) });
    await planned(["First"]);
    await runChecks();
    expect(polls).toBe(3);
    expect(await checksOf()).toMatchObject([{ status: "feasible" }]);
  });

  it("starts no second planning and counts nothing to approve while checking", async () => {
    const { started } = service({ status: () => ({ status: "running" }) });
    await planned(["First"]);
    await prepareWithoutReview(t, owner(), INSTANCE);
    await t.mutation(internal.content_planning_jobs.tick, {});

    expect(await t.run((ctx) => ctx.db.query("runs").collect())).toHaveLength(1);
    expect(await t.run((ctx) => ctx.db.query("contentPlans").collect())).toHaveLength(1);
    expect((await owner().query(api.strategic_cycles.current, { instanceId: INSTANCE }))!.next).toMatchObject({ checking: true, hasDraft: false });
    const outcomes = await owner().query(api.loop_outcomes.get, { instanceId: INSTANCE });
    expect(outcomes!.metrics.plan.find((metric) => metric.label === "Awaiting approval")).toMatchObject({ value: 0 });
    expect(started).toHaveLength(0);
  });
});

describe("a check that does not say feasible", () => {
  const failures: Array<[string, Service, RegExp]> = [
    ["a failed call", { start: () => ({ result: { content: [{ type: "text", text: "Keyword batch not validated" }], isError: true } }) }, /Keyword batch not validated/],
    ["an answer without a runId", { start: () => tool({}) }, /invalid answer/i],
    ["a failed run", { status: () => ({ status: "failed" }) }, /failed/i],
    ["a failed run that says why", { status: () => ({ runId: "run-1", status: "failed", error: "Search results are unavailable" }) }, /^Search results are unavailable$/],
    ["a refused start", { start: () => ({ result: { content: [{ type: "text", text: JSON.stringify({ message: "Keyword batch awaits validation" }) }], isError: true } }) }, /^Keyword batch awaits validation$/],
    ["a completed run without output", { status: () => ({ status: "completed" }) }, /invalid answer/i],
    ["an unknown status", { status: () => ({ status: "done" }) }, /invalid answer/i],
    ["an undeclared payload key", { status: () => feasible({ keywordId: "7" }) }, /keywordId/],
    ["a payload key Convex cannot store", { status: () => feasible({ articlePlan: { $ref: "x" } }) }, /\$ref/],
    ["a check still running after 15 minutes", { status: () => ({ status: "running" }) }, /15 minutes/],
  ];

  it.each(failures)("leaves the content unchecked on %s, and the plan can be approved", async (_what, answers, reason) => {
    service(answers);
    await planned(["First"]);
    await runChecks();

    expect(await checksOf()).toEqual([{ status: "unchecked", reason: expect.stringMatching(reason) }]);
    expect(await approve()).toEqual({ ok: true });
    expect((await missionOfFirstContent()).payload).toEqual({ keyword: "", articlePlan: null, publishTargets: ["blog:example"], publishAt: expect.any(Number) });
  });
});

describe("a transient failure", () => {
  const unreachable = (): never => {
    throw new TypeError("fetch failed");
  };

  it.each(["start", "status"] as const)("of the %s call is tried again", async (call) => {
    let calls = 0;
    const fail = () => ++calls <= 2;
    const { started } = service(
      call === "start"
        ? { start: () => (fail() ? unreachable() : tool({ runId: "run-1" })) }
        : { status: () => (fail() ? unreachable() : feasible()) },
    );
    await planned(["First"]);
    await runChecks();

    expect(await checksOf()).toMatchObject([{ status: "feasible" }]);
    expect(new Set(started.map((args) => args.key)).size).toBe(1);
  });

  it("leaves the content unchecked after two retries", async () => {
    let calls = 0;
    service({ status: () => (++calls, unreachable()) });
    await planned(["First"]);
    await runChecks();

    expect(calls).toBe(3);
    expect(await checksOf()).toMatchObject([{ status: "unchecked" }]);
  });
});

const infeasible = (summary: string) => completed({ feasible: false, summary });
/** The service refuses the runs named here, with their reason. */
const refusing = (reasons: Record<string, string>): Service => ({ status: (runId) => (reasons[runId] ? infeasible(reasons[runId]!) : feasible()) });
const runOf = (runId: Id<"runs">) => owner().query(api.runs.get, { runId });

const planningRuns = () => t.run((ctx) => ctx.db.query("runs").collect());
/** The Content Planning Run asking for replacements that is waiting to be executed. */
async function replacementRun() {
  const run = (await planningRuns()).find((row) => row.status === "pending" && row.contentPlanning?.replacement);
  if (!run) throw new Error("No replacement Run is waiting.");
  await t.run((ctx) => ctx.db.patch(run._id, { status: "running" }));
  return run;
}

/** The Strategy Agent answers: each replacement takes the place of the refused content it names (`r1`, `r2`...). */
async function answer(replacements: Array<{ replaces: string; title: string; missionType?: string; recipeId?: Id<"productionRecipes"> }>) {
  const run = await replacementRun();
  const refused = run.contentPlanning!.replacement!.refused;
  await t.mutation(internal.runs.markCompleted, {
    runId: run._id, result: { status: "success", summary: "ok" },
    contentPlanEnvelope: {
      replacements: replacements.map(({ replaces, title, missionType, recipeId }) => {
        const content = refused.find((entry: { ref: string }) => entry.ref === replaces);
        return { replaces, missionType: missionType ?? content?.missionType ?? "make_checked", recipeId: recipeId ?? content?.recipeId ?? "x", title, brief: `Brief of ${title}`, rationale: "w" };
      }),
    },
  });
  return run._id;
}

/** The replacement Run of the refused contents ends without any. */
const replaceNothing = () => answer([]);

describe("an infeasible content", () => {
  it("is not stored in the draft, and its reason stays on the planning Run", async () => {
    service(refusing({ "run-2": "Only shops rank for it" }));
    const runId = await planned();
    await runChecks();
    await replaceNothing();

    expect((await draft())!.contents.map((content) => content.title)).toEqual(["First"]);
    expect(await t.run((ctx) => ctx.db.query("plannedContents").collect())).toHaveLength(1);
    expect(await runOf(runId)).toMatchObject({ status: "completed", droppedContents: [{ title: "Second", reason: "Only shops rank for it" }] });
    expect(await engine()).toMatchObject({ nextAction: { kind: "review_plan" } });
  });

  it("leaves a plan below its targets that can be approved, its decision left without content not executed", async () => {
    service(refusing({ "run-2": "Only shops rank for it" }));
    await planned(["First", "Second"], "make_checked", [D1, D2]);
    await runChecks();
    await replaceNothing();

    expect((await draft())!.decisions.map((decision) => decision.id)).toEqual(["d1", "d2"]);
    expect(await approve()).toEqual({ ok: true });

    const report = await t.run(async (ctx) => {
      const plan = (await ctx.db.query("contentPlans").first())!;
      const cycle = (await ctx.db.get(plan.strategicCycleId))!;
      const { decisions } = await earlierPlanInfo(ctx, { cycle, plan }, { asOf: NOW });
      return [{ cycleId: cycle._id, number: cycle.number, digest: "x", basis: "evaluated", decisions: decisions.map((d, index) => ({ ...d, id: ["d1", "d2"][index] })) }] as unknown as Parameters<typeof parseCycleFindings>[1];
    });
    const assessed = parseCycleFindings(
      [{ cycleId: report[0]!.cycleId, markdown: "m", decisionAssessments: ["d1", "d2"].map((decisionId) => ({ decisionId, verdict: "inconclusive", justification: "j" })) }],
      report,
    );
    expect(assessed).toMatchObject({ ok: true, value: [{ decisionAssessments: [{ decisionId: "d1" }, { decisionId: "d2", verdict: "not_executed" }] }] });
  });

  it("fails the preparation and lists the reasons when nothing is left", async () => {
    service(refusing({ "run-1": "Only shops rank for it", "run-2": "No search volume" }));
    const runId = await planned();
    await runChecks();
    const replacementId = await replaceNothing();

    expect(await draft()).toBeNull();
    expect(await t.run((ctx) => ctx.db.query("contentPlans").collect())).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("plannedContents").collect())).toEqual([]);
    const reasons = [{ title: "First", reason: "Only shops rank for it" }, { title: "Second", reason: "No search volume" }];
    const message = 'Nothing in the Content Plan is feasible. "First": Only shops rank for it "Second": No search volume';
    expect(await runOf(runId)).toMatchObject({ status: "completed", droppedContents: reasons });
    expect(await runOf(replacementId)).toMatchObject({ status: "failed", errorMessage: message, droppedContents: reasons });
    const job = (await t.run((ctx) => ctx.db.query("jobs").collect())).find((row) => row.type === "content_planning")!;
    expect(job).toMatchObject({ lastOutcome: "failed", lastError: message });
    expect(await engine()).toMatchObject({ nextAction: { kind: "retry_planning", droppedContents: reasons }, preparation: null });
  });
});

describe("the replacement round", () => {
  it("asks the Strategy Agent for replacements and checks them before the draft appears", async () => {
    const { started } = service(refusing({ "run-2": "Only shops rank for it" }));
    await planned(["First", "Second"], "make_checked", [D1, D2]);
    await runChecks();

    expect(await draft()).toBeNull();
    expect(await engine()).toMatchObject({ nextAction: null, preparation: { step: "checking" } });
    const run = await replacementRun();
    const inputs = (await t.query(internal.content_planning_dispatch.loadDispatchInputs, { runId: run._id }))!;
    const file = buildContentPlanningRunFile(inputs.cycle, inputs.feedback, inputs.replacement);
    expect(file).toContain("## Replacement request");
    expect(file).toContain('"ref": "r1"');
    expect(file).toContain("Brief of Second");
    expect(file).toContain("Only shops rank for it");
    expect(file).toContain("First");
    await t.run((ctx) => ctx.db.patch(run._id, { status: "pending" }));

    await answer([{ replaces: "r1", title: "Third" }]);
    expect(await draft()).toBeNull();
    await runChecks();

    expect(started[2]).toEqual({ key: expect.any(String), title: "Third", brief: "Brief of Third", taken: [PLAN_PAYLOAD] });
    expect((await draft())!.contents).toMatchObject([
      { title: "First", decisionId: "d1", contentType: "video", cycleDay: 1 },
      { title: "Third", decisionId: "d2", contentType: "video", cycleDay: 2, plannedTime: "09:00", feasibility: { status: "feasible" } },
    ]);
    expect(await approve()).toEqual({ ok: true });
  });

  it("drops a replacement refused again, with no further round", async () => {
    service(refusing({ "run-2": "Only shops rank for it", "run-3": "No search volume" }));
    const runId = await planned();
    await runChecks();
    await answer([{ replaces: "r1", title: "Third" }]);
    await runChecks();

    expect((await draft())!.contents.map((content) => content.title)).toEqual(["First"]);
    expect(await planningRuns()).toHaveLength(2);
    expect(await runOf(runId)).toMatchObject({ droppedContents: [{ title: "Second", reason: "Only shops rank for it" }, { title: "Third", reason: "No search volume" }] });
    const job = (await t.run((ctx) => ctx.db.query("jobs").collect())).find((row) => row.type === "content_planning")!;
    expect(job).toMatchObject({ lastOutcome: "succeeded", lastSummary: "Content Plan drafted with 1 content, 1 dropped as infeasible, waiting for review" });
  });

  it("drops the refused contents when the replacement Run fails", async () => {
    service(refusing({ "run-2": "Only shops rank for it" }));
    await planned();
    await runChecks();
    const run = await replacementRun();
    await t.mutation(internal.runs.markFailed, { runId: run._id, code: "dispatch_failed", message: "runtime down" });

    expect((await draft())!.contents.map((content) => content.title)).toEqual(["First"]);
    expect(await engine()).toMatchObject({ nextAction: { kind: "review_plan" }, preparation: null });
    const job = (await t.run((ctx) => ctx.db.query("jobs").collect())).find((row) => row.type === "content_planning")!;
    expect(job).toMatchObject({ lastOutcome: "succeeded" });
    expect(job.lastError).toBeUndefined();
  });

  it("gives a refused result back to the Agent, then drops the refused contents", async () => {
    service(refusing({ "run-2": "Only shops rank for it" }));
    await planned();
    await runChecks();
    const first = await answer([{ replaces: "r9", title: "Third" }]);
    expect(await runOf(first)).toMatchObject({ status: "failed", errorMessage: expect.stringContaining("replacements[0]") });
    const second = await replacementRun();
    const inputs = (await t.query(internal.content_planning_dispatch.loadDispatchInputs, { runId: second._id }))!;
    expect(inputs.feedback).toEqual([expect.stringContaining("replacements[0]")]);
    await t.run((ctx) => ctx.db.patch(second._id, { status: "pending" }));
    await answer([{ replaces: "r9", title: "Third" }]);
    await answer([{ replaces: "r9", title: "Third" }]);

    expect((await draft())!.contents.map((content) => content.title)).toEqual(["First"]);
    expect(await planningRuns()).toHaveLength(4);
  });

  it("fails the preparation with the first reasons when the replacement Run fails with nothing left", async () => {
    service(refusing({ "run-1": "Only shops rank for it" }));
    await planned(["First"]);
    await runChecks();
    const run = await replacementRun();
    await t.mutation(internal.runs.markFailed, { runId: run._id, code: "dispatch_failed", message: "runtime down" });

    expect(await t.run((ctx) => ctx.db.query("contentPlans").collect())).toEqual([]);
    expect(await engine()).toMatchObject({ nextAction: { kind: "retry_planning", droppedContents: [{ title: "First", reason: "Only shops rank for it" }] } });
    expect(await runOf(run._id)).toMatchObject({ status: "failed", errorMessage: expect.stringContaining("runtime down") });
  });

  it("asks for nothing when a content is only unchecked", async () => {
    service({ status: () => ({ status: "failed" }) });
    await planned();
    await runChecks();

    expect(await planningRuns()).toHaveLength(1);
    expect((await draft())!.contents).toHaveLength(2);
  });

  it("is not ended by the deadline of an earlier check", async () => {
    service(refusing({ "run-2": "Only shops rank for it" }));
    await planned();
    await runChecks();
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    await t.finishInProgressScheduledFunctions();

    expect(await draft()).toBeNull();
    await answer([{ replaces: "r1", title: "Third" }]);
    await runChecks();
    expect((await draft())!.contents).toHaveLength(2);
  });

  it("refuses a replacement of another Content Type", async () => {
    service(refusing({ "run-2": "Only shops rank for it" }));
    const productionTargets = ["video", "image"].map((contentType) => ({ contentType, quantity: 3, publishTargets: ["blog:example"] }));
    await owner().mutation(api.strategic_configuration.save, { instanceId: INSTANCE, cycleDurationDays: 7, observationDays: 30, productionTargets });
    await planned();
    await runChecks();
    const recipeId = await t.run((ctx) => insertCustomRecipe(ctx, INSTANCE, { templateId: PRODUCER, missionType: "make_image" }));

    const first = await answer([{ replaces: "r1", title: "Third", missionType: "make_image", recipeId }]);

    expect(await runOf(first)).toMatchObject({ status: "failed", errorMessage: expect.stringMatching(/replacements\[0\].*video/) });
  });
});

describe("production of a checked content", () => {
  it("holds the returned payload over the defaults, never over the Publish targets or publication time", async () => {
    service({ status: () => feasible({ ...PLAN_PAYLOAD, publishTargets: ["evil:x"] }) });
    await planned(["First"]);
    await runChecks();
    expect(await approve()).toEqual({ ok: true });

    const content = (await t.run((ctx) => ctx.db.query("plannedContents").collect()))[0]!;
    expect((await missionOfFirstContent()).payload).toEqual({ ...PLAN_PAYLOAD, publishTargets: ["blog:example"], publishAt: content.publishAt });
  });
});

const contentNamed = async (title: string) => (await draft())!.contents.find((content) => content.title === title)!;
const edit = async (title: string, changes: { title?: string; brief?: string; cycleDay?: number; recipeId?: Id<"productionRecipes"> }) =>
  owner().mutation(api.content_plan_edit.update, { contentId: (await contentNamed(title))._id, ...changes });

describe("editing the title or Brief of a draft content", () => {
  it("checks it again, refuses Approve meanwhile, and takes the new payload", async () => {
    const words = (n: number) => ({ keyword: `kw-${n}`, articlePlan: { words: n } });
    const { started } = service({ status: (runId) => feasible(words(runId === "run-1" ? 1 : 2)) });
    await planned(["First"]);
    await runChecks();

    await edit("First", { brief: "A new angle" });

    expect((await contentNamed("First")).feasibility).toMatchObject({ status: expect.stringMatching(/pending|checking/) });
    expect(await approve()).toEqual({ ok: false, reason: "checking", message: expect.stringMatching(/checked/) });

    await runChecks();

    expect(started[1]).toEqual({ key: expect.any(String), title: "First", brief: "A new angle", taken: [] });
    expect(started[1]!.key).not.toBe(started[0]!.key);
    expect(await approve()).toEqual({ ok: true });
    expect((await missionOfFirstContent()).payload).toMatchObject(words(2));
  });

  const refusal = () => completed({ feasible: false, summary: "Only shops rank for it" });

  it("restores the previous text and payload with the reason when the new text is refused", async () => {
    service({ status: (runId) => (runId === "run-1" ? feasible() : refusal()) });
    await planned(["First"]);
    await runChecks();

    await edit("First", { title: "Refused title", brief: "Refused brief", cycleDay: 5 });
    await runChecks();

    expect(await contentNamed("First")).toMatchObject({
      brief: "Brief of First", cycleDay: 5,
      feasibility: { status: "feasible", summary: "Plan of 900 words" },
      editRefusal: "Only shops rank for it",
    });
    expect(await approve()).toEqual({ ok: true });
    expect((await missionOfFirstContent()).payload).toMatchObject(PLAN_PAYLOAD);
  });

  it("restores the last accepted version when a content is edited again while being checked", async () => {
    service({ status: (runId) => (runId === "run-1" ? feasible() : refusal()) });
    await planned(["First"]);
    await runChecks();

    await edit("First", { title: "Second thought" });
    await edit("Second thought", { title: "Third thought" });
    await runChecks();

    expect(await contentNamed("First")).toMatchObject({ title: "First", editRefusal: "Only shops rank for it" });
  });

  it("forgets the refusal at the next edit, and keeps an edit that could not be checked", async () => {
    service({ status: (runId) => (runId === "run-1" ? feasible() : runId === "run-2" ? refusal() : { status: "failed" }) });
    await planned(["First"]);
    await runChecks();
    await edit("First", { brief: "Refused brief" });
    await runChecks();

    await edit("First", { brief: "Another brief" });
    await runChecks();

    const content = await contentNamed("First");
    expect(content).toMatchObject({ brief: "Another brief", feasibility: { status: "unchecked" } });
    expect(content.editRefusal).toBeUndefined();
  });

  it("ignores the result for a text that has changed", async () => {
    let second = "running";
    service({ status: (runId) => (runId === "run-2" ? (second === "running" ? { status: "running" } : refusal()) : feasible({ keyword: runId, articlePlan: null })) });
    await planned(["First"]);
    await runChecks();
    await edit("First", { brief: "Slow one" });
    await vi.advanceTimersByTimeAsync(5_000);
    await t.finishInProgressScheduledFunctions();

    await edit("First", { brief: "Final one" });
    second = "done";
    await runChecks();

    const content = await contentNamed("First");
    expect(content).toMatchObject({ brief: "Final one", feasibility: { status: "feasible" } });
    expect(content.editRefusal).toBeUndefined();
  });

  it("gives a text checked again its own deadline and poll chain", async () => {
    let second = false;
    const polled: string[] = [];
    service({ status: (runId) => { polled.push(runId); return second ? { status: "running" } : feasible(); } });
    await planned(["First"]);
    await runChecks();
    second = true;
    const pass = async (ms: number) => {
      for (let elapsed = 0; elapsed < ms; elapsed += 5_000) {
        await vi.advanceTimersByTimeAsync(5_000);
        await t.finishInProgressScheduledFunctions();
      }
    };

    await edit("First", { brief: "Text A" });
    await pass(10 * 60_000);
    await edit("First", { brief: "Text B" });
    await edit("First", { brief: "Text A" });
    // Past the deadline of the first check of this text, not of the one running.
    await pass(6 * 60_000);

    expect((await contentNamed("First")).feasibility).toEqual({ status: "checking" });
    polled.length = 0;
    await pass(2 * 60_000);
    expect(polled).toHaveLength(4);
  });

  it("tells the check of another edit that the payload under re-check is still taken", async () => {
    const { started } = service({ status: (runId) => (runId === "run-3" ? refusal() : feasible({ keyword: runId, articlePlan: null })) });
    await planned();
    await runChecks();

    await edit("First", { brief: "Refused brief" });
    await edit("Second", { brief: "Another brief" });
    await runChecks();

    expect(started[3]).toMatchObject({ title: "Second", taken: [{ keyword: "run-1", articlePlan: null }] });
  });

  it("shows no running check on a plan decided meanwhile", async () => {
    service();
    await planned(["First"]);
    await runChecks();
    await edit("First", { brief: "A new angle" });
    const planId = (await draft())!._id as Id<"contentPlans">;

    await owner().mutation(api.content_plan_decision.reject, { planId });

    const [rejected] = (await owner().query(api.content_plan_review.planDetail, { planId }))!;
    expect(rejected!.feasibility).toBeUndefined();
  });

  it("checks nothing for a new Recipe, cycle day or time", async () => {
    const { started } = service();
    await planned(["First"]);
    await runChecks();
    const recipeId = await t.run((ctx) => insertCustomRecipe(ctx, INSTANCE, { templateId: PRODUCER, missionType: "make_checked", name: "Other" }));

    await edit("First", { recipeId, cycleDay: 3 });
    await edit("First", { title: "First" });

    expect(await checksOf()).toMatchObject([{ status: "feasible" }]);
    await runChecks();
    expect(started).toHaveLength(1);
  });

  it("checks nothing for a Mission type without the declaration", async () => {
    const { seen } = service();
    await planned(["First"], "make_plain");

    await edit("First", { brief: "A new angle" });
    await runChecks();

    expect(await checksOf()).toEqual([undefined]);
    expect(seen).toEqual([]);
  });
});

describe("a Mission type without the declaration", () => {
  it("shows the draft at once and calls no service", async () => {
    const { seen } = service();
    await planned(["First"], "make_plain");

    expect(await checksOf()).toEqual([undefined]);
    await runChecks();
    expect(seen).toEqual([]);
  });
});
