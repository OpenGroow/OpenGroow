import { v } from "convex/values";
import type { StrategicDecisionKind } from "@opengroow/protocol/strategic-cycle";
import type { Doc, Id } from "./_generated/dataModel.js";
import { query, type QueryCtx } from "./_generated/server.js";
import { CONTENT_PLAN_LIMITS } from "./content_plan_rules.js";
import { ownerIdsFor } from "./instance_ownership.js";
import { contentExecution, publicationTiming, type ContentExecution } from "./late_publication.js";
import { unmetTargetOf, type UnmetReason, type UnmetTarget } from "./unmet_targets.js";

// The Strategic Cycles tab of The Engine (ADR-108, PRD strategic-cycles §9, issue #426): the history of a Project's
// cycles and the execution of one by decision, a funnel (Planned, Created, Published, Unmet with its reason, Late)
// derived on read from the plan, its Missions and their Publications. Nothing is stored.

/** The most cycles the history lists, the newest ones. */
const HISTORY_LIMIT = 24;
/** The most plans read per cycle (a cycle has one approved plan among its drafts). */
const PLANS_PER_CYCLE = 20;
/** Publications read per Mission: one per Publish target. */
const PUBLICATIONS_PER_MISSION = 20;

export type Funnel = {
  planned: number;
  created: number;
  /** Published within the cycle or late; `late` is how many of them were late. */
  published: number;
  late: number;
  pending: number;
  unmet: { total: number; reasons: Partial<Record<UnmetReason, number>> };
};

const emptyFunnel = (): Funnel => ({ planned: 0, created: 0, published: 0, late: 0, pending: 0, unmet: { total: 0, reasons: {} } });

type ContentRow = {
  _id: Id<"plannedContents">;
  title: string;
  state: ContentExecution;
  missionId: Id<"missions"> | null;
  publishAt?: number;
  unmet?: UnmetTarget;
  publications: Array<{ _id: Id<"publications">; target: string; status: Doc<"publications">["status"]; publishedAt?: number; late: boolean }>;
};

/** The plan a cycle executes: its approved one (kept as `cancelled` when the cycle is, issue #422); drafts execute nothing. */
async function planOfRecord(ctx: QueryCtx, cycleId: Id<"strategicCycles">): Promise<Doc<"contentPlans"> | null> {
  const plans = await ctx.db.query("contentPlans").withIndex("by_cycle_status", (q) => q.eq("strategicCycleId", cycleId)).take(PLANS_PER_CYCLE);
  return plans.find((plan) => plan.status === "approved" || plan.status === "cancelled") ?? null;
}

function count(funnel: Funnel, row: ContentRow): void {
  funnel.planned += 1;
  if (row.missionId !== null) funnel.created += 1;
  if (row.state === "published" || row.state === "late") funnel.published += 1;
  if (row.state === "late") funnel.late += 1;
  if (row.state === "pending") funnel.pending += 1;
  if (row.unmet) {
    funnel.unmet.total += 1;
    funnel.unmet.reasons[row.unmet.reason] = (funnel.unmet.reasons[row.unmet.reason] ?? 0) + 1;
  }
}

/** Every approved or cancelled Planned Content of the plan, with where it stands in its cycle. */
async function rowsOf(ctx: QueryCtx, cycle: Doc<"strategicCycles">, plan: Doc<"contentPlans">, now: number): Promise<Array<ContentRow & { decisionId: string }>> {
  const contents = (await ctx.db.query("plannedContents").withIndex("by_plan", (q) => q.eq("planId", plan._id)).take(CONTENT_PLAN_LIMITS.items))
    .filter((content) => content.status === "approved" || content.status === "cancelled")
    .sort((a, b) => a.cycleDay - b.cycleDay || a.plannedTime.localeCompare(b.plannedTime));
  const rows = [];
  for (const content of contents) {
    const missionId = content.production?.missionId ?? null;
    const mission = missionId ? await ctx.db.get(missionId) : null;
    const publications = mission ? await ctx.db.query("publications").withIndex("by_mission", (q) => q.eq("missionId", mission._id)).take(PUBLICATIONS_PER_MISSION) : [];
    const state = contentExecution(content, publications, cycle, now);
    rows.push({
      _id: content._id,
      title: content.title,
      decisionId: content.decisionId,
      state,
      missionId: mission ? mission._id : null,
      publishAt: content.publishAt,
      // A content that stopped for no other reason than the cycle's end without a publication is `not_published`.
      ...(state === "unmet" ? { unmet: unmetTargetOf(content, cycle, mission) ?? { reason: "not_published" as const, message: "It was approved but not published within its cycle." } } : {}),
      publications: publications.map((publication) => ({
        _id: publication._id, target: publication.target, status: publication.status, publishedAt: publication.publishedAt,
        late: publication.status === "published" && publicationTiming(publication, cycle).late,
      })),
    });
  }
  return rows;
}

function cycleSummary(cycle: Doc<"strategicCycles">) {
  const { _id, number, status, configuration, createdAt, approvedAt, startedAt, expectedEndAt, endedAt, review, plannedWithoutReviewAt } = cycle;
  return {
    _id, number, status, createdAt, approvedAt, startedAt, expectedEndAt, endedAt, review, plannedWithoutReviewAt,
    cycleDurationDays: configuration.cycleDurationDays, observationDays: configuration.observationDays, timezone: configuration.timezone,
    productionTargets: configuration.productionTargets,
  };
}

/** The history of a Project's Strategic Cycles, newest first, with the execution counts of each; null for a Project out of reach. */
export const list = query({
  args: { instanceId: v.string() },
  handler: async (ctx, { instanceId }) => {
    if ((await ownerIdsFor(ctx, instanceId)) === null) return null;
    const cycles = await ctx.db.query("strategicCycles").withIndex("by_instance_number", (q) => q.eq("instanceId", instanceId)).order("desc").take(HISTORY_LIMIT);
    const now = Date.now();
    const history = [];
    for (const cycle of cycles) {
      const plan = await planOfRecord(ctx, cycle._id);
      const totals = emptyFunnel();
      if (plan) for (const row of await rowsOf(ctx, cycle, plan, now)) count(totals, row);
      history.push({
        ...cycleSummary(cycle),
        plan: plan ? { _id: plan._id, status: plan.status as string, decisions: plan.decisions.length } : null,
        execution: { planned: totals.planned, published: totals.published, late: totals.late, pending: totals.pending, unmet: totals.unmet.total },
      });
    }
    return history;
  },
});

/** How many of the latest Reviews are read for the evaluations of a cycle. */
const REVIEWS_READ = 40;

/**
 * What the Reviews concluded about a cycle (ADR-108, issue #429): the findings of the latest Review that evaluated
 * it, and links to the earlier ones, which are kept. No evaluation entity: derived from the immutable Reviews.
 */
async function evaluationOf(ctx: QueryCtx, cycle: Doc<"strategicCycles">) {
  const reviews = await ctx.db.query("strategicReviews").withIndex("by_instance_created", (q) => q.eq("instanceId", cycle.instanceId)).order("desc").take(REVIEWS_READ);
  const evaluating = reviews.flatMap((review) => {
    const finding = review.cycleFindings.find((f) => f.cycleId === cycle._id);
    return finding ? [{ review, finding }] : [];
  });
  const [latest, ...earlier] = evaluating;
  if (!latest) return null;
  return {
    latest: { reviewId: latest.review._id, createdAt: latest.review.createdAt, markdown: latest.finding.markdown, assessments: latest.finding.decisionAssessments },
    earlier: earlier.map(({ review }) => ({ reviewId: review._id, createdAt: review.createdAt })),
  };
}

/** One cycle: its plan and, for each decision of the plan, the funnel of the contents that carry it out, and its evaluation. */
export const detail = query({
  args: { cycleId: v.id("strategicCycles") },
  handler: async (ctx, { cycleId }) => {
    const cycle = await ctx.db.get(cycleId);
    if (!cycle || (await ownerIdsFor(ctx, cycle.instanceId)) === null) return null;
    const plan = await planOfRecord(ctx, cycle._id);
    const totals = emptyFunnel();
    const evaluation = await evaluationOf(ctx, cycle);
    if (!plan) return { cycle: cycleSummary(cycle), plan: null, decisions: [], totals, evaluation };
    const rows = await rowsOf(ctx, cycle, plan, Date.now());
    const decisions = plan.decisions.map((decision) => {
      const funnel = emptyFunnel();
      const contents = rows.filter((row) => row.decisionId === decision.id);
      for (const row of contents) {
        count(funnel, row);
        count(totals, row);
      }
      const assessment = evaluation?.latest.assessments.find((a) => a.decisionId === decision.id) ?? null;
      return { id: decision.id, kind: decision.kind as StrategicDecisionKind, statement: decision.statement, funnel, contents, assessment };
    });
    return { cycle: cycleSummary(cycle), plan: { _id: plan._id, status: plan.status as string }, decisions, totals, evaluation };
  },
});

/** The execution funnel of one cycle's plan of record, as of `now`; all zero for a cycle without plan. */
export async function cycleExecution(ctx: QueryCtx, cycle: Doc<"strategicCycles">, now: number): Promise<Funnel> {
  const totals = emptyFunnel();
  const plan = await planOfRecord(ctx, cycle._id);
  if (plan) for (const row of await rowsOf(ctx, cycle, plan, now)) count(totals, row);
  return totals;
}
