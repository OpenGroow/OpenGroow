import { decisionRef, parseDecisionRef } from "@opengroow/protocol/strategic-cycle";
import type { Doc, Id } from "./_generated/dataModel.js";
import type { QueryCtx } from "./_generated/server.js";
import { executedPlanOf, PUBLICATIONS_PER_MISSION } from "./cycle_plan_reads.js";
import { CONTENT_PLAN_LIMITS } from "./content_plan_rules.js";
import { staleReasonOf } from "./strategic_cycle_records.js";
import { checkContinuity } from "./strategic_decision_rules.js";
import { cycleObservationDetails, type PublicationDetail } from "./strategic_cycle_observations.js";
import { CONTENTS_PER_DECISION, type EarlierContentState, type EarlierObservations, type EarlierPlanInfo, type EvaluatedPlanInfo } from "./mission_dispatcher/strategic_decisions_context.js";

// The earlier Strategic decisions a preparation builds on (issue #419, PRD §11): the reference plan, the latest
// approved plan of a non-cancelled cycle before the one being prepared, and the latest cancelled plan after it,
// which is context only. Bounded reads; no Convex function here.

/** How many earlier cycles are looked through for the reference plan: cancellations are rare. */
const LOOKBACK_CYCLES = 20;
/** How many earlier cycles are read to find the evaluated ones. */
const SCANNED_CYCLES = 36;
/** A plan holds at most this many contents. */
const MAX_PLAN_CONTENTS = CONTENT_PLAN_LIMITS.items;

export type PlanOfCycle = { cycle: Doc<"strategicCycles">; plan: Doc<"contentPlans"> };

/** The plan the cycle was approved with: still `approved`, or `cancelled` with its cycle (its decisions stay the Project's). */
export const approvedPlanOf = (ctx: QueryCtx, cycle: Doc<"strategicCycles">) => executedPlanOf(ctx, cycle._id);

/** How many cycles before the reference plan the planning context gives, for context. */
const RECENT_CYCLES = 2;

/**
 * The reference plan of the preparation of `cycle`, the latest cancelled plan after it, if any, and up to
 * `RECENT_CYCLES` earlier non-cancelled cycles before the reference, newest first.
 */
export async function earlierPlansOf(ctx: QueryCtx, cycle: Doc<"strategicCycles">): Promise<{ reference: PlanOfCycle | null; cancelled: PlanOfCycle | null; recent: PlanOfCycle[] }> {
  const earlier = await ctx.db
    .query("strategicCycles")
    .withIndex("by_instance_number", (q) => q.eq("instanceId", cycle.instanceId).lt("number", cycle.number))
    .order("desc")
    .take(LOOKBACK_CYCLES);
  let cancelled: PlanOfCycle | null = null;
  let reference: PlanOfCycle | null = null;
  const recent: PlanOfCycle[] = [];
  for (const candidate of earlier) {
    const plan = await approvedPlanOf(ctx, candidate);
    if (!plan) continue;
    if (candidate.status === "cancelled") {
      if (!reference) cancelled ??= { cycle: candidate, plan };
      continue;
    }
    if (!reference) reference = { cycle: candidate, plan };
    else recent.push({ cycle: candidate, plan });
    if (recent.length >= RECENT_CYCLES) break;
  }
  return { reference, cancelled, recent };
}

/**
 * Why a draft of `cycle` can no longer be approved: the configuration changed, or the reference plan did (a cycle
 * cancelled since it was planned) and its decisions do not follow the new one (PRD §11). Null when it still can.
 */
export async function draftStaleReasonOf(ctx: QueryCtx, cycle: Doc<"strategicCycles">, plan: Doc<"contentPlans">): Promise<string | null> {
  const configuration = await staleReasonOf(ctx, cycle);
  if (configuration) return configuration;
  const { reference } = await earlierPlansOf(ctx, cycle);
  const known = await existingDecisionRefs(ctx, cycle.instanceId, plan.decisions.flatMap((d) => d.follows));
  const problems = checkContinuity(plan.decisions, reference && { cycleNumber: reference.cycle.number, decisions: reference.plan.decisions }, (ref) => known.has(ref));
  if (problems.length === 0) return null;
  return `The reference plan changed since this draft was planned: ${problems.join(" ")} Regenerate the draft before approving it.`;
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
  const publications = await ctx.db.query("publications").withIndex("by_mission_target", (q) => q.eq("missionId", missionId)).take(PUBLICATIONS_PER_MISSION);
  return publications.some((publication) => publication.status === "published");
}

/** How a cycle was observed as of `asOf`, and per Mission whether a mature, or only a provisional, observation was made. */
async function observationsOf(ctx: QueryCtx, cycle: Doc<"strategicCycles">, asOf: number) {
  const read = await cycleObservationDetails(ctx, cycle, asOf);
  const count = (details: PublicationDetail[], pick: (d: PublicationDetail) => PublicationDetail["mature"] | undefined) => {
    const out = { observed: 0, pending: 0, missed: 0, unavailable: 0, unsupported: 0 };
    for (const d of details) {
      const observation = pick(d);
      if (observation) out[observation.state] += 1;
    }
    return out;
  };
  const observations: EarlierObservations = {
    observationDays: read.observationDays,
    mature: read.mature,
    coverage: read.coverage,
    ages: [
      ...(read.publications.some((d) => d.provisional) ? [{ kind: "provisional" as const, ageDays: 7, ...count(read.publications, (d) => d.provisional) }] : []),
      { kind: "mature" as const, ageDays: read.observationDays, ...count(read.publications, (d) => d.mature) },
    ],
  };
  const matureMissions = new Set(read.publications.filter((d) => d.mature.state === "observed").map((d) => d.missionId));
  const provisionalMissions = new Set(read.publications.filter((d) => d.provisional?.state === "observed").map((d) => d.missionId));
  return { observations, matureMissions, provisionalMissions };
}

/**
 * An earlier plan as the planning context gives it: each decision with its contents and execution so far (Planned,
 * Created, Published and, with `asOf`, Measured), and how its cycle was observed as of `asOf` (the Run's start).
 */
export async function earlierPlanInfo(ctx: QueryCtx, { cycle, plan }: PlanOfCycle, options: { asOf?: number } = {}): Promise<EarlierPlanInfo> {
  const seen = options.asOf === undefined ? undefined : await observationsOf(ctx, cycle, options.asOf);
  const rows = (await ctx.db.query("plannedContents").withIndex("by_plan", (q) => q.eq("planId", plan._id)).take(MAX_PLAN_CONTENTS))
    .filter((row) => row.status === "approved" || row.status === "cancelled")
    .sort((a, b) => a.cycleDay - b.cycleDay || a.plannedTime.localeCompare(b.plannedTime));
  const states = await Promise.all(rows.map(async (row): Promise<EarlierContentState> => {
    if (row.production) return (await isPublished(ctx, row.production.missionId)) ? "published" : "created";
    return row.status === "cancelled" ? "cancelled" : "not_created";
  }));
  return {
    cycleId: cycle._id,
    cycleNumber: cycle.number,
    cycleStatus: cycle.status,
    ...(cycle.cancelNote ? { cancelNote: cycle.cancelNote } : {}),
    ...(seen ? { observations: seen.observations } : {}),
    decisions: plan.decisions.map((d) => {
      const own = rows.map((row, index) => ({ row, state: states[index]! })).filter(({ row }) => row.decisionId === d.id);
      return {
        ref: decisionRef(cycle.number, d.id), kind: d.kind, statement: d.statement, rationale: d.rationale, follows: d.follows,
        funnel: {
          planned: own.length,
          created: own.filter(({ state }) => state === "published" || state === "created").length,
          published: own.filter(({ state }) => state === "published").length,
          ...(seen
            ? {
                measured: own.filter(({ row }) => row.production && seen.matureMissions.has(row.production.missionId)).length,
                provisional: own.filter(({ row }) => row.production && !seen.matureMissions.has(row.production.missionId) && seen.provisionalMissions.has(row.production.missionId)).length,
              }
            : {}),
        },
        contents: own.slice(0, CONTENTS_PER_DECISION).map(({ row, state }) => ({ title: row.title, contentType: row.contentType, cycleDay: row.cycleDay, state })),
        moreContents: Math.max(0, own.length - CONTENTS_PER_DECISION),
      };
    }),
  };
}

/** How many evaluated cycles the planning context gives. */
const EVALUATED_CYCLES = 3;

/**
 * The latest evaluated cycles before `cycle`, newest first, each with the findings and assessments of its latest
 * evaluation (read from the cycle's own list, ADR-109). A cancelled cycle is never one: it was never read by a Review.
 * Looked for among the Project's newest cycles, as the Cycle Report does.
 */
export async function evaluatedPlansOf(ctx: QueryCtx, cycle: Doc<"strategicCycles">, asOf: number): Promise<EvaluatedPlanInfo[]> {
  const earlierCycles = await ctx.db.query("strategicCycles").withIndex("by_instance_number", (q) => q.eq("instanceId", cycle.instanceId).lt("number", cycle.number)).order("desc").take(SCANNED_CYCLES);
  const found: { cycle: Doc<"strategicCycles">; evaluation: EvaluatedPlanInfo["evaluation"] }[] = [];
  for (const earlier of earlierCycles) {
    const latestEvaluation = earlier.evaluations?.at(-1);
    if (!latestEvaluation || (earlier.status as string) === "cancelled") continue;
    const finding = (await ctx.db.get(latestEvaluation.reviewId))?.cycleFindings.find((f) => f.cycleId === earlier._id);
    if (finding) found.push({ cycle: earlier, evaluation: { markdown: finding.markdown, assessments: finding.decisionAssessments } });
    if (found.length >= EVALUATED_CYCLES) break;
  }
  const latest = found.sort((a, b) => b.cycle.number - a.cycle.number).slice(0, EVALUATED_CYCLES);
  const infos: EvaluatedPlanInfo[] = [];
  for (const { cycle: earlier, evaluation } of latest) {
    const plan = await approvedPlanOf(ctx, earlier);
    if (plan) infos.push({ ...(await earlierPlanInfo(ctx, { cycle: earlier, plan }, { asOf })), evaluation });
  }
  return infos;
}
