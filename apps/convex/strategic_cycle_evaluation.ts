import { observationSettlesAt } from "@opengroow/protocol/observation";
import type { Doc, Id } from "./_generated/dataModel.js";
import type { MutationCtx, QueryCtx } from "./_generated/server.js";
import { installedAnalyticsAdapters } from "./analytics_adapters.js";
import { rowSupportsAge } from "./strategic_cycle_observations.js";
import type { CycleFinding } from "./strategic_cycle_report_schema.js";

// The technical evaluation metadata of a Strategic Cycle (ADR-109): a marker "this cycle changed and may deserve an
// evaluation from this instant" that only goes up, and the append-only list of the evaluations it received. Findings
// are never duplicated here: they stay in the immutable Strategic Reviews.

/** The most cycles a Review evaluates per Run. */
export const MAX_EVALUATED_CYCLES = 5;
/** The most marked cycles a Review examines per Run, so that one Run stays bounded whatever was marked. */
export const MAX_EXAMINED_CYCLES = 50;

/** 0: never evaluated, 1: evaluated at least once: first evaluations are read strictly before re-evaluations. */
const roundOf = (cycle: Pick<Doc<"strategicCycles">, "evaluations">): number => ((cycle.evaluations?.length ?? 0) > 0 ? 1 : 0);

/**
 * Tells a cycle that something its evaluation rests on changed, due from `at`. The later instant wins, so an
 * intermediate event never deletes a due a still-immature cycle needs. Only a cycle that ran (`active` or `closed`)
 * is marked: a cancelled one is never evaluated.
 */
export async function markCycleChanged(ctx: Pick<MutationCtx, "db">, cycleId: Id<"strategicCycles">, at: number): Promise<void> {
  const cycle = await ctx.db.get(cycleId);
  if (!cycle || (cycle.status !== "active" && cycle.status !== "closed")) return;
  const due = Math.max(cycle.evaluationDueAt ?? at, at);
  if (due === cycle.evaluationDueAt && cycle.evaluationRound === roundOf(cycle)) return;
  await ctx.db.patch(cycleId, { evaluationDueAt: due, evaluationRound: roundOf(cycle) });
}

/** `markCycleChanged` for the cycle a Mission belongs to; nothing for a Mission outside any cycle. */
export async function markCycleOfMission(ctx: Pick<MutationCtx, "db">, missionId: Id<"missions">, at: number): Promise<void> {
  const mission = await ctx.db.get(missionId);
  if (mission?.strategicCycleId) await markCycleChanged(ctx, mission.strategicCycleId, at);
}

/**
 * A Publication of a cycle just published: its evaluation is due once its mature observation is settled, as the
 * adapters of its current post can read at that age (none: at once). Read after its readings were scheduled.
 */
export async function markCycleOfPublication(ctx: Pick<MutationCtx, "db">, publication: Doc<"publications">): Promise<void> {
  const mission = await ctx.db.get(publication.missionId);
  const cycle = mission?.strategicCycleId ? await ctx.db.get(mission.strategicCycleId) : null;
  if (!cycle) return;
  const rows = await ctx.db
    .query("publicationAnalytics")
    .withIndex("by_publication_and_series", (q) => q.eq("publicationId", publication._id).eq("postSeries", publication.postSeries ?? 0))
    .take(50);
  const installed = await installedAnalyticsAdapters(ctx);
  const ageDays = cycle.configuration.observationDays;
  const publishedAt = rows[0]?.publishedAt ?? publication.publishedAt ?? publication.updatedAt;
  const supported = rows.some((row) => rowSupportsAge(ageDays, row, installed));
  await markCycleChanged(ctx, cycle._id, observationSettlesAt({ publishedAt, ageDays, supported }));
}

/** `markCycleChanged` for the cycle of the Publication a reading belongs to. */
export async function markCycleOfReading(ctx: Pick<MutationCtx, "db">, publicationId: Id<"publications">, at: number): Promise<void> {
  const publication = await ctx.db.get(publicationId);
  if (publication) await markCycleOfMission(ctx, publication.missionId, at);
}

/** The cycle's marker, removed (nothing to evaluate, or evaluated). */
export async function clearMarker(ctx: Pick<MutationCtx, "db">, cycleId: Id<"strategicCycles">): Promise<void> {
  await ctx.db.patch(cycleId, { evaluationDueAt: undefined, evaluationRound: undefined });
}

/** A cycle still immature is due again later: its marker moves up to `due`, out of the range of the Run. */
export async function postponeMarker(ctx: Pick<MutationCtx, "db">, cycleId: Id<"strategicCycles">, due: number): Promise<void> {
  await ctx.db.patch(cycleId, { evaluationDueAt: due });
}

/** The marked cycles of one round whose due has come as of `asOf`, oldest first. */
export async function dueCycles(ctx: Pick<QueryCtx, "db">, instanceId: string, round: 0 | 1, asOf: number, limit: number): Promise<Doc<"strategicCycles">[]> {
  return await ctx.db
    .query("strategicCycles")
    .withIndex("by_instance_round_due", (q) => q.eq("instanceId", instanceId).eq("evaluationRound", round).gte("evaluationDueAt", 0).lte("evaluationDueAt", asOf))
    .take(limit);
}

/**
 * A Review that started at `asOf` evaluated these cycles: each gets the evaluation appended, and its marker is cleared
 * only if it is not later than `asOf` (an event after the Run's start survives and the cycle is evaluated again).
 */
export async function recordEvaluations(ctx: Pick<MutationCtx, "db">, input: { reviewId: Id<"strategicReviews">; asOf: number; findings: readonly Pick<CycleFinding, "cycleId" | "digest">[] }): Promise<void> {
  for (const { cycleId, digest } of input.findings) {
    const cycle = await ctx.db.get(cycleId);
    if (!cycle) continue;
    const evaluations = [...(cycle.evaluations ?? []), { reviewId: input.reviewId, digest, asOf: input.asOf }];
    const settled = cycle.evaluationDueAt === undefined || cycle.evaluationDueAt <= input.asOf;
    await ctx.db.patch(cycleId, { evaluations, ...(settled ? { evaluationDueAt: undefined, evaluationRound: undefined } : { evaluationRound: 1 }) });
  }
}
