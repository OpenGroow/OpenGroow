import { productionTargetsOf, usableTargets, type PlanningOptions } from "@opengroow/protocol/content-planning-config";
import type { LoopItem, LoopOperation, LoopPhaseView } from "@opengroow/protocol/loop-view";
import type { SingleJobType } from "@opengroow/protocol/marketing-loop";
import type { Doc } from "./_generated/dataModel.js";
import type { QueryCtx } from "./_generated/server.js";
import { jobFacts, jobLabelOf, phaseView, type JobFacts } from "./loop_phase_facts.js";
import { chosenAmong, jobsOfType } from "./marketing_loop_jobs.js";
import { isTriggerLive } from "./planning_cycle.js";

// The four Loop phases performed by Jobs: Discover, Understand, Learn and Plan (ADR-097).

type Loop = { instanceId: string; record: Doc<"marketingLoops"> | null };

async function chosenFacts(ctx: QueryCtx, { instanceId, record }: Loop, type: SingleJobType) {
  const job = chosenAmong(record, type, await jobsOfType(ctx, instanceId, type));
  return job ? { job, ...(await jobFacts(ctx, job, jobLabelOf(type))) } : null;
}

const present = <T>(value: T | null): value is T => value !== null;
const noAgent = (what: string): LoopItem => ({ message: `No Agent provides ${what}.`, path: "agents" });

/** Ready as soon as one Source collection runs; the user can always submit a Source by hand. */
export async function discoverPhase(ctx: QueryCtx, { instanceId }: Loop, required: boolean): Promise<LoopPhaseView> {
  const jobs = await ctx.db
    .query("jobs")
    .withIndex("by_instance_type_template", (q) => q.eq("instanceId", instanceId).eq("type", "source_ingestion"))
    .take(100);
  const facts = await Promise.all(jobs.map((job) => jobFacts(ctx, job, jobLabelOf("source_ingestion"))));
  const manual: LoopOperation = { id: "manual-sources", name: "Manual Source submission", kind: "manual", performers: [], trigger: { when: "When you add one" }, path: "sources" };
  const collecting = facts.some((entry) => entry.problems.length === 0);
  return phaseView({
    phase: "discover",
    required,
    operations: [...facts.map((entry) => entry.operation), manual],
    missing: collecting ? [] : facts.length === 0 ? [noAgent(jobLabelOf("source_ingestion"))] : facts.flatMap((entry) => entry.problems),
    blockers: facts.map((entry) => entry.failure).filter(present),
    running: facts.some((entry) => entry.operation.job!.running),
  });
}

/** Source scoring is shown and optional: nothing in the loop depends on its result (ADR-097). */
export async function understandPhase(ctx: QueryCtx, loop: Loop, required: boolean): Promise<LoopPhaseView> {
  const [enrichment, scoring] = await Promise.all([chosenFacts(ctx, loop, "source_enrichment"), chosenFacts(ctx, loop, "source_scoring")]);
  return phaseView({
    phase: "understand",
    required,
    operations: [enrichment?.operation, scoring?.operation].filter((entry): entry is LoopOperation => entry !== undefined),
    missing: enrichment ? enrichment.problems : [noAgent(jobLabelOf("source_enrichment"))],
    blockers: [enrichment?.failure ?? null].filter(present),
    running: [enrichment, scoring].some((entry) => entry?.operation.job!.running),
  });
}

export type ReviewFacts = (JobFacts & { job: Doc<"jobs"> }) | null;

export async function learnPhase(ctx: QueryCtx, loop: Loop): Promise<{ view: LoopPhaseView; review: ReviewFacts }> {
  const review = await chosenFacts(ctx, loop, "strategic_review");
  const view = phaseView({
    phase: "learn",
    operations: review ? [review.operation] : [],
    missing: review ? review.problems : [noAgent(jobLabelOf("strategic_review"))],
    blockers: [review?.failure ?? null].filter(present),
    running: review?.operation.job!.running,
  });
  return { view, review };
}

export async function planPhase(ctx: QueryCtx, loop: Loop, options: PlanningOptions, now: number): Promise<LoopPhaseView> {
  const { instanceId, record } = loop;
  const [planning, draft, approved] = await Promise.all([
    chosenFacts(ctx, loop, "content_planning"),
    ctx.db.query("contentPlans").withIndex("by_instance_status", (q) => q.eq("instanceId", instanceId).eq("status", "draft")).first(),
    ctx.db.query("contentPlans").withIndex("by_instance_status", (q) => q.eq("instanceId", instanceId).eq("status", "approved")).order("desc").first(),
  ]);
  const missing = planning ? [...planning.problems] : [noAgent(jobLabelOf("content_planning"))];
  if (planning && usableTargets(productionTargetsOf(planning.job.config), options).usable.length === 0) {
    const configured = productionTargetsOf(planning.job.config).length > 0;
    missing.push({ message: configured ? "No production target can be planned." : "No production target is set.", path: "jobs" });
  }

  const waiting: LoopItem[] = [];
  if (draft) waiting.push({ message: "A Content Plan is waiting for your approval.", path: "content-plans" });
  else if (record?.automation && !planning?.operation.job!.running && (await isTriggerLive(ctx, record, now))) {
    waiting.push({ message: "The latest Strategic Review is waiting to be planned." });
  }

  const operations: LoopOperation[] = [];
  if (planning) {
    // ADR-099: while automation is on, the recurrence of the chosen planning Job is not read.
    operations.push(record?.automation ? { ...planning.operation, trigger: { when: "After the Strategic Review" }, nextAt: undefined } : planning.operation);
  }
  operations.push({ id: "plan-approval", name: "Content Plan approval", kind: "manual", performers: [], trigger: { when: "When a draft is proposed" }, lastAt: approved?.approvedAt, path: "content-plans" });

  return phaseView({ phase: "plan", operations, missing, blockers: [planning?.failure ?? null].filter(present), waiting, running: planning?.operation.job!.running });
}

/** Why, with automation on, no Strategic Review will lead to a plan (ADR-099); null when one will. */
export async function planningStoppedBy(ctx: QueryCtx, { record }: Loop, review: ReviewFacts, now: number): Promise<LoopItem | null> {
  if (!record?.automation || (await isTriggerLive(ctx, record, now))) return null;
  const stopped = (why: string, path: string) => ({ message: `Nothing will be planned automatically: ${why}`, path });
  if (!review) return stopped("no Strategic Review is set up.", "agents");
  // An inactive Agent also pauses its Job: name the Agent, which is what must be fixed.
  const agentProblem = review.problems.find((problem) => problem.path === "agents");
  if (agentProblem) return stopped(agentProblem.message, "agents");
  if (review.job.state === "paused") return stopped("the Strategic Review is paused.", "jobs");
  return review.failure ? stopped("the last Strategic Review failed.", "jobs") : null;
}
