import { strategicConfigurationOf, usableTargets, type PlanningOptions } from "@opengroow/protocol/strategic-configuration";
import type { LoopItem, LoopOperation, LoopPhaseView } from "@opengroow/protocol/loop-view";
import { NO_PRODUCTION_TARGET, type SingleJobType } from "@opengroow/protocol/marketing-loop";
import type { Doc } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server.js";
import { jobFacts, jobLabelOf, phaseView, type JobFacts } from "./loop_phase_facts";
import { chosenAmong, jobsOfType } from "./marketing_loop_jobs";
import { activeCycleOf, nextIterationOf } from "./strategic_cycle_records";

// The three Loop phases performed by Jobs: Discover, Plan and Learn (ADR-097, ADR-106).

type Loop = { instanceId: string; record: Doc<"marketingLoops"> | null };

async function chosenFacts(ctx: QueryCtx, { instanceId, record }: Loop, type: SingleJobType) {
  const job = chosenAmong(record, type, await jobsOfType(ctx, instanceId, type));
  return job ? { job, ...(await jobFacts(ctx, job, jobLabelOf(type))) } : null;
}

const present = <T>(value: T | null): value is T => value !== null;
const noAgent = (what: string): LoopItem => ({ message: `No Agent provides ${what}.`, path: "agents" });

/**
 * Source collection and Source Enrichment (ADR-106). Collection is ready as soon as one Source collection runs; the
 * user can always submit a Source by hand.
 */
export async function discoverPhase(ctx: QueryCtx, loop: Loop, required: boolean): Promise<LoopPhaseView> {
  const [jobs, enrichment] = await Promise.all([
    ctx.db
      .query("jobs")
      .withIndex("by_instance_type_template", (q) => q.eq("instanceId", loop.instanceId).eq("type", "source_ingestion"))
      .take(100),
    chosenFacts(ctx, loop, "source_enrichment"),
  ]);
  const facts = await Promise.all(jobs.map((job) => jobFacts(ctx, job, jobLabelOf("source_ingestion"))));
  const manual: LoopOperation = { id: "manual-sources", name: "Manual Source submission", kind: "manual", performers: [], trigger: { when: "When you add one" }, path: "sources" };
  const collecting = facts.some((entry) => entry.problems.length === 0);
  const collectionMissing = collecting ? [] : facts.length === 0 ? [noAgent(jobLabelOf("source_ingestion"))] : facts.flatMap((entry) => entry.problems);
  return phaseView({
    phase: "discover",
    required,
    operations: [...facts.map((entry) => entry.operation), ...(enrichment ? [enrichment.operation] : []), manual],
    missing: [...collectionMissing, ...(enrichment ? enrichment.problems : [noAgent(jobLabelOf("source_enrichment"))])],
    blockers: [...facts.map((entry) => entry.failure), enrichment?.failure ?? null].filter(present),
    running: facts.some((entry) => entry.operation.job.running) || enrichment?.operation.job.running,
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
    running: review?.operation.job.running,
  });
  return { view, review };
}

export async function planPhase(ctx: QueryCtx, loop: Loop, options: PlanningOptions): Promise<LoopPhaseView> {
  const { instanceId, record } = loop;
  const [planning, checking, draft, approved] = await Promise.all([
    chosenFacts(ctx, loop, "content_planning"),
    ctx.db.query("contentPlans").withIndex("by_instance_status", (q) => q.eq("instanceId", instanceId).eq("status", "checking")).first(),
    ctx.db.query("contentPlans").withIndex("by_instance_status", (q) => q.eq("instanceId", instanceId).eq("status", "draft")).first(),
    ctx.db.query("contentPlans").withIndex("by_instance_status", (q) => q.eq("instanceId", instanceId).eq("status", "approved")).order("desc").first(),
  ]);
  const missing = planning ? [...planning.problems] : [noAgent(jobLabelOf("content_planning"))];
  const { productionTargets } = strategicConfigurationOf(record?.strategicConfiguration);
  if (planning && usableTargets(productionTargets, options).usable.length === 0) {
    const configured = productionTargets.length > 0;
    missing.push({ message: configured ? "No production target can be planned." : NO_PRODUCTION_TARGET, path: "jobs" });
  }

  const waiting: LoopItem[] = draft ? [{ message: "A Content Plan is waiting for your approval.", path: "content-plans" }] : [];

  const operations: LoopOperation[] = [];
  if (planning) operations.push(planning.operation);
  operations.push({ id: "plan-approval", name: "Content Plan approval", kind: "manual", performers: [], trigger: { when: "When a draft is proposed" }, lastAt: approved?.approvedAt, path: "content-plans" });

  return phaseView({ phase: "plan", operations, missing, blockers: [planning?.failure ?? null].filter(present), waiting, running: planning?.operation.job.running || checking !== null });
}

/** When the next Strategic Review runs: at the renewal of the active cycle (J−2), if the chosen Review can run. */
export async function nextReviewAtOf(ctx: QueryCtx, instanceId: string, review: ReviewFacts): Promise<number | null> {
  if (!review || review.problems.length > 0) return null;
  return (await activeCycleOf(ctx, instanceId))?.renewalAt ?? null;
}

/** Why nothing will be planned automatically (ADR-108): the Review of the preparation failed and nothing was chosen. */
export async function planningStoppedBy(ctx: QueryCtx, instanceId: string): Promise<LoopItem | null> {
  const next = await nextIterationOf(ctx, instanceId);
  if (next?.status !== "preparing" || next.review?.status !== "failed" || next.plannedWithoutReviewAt !== undefined) return null;
  return { message: `Nothing will be planned automatically: the Strategic Review of Cycle #${next.number} failed. Retry the review or plan without it.` };
}
