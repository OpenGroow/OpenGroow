import { decisionRef, parseDecisionRef } from "@opengroow/protocol/strategic-cycle";
import type { Doc, Id } from "./_generated/dataModel.js";
import type { QueryCtx } from "./_generated/server.js";
import { executedPlanOf } from "./cycle_cancellation.js";
import { CONTENT_PLAN_LIMITS } from "./content_plan_rules.js";
import { CONTENTS_PER_DECISION, type EarlierContentState, type EarlierPlanInfo } from "./mission_dispatcher/strategic_decisions_context.js";

// The earlier Strategic decisions a preparation builds on (issue #419, PRD §11): the reference plan, the latest
// approved plan of a non-cancelled cycle before the one being prepared, and the latest cancelled plan after it,
// which is context only. Bounded reads; no Convex function here.

/** How many earlier cycles are looked through for the reference plan: cancellations are rare. */
const LOOKBACK_CYCLES = 20;
/** A plan holds at most this many contents. */
const MAX_PLAN_CONTENTS = CONTENT_PLAN_LIMITS.items;

export type PlanOfCycle = { cycle: Doc<"strategicCycles">; plan: Doc<"contentPlans"> };

/** The plan the cycle was approved with: still `approved`, or `cancelled` with its cycle (its decisions stay the Project's). */
const approvedPlanOf = (ctx: QueryCtx, cycle: Doc<"strategicCycles">) => executedPlanOf(ctx, cycle._id);

/** The reference plan of the preparation of `cycle`, and the latest cancelled plan after it, if any. */
export async function earlierPlansOf(ctx: QueryCtx, cycle: Doc<"strategicCycles">): Promise<{ reference: PlanOfCycle | null; cancelled: PlanOfCycle | null }> {
  const earlier = await ctx.db
    .query("strategicCycles")
    .withIndex("by_instance_number", (q) => q.eq("instanceId", cycle.instanceId).lt("number", cycle.number))
    .order("desc")
    .take(LOOKBACK_CYCLES);
  let cancelled: PlanOfCycle | null = null;
  for (const candidate of earlier) {
    const plan = await approvedPlanOf(ctx, candidate);
    if (!plan) continue;
    if (candidate.status !== "cancelled") return { reference: { cycle: candidate, plan }, cancelled };
    cancelled ??= { cycle: candidate, plan };
  }
  return { reference: null, cancelled };
}

/** The references among `refs` that name a decision of an approved plan of the Project. */
export async function existingDecisionRefs(ctx: QueryCtx, instanceId: string, refs: readonly string[]): Promise<Set<string>> {
  const found = new Set<string>();
  const byCycle = new Map<number, Promise<Set<string>>>();
  for (const ref of new Set(refs)) {
    const parsed = parseDecisionRef(ref);
    if (!parsed) continue;
    let ids = byCycle.get(parsed.cycleNumber);
    if (!ids) {
      ids = (async () => {
        const cycle = await ctx.db.query("strategicCycles").withIndex("by_instance_number", (q) => q.eq("instanceId", instanceId).eq("number", parsed.cycleNumber)).first();
        const plan = cycle ? await approvedPlanOf(ctx, cycle) : null;
        return new Set((plan?.decisions ?? []).map((d) => d.id));
      })();
      byCycle.set(parsed.cycleNumber, ids);
    }
    if ((await ids).has(parsed.id)) found.add(decisionRef(parsed.cycleNumber, parsed.id));
  }
  return found;
}

/** Whether a Mission published to at least one of its destinations. */
async function isPublished(ctx: QueryCtx, missionId: Id<"missions">): Promise<boolean> {
  const publications = await ctx.db.query("publications").withIndex("by_mission_target", (q) => q.eq("missionId", missionId)).take(20);
  return publications.some((publication) => publication.status === "published");
}

/** An earlier plan as the planning context gives it: each decision with its contents and execution so far (Planned, Created, Published). */
export async function earlierPlanInfo(ctx: QueryCtx, { cycle, plan }: PlanOfCycle): Promise<EarlierPlanInfo> {
  const rows = (await ctx.db.query("plannedContents").withIndex("by_plan", (q) => q.eq("planId", plan._id)).take(MAX_PLAN_CONTENTS))
    .filter((row) => row.status === "approved" || row.status === "cancelled")
    .sort((a, b) => a.cycleDay - b.cycleDay || a.plannedTime.localeCompare(b.plannedTime));
  const states = await Promise.all(rows.map(async (row): Promise<EarlierContentState> => {
    if (row.production) return (await isPublished(ctx, row.production.missionId)) ? "published" : "created";
    return row.status === "cancelled" ? "cancelled" : "not_created";
  }));
  return {
    cycleNumber: cycle.number,
    cycleStatus: cycle.status,
    ...(cycle.cancelNote ? { cancelNote: cycle.cancelNote } : {}),
    decisions: plan.decisions.map((d) => {
      const own = rows.map((row, index) => ({ row, state: states[index]! })).filter(({ row }) => row.decisionId === d.id);
      return {
        ref: decisionRef(cycle.number, d.id), kind: d.kind, statement: d.statement, rationale: d.rationale, follows: d.follows,
        funnel: {
          planned: own.length,
          created: own.filter(({ state }) => state === "published" || state === "created").length,
          published: own.filter(({ state }) => state === "published").length,
        },
        contents: own.slice(0, CONTENTS_PER_DECISION).map(({ row, state }) => ({ title: row.title, contentType: row.contentType, cycleDay: row.cycleDay, state })),
        moreContents: Math.max(0, own.length - CONTENTS_PER_DECISION),
      };
    }),
  };
}
