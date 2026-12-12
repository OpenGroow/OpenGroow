import { vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../../_generated/api";
import schema from "../../schema";
import type { Doc, Id } from "../../_generated/dataModel";
import { insertInstance } from "../instance_fixture";
import { installTemplateRegistry, loadFixtureTemplate } from "./template_registry.helpers";
import { D1 } from "./decisions.helpers";

// A Project with both strategy Jobs (no recurrence, ADR-108) and a video target (issue #360).

const modules = {
  "../_generated/api.ts": () => import("../../_generated/api.js"),
  "../automatic_start.ts": () => import("../../automatic_start.js"),
  "../content_plan_decision.ts": () => import("../../content_plan_decision.js"),
  "../content_plan_review.ts": () => import("../../content_plan_review.js"),
  "../content_planning_dispatch.ts": () => import("../../content_planning_dispatch.js"),
  "../content_planning_jobs.ts": () => import("../../content_planning_jobs.js"),
  "../strategic_configuration.ts": () => import("../../strategic_configuration.js"),
  "../jobs.ts": () => import("../../jobs.js"),
  "../loop_outcomes.ts": () => import("../../loop_outcomes.js"),
  "../loop_phases.ts": () => import("../../loop_phases.js"),
  "../marketing_loop.ts": () => import("../../marketing_loop.js"),
  "../project_agents.ts": () => import("../../project_agents.js"),
  "../runs.ts": () => import("../../runs.js"),
  "../source_jobs.ts": () => import("../../source_jobs.js"),
  "../strategic_review_jobs.ts": () => import("../../strategic_review_jobs.js"),
  "../strategic_cycles.ts": () => import("../../strategic_cycles.js"),
  "../engine_control.ts": () => import("../../engine_control.js"),
  "../project_timezone.ts": () => import("../../project_timezone.js"),
};

export const INSTANCE = "instance-planning-cycle";
const TEMPLATE = "strategy-capable";
const PRODUCER = "producer-capable";
const OWNER = { name: "Owner", email: "owner@example.com", tokenIdentifier: "test|owner-cycle", subject: "owner-cycle" };
const SUCCESS = { status: "success" as const, summary: "received" };
export const DAY = 86_400_000;
export const HOUR = 3_600_000;
/** A Monday, 10:00 UTC. */
const SETUP = Date.UTC(2030, 2, 4, 10);
export const MONDAY = Date.UTC(2030, 2, 11, 6);
export const NEXT_MONDAY = MONDAY + 7 * DAY;

export let t: ReturnType<typeof convexTest>;
let restoreRegistry: () => void;
export const owner = () => t.withIdentity(OWNER);

function producer() {
  const base = loadFixtureTemplate(TEMPLATE);
  const missionTypes = [{ type: "make_video", label: "Video", agentsMd: "make_video.md", kind: "creative", publish: { kind: "video" } }];
  return { ...base, manifest: { ...base.manifest, id: PRODUCER, jobTypes: [], missionTypes } } as unknown as ReturnType<typeof loadFixtureTemplate>;
}

export async function setUpLoop(): Promise<void> {
  vi.useFakeTimers();
  vi.setSystemTime(SETUP);
  restoreRegistry = installTemplateRegistry([INSTANCE], [loadFixtureTemplate(TEMPLATE), producer()]);
  t = convexTest(schema, modules);
  const at = new Date(SETUP).toISOString();
  await t.run((ctx) =>
    insertInstance(ctx, { jobId: "provisioning", status: "running", runtimeStatus: "linked", runtimeReady: true, createdAt: at, openclawId: INSTANCE, updatedAt: at, userId: OWNER.subject }),
  );
  for (const templateId of [TEMPLATE, PRODUCER]) {
    await t.mutation(internal.project_agents.upsert, { instanceId: INSTANCE, templateId, status: "active", workspaceKey: `ws-${templateId}`, openclawAgentName: templateId });
  }
  await t.run((ctx) =>
    ctx.db.insert("publishers", { instanceId: INSTANCE, adapter: "example", url: "https://publisher.example.com", updatedAt: SETUP, targets: [{ target: "blog:example" }] } as never),
  );
  const planning = await jobOf("content_planning");
  await owner().mutation(api.strategic_configuration.save, { instanceId: INSTANCE, cycleDurationDays: 7, observationDays: 30, productionTargets: [{ contentType: "video", quantity: 3, publishTargets: ["blog:example"] }] });
}

export function tearDownLoop(): void {
  vi.useRealTimers();
  restoreRegistry();
}

const reviewState = async (state: "active" | "paused") => {
  const { _id } = await jobOf("strategic_review");
  await t.run((ctx) => ctx.db.patch(_id, { state, nextRunAt: state === "active" ? MONDAY : NEXT_MONDAY }));
};
export const pauseReview = () => reviewState("paused");

export const jobOf = async (type: "strategic_review" | "content_planning") =>
  (await t.run((ctx) => ctx.db.query("jobs").collect())).find((job) => job.type === type)!;

const runsOf = async (type: "strategic_review" | "content_planning") => {
  const { _id } = await jobOf(type);
  return t.run(async (ctx) => (await ctx.db.query("runs").collect()).filter((run) => (run as { jobId?: Id<"jobs"> }).jobId === _id));
};
export const contentPlanningRuns = () => runsOf("content_planning");
export const reviewRuns = () => runsOf("strategic_review");

/** The in-flight Run of the Job, marked running as the dispatcher would. */
export async function runningRun(type: "strategic_review" | "content_planning"): Promise<Id<"runs">> {
  const runId = ((await jobOf(type)).runtime as { inFlightRunId: Id<"runs"> }).inFlightRunId;
  await t.run((ctx) => ctx.db.patch(runId, { status: "running" }));
  return runId;
}

/**
 * The Review of a cycle's preparation at `at`: "Prepare next cycle" opens one, or, when a preparation is open, its
 * Review runs again as after a failure.
 */
export async function cycleReview(at: number = MONDAY): Promise<Id<"runs">> {
  vi.setSystemTime(at);
  const preparing = (await cycles()).find((cycle) => cycle.status === "preparing");
  if (preparing) {
    await t.run((ctx) => ctx.db.patch(preparing._id, { review: { status: "failed" } }));
    await owner().mutation(api.strategic_cycles.retryReview, { cycleId: preparing._id });
  } else {
    await owner().mutation(api.strategic_cycles.prepare, { instanceId: INSTANCE });
  }
  await t.mutation(internal.strategic_review_jobs.tick, {});
  return runningRun("strategic_review");
}

/** A Run Now of the Review at `at`, started by the next tick. */
export async function manualReview(at: number): Promise<Id<"runs">> {
  vi.setSystemTime(at);
  await owner().mutation(api.jobs.runNow, { jobId: (await jobOf("strategic_review"))._id });
  await t.mutation(internal.strategic_review_jobs.tick, {});
  return runningRun("strategic_review");
}

/** The findings a Review owes for the cycles its Run was pinned to: a cautious assessment of each decision that is not a drop. */
async function findingsOwed(runId: Id<"runs">) {
  const run: Doc<"runs"> | null = await t.run((ctx) => ctx.db.get(runId));
  return (run?.strategicReview?.cycleReport ?? [])
    .filter((cycle) => cycle.basis === "evaluated")
    .map((cycle) => ({
      cycleId: cycle.cycleId,
      markdown: `Findings of Cycle #${cycle.number}.`,
      decisionAssessments: cycle.decisions
        .filter((decision) => decision.kind !== "drop")
        .map((decision) => ({ decisionId: decision.id, verdict: decision.funnel.published === 0 ? "not_executed" : "inconclusive", justification: "Evaluated on what was executed." })),
    }));
}

export const completeReview = async (runId: Id<"runs">, consolidatedMemory = "Memory") =>
  await t.mutation(internal.runs.markCompleted, {
    runId, result: SUCCESS,
    strategicReviewEnvelope: { report: "Report", consolidatedMemory, references: {}, cycleFindings: await findingsOwed(runId) },
  });

/** The planning tick, a minute later. */
export async function startPlanning(): Promise<void> {
  vi.setSystemTime(Date.now() + 60_000);
  await t.mutation(internal.content_planning_jobs.tick, {});
}

/** The references of the decisions of the latest approved plan, which a new plan must follow (issue #419). */
async function latestApprovedDecisionRefs(): Promise<string[]> {
  return await t.run(async (ctx) => {
    let latest: { number: number; ids: string[] } | null = null;
    for (const plan of await ctx.db.query("contentPlans").collect()) {
      const cycle = plan.status === "approved" ? await ctx.db.get(plan.strategicCycleId) : null;
      if (cycle && cycle.status !== "cancelled" && (!latest || cycle.number > latest.number)) latest = { number: cycle.number, ids: plan.decisions.map((d: { id: string }) => d.id) };
    }
    return latest ? latest.ids.map((id) => `C${latest!.number}-${id}`) : [];
  });
}

/** The running planning Run returns one video, following the latest approved plan; returns the draft Content Plan. */
export async function draftPlan(items: Array<{ cycleDay: unknown; plannedTime?: string }> = [{ cycleDay: 7 }]) {
  const runId = await runningRun("content_planning");
  const recipeId = await t.run((ctx) =>
    ctx.db.insert("productionRecipes", { instanceId: INSTANCE, templateId: PRODUCER, missionType: "make_video", name: "R", description: "d" } as never),
  );
  const envelope = {
    rationale: "plan",
    decisions: items.length > 0 ? [{ ...D1, follows: await latestApprovedDecisionRefs() }] : [],
    items: items.map(({ cycleDay, plannedTime = "09:00" }) => ({ missionType: "make_video", recipeId, title: "T", brief: "b", cycleDay, plannedTime, decision: "d1", rationale: "w" })),
  };
  await t.mutation(internal.runs.markCompleted, { runId, result: SUCCESS, contentPlanEnvelope: envelope });
  return (await t.run((ctx) => ctx.db.query("contentPlans").collect())).find((plan) => plan.runId === runId)!;
}

/**
 * "Prepare next cycle" from The Engine, then what it schedules: the Strategic Review, completed when one runs, and the
 * planning tick.
 */
export async function prepareCycle() {
  const prepared = await owner().mutation(api.strategic_cycles.prepare, { instanceId: INSTANCE });
  await t.mutation(internal.strategic_review_jobs.tick, {});
  const review = (await jobOf("strategic_review")).runtime as { inFlightRunId?: Id<"runs"> };
  const run = review.inFlightRunId ? await t.run((ctx) => ctx.db.get(review.inFlightRunId!)) : null;
  if (run?.status === "pending") await completeReview(await runningRun("strategic_review"));
  await t.mutation(internal.content_planning_jobs.tick, {});
  return prepared;
}

export const approve = (planId: Id<"contentPlans">) => owner().mutation(api.content_plan_decision.approve, { planId });

export const cycles = () => t.run(async (ctx) => (await ctx.db.query("strategicCycles").collect()).sort((a, b) => a.number - b.number));

export const reject = (planId: Id<"contentPlans">) => owner().mutation(api.content_plan_decision.reject, { planId });
