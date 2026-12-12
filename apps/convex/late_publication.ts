import type { Doc } from "./_generated/dataModel.js";
import type { QueryCtx } from "./_generated/server.js";
import { CONTENT_PLAN_LIMITS } from "./content_plan_rules.js";
import { executedPlanOf, publicationsOfMission } from "./cycle_cancellation.js";
import { cycleHasEnded, unmetTargetOf, type UnmetTarget } from "./unmet_targets.js";

// Normal closure and Late publication (ADR-108, issue #423, PRD §5): closure stops nothing, a Mission of an ended
// cycle may still be produced and approved, but nothing of it is published automatically any more. Publishing it
// then takes an explicit human action and makes a Late publication, still attributed to its cycle. No Convex
// function here.

export { cycleHasEnded };

/** When a Publication that is `published` now went out: a scheduled post at its date, otherwise now. */
export function publishedAtOf(publication: Pick<Doc<"publications">, "scheduledAt">, now: number): number {
  return Math.min(now, publication.scheduledAt ?? now);
}

/** How a published Publication of a cycle Mission stands against its cycle: late once out after the cycle's end. */
export function publicationTiming(
  publication: Pick<Doc<"publications">, "publishedAt">,
  cycle: Pick<Doc<"strategicCycles">, "expectedEndAt">,
): { late: boolean } {
  return { late: publication.publishedAt !== undefined && cycleHasEnded(cycle, publication.publishedAt) };
}

/** Where a Planned Content of an approved plan stands: published within its cycle or late, still to come, or Unmet. */
export type ContentExecution = "published" | "late" | "pending" | "unmet";

/**
 * A content published at least once counts as published, late when its first publication went out after its cycle's
 * end. Otherwise it is an Unmet target (with its reason, from `unmetTargetOf`, the one rule) as soon as it cannot be
 * published any more (cancelled content or cycle, stopped Mission) or once the cycle has ended, and pending before.
 */
export function contentOutcome(
  content: Pick<Doc<"plannedContents">, "status">,
  publications: readonly Pick<Doc<"publications">, "status" | "publishedAt">[],
  cycle: Pick<Doc<"strategicCycles">, "expectedEndAt" | "status">,
  mission: Pick<Doc<"missions">, "status"> | null,
  now: number,
): { state: ContentExecution; unmet?: UnmetTarget } {
  const published = publications.filter((publication) => publication.status === "published");
  if (published.length > 0) {
    const first = published.reduce((a, b) => ((b.publishedAt ?? Infinity) < (a.publishedAt ?? Infinity) ? b : a));
    return { state: publicationTiming(first, cycle).late ? "late" : "published" };
  }
  const unmet = unmetTargetOf(content, cycle, mission, now);
  if (unmet) return { state: "unmet", unmet };
  // Ended or cancelled without a publication, yet not explained by the Mission (a done Mission that published nothing).
  if (cycle.status === "cancelled" || cycleHasEnded(cycle, now)) {
    return { state: "unmet", unmet: { reason: "not_published", message: "It was approved but not published within its cycle." } };
  }
  return { state: "pending" };
}

export type CycleExecution = { planned: number; published: number; late: number; pending: number; unmet: number };

/** The execution of a cycle's approved plan at `now`: `published` includes the Late publications, also counted in `late`. */
export async function cycleExecutionOf(ctx: QueryCtx, cycle: Doc<"strategicCycles">, now: number): Promise<CycleExecution> {
  const execution: CycleExecution = { planned: 0, published: 0, late: 0, pending: 0, unmet: 0 };
  const plan = await executedPlanOf(ctx, cycle._id);
  if (!plan) return execution;
  const contents = (await ctx.db.query("plannedContents").withIndex("by_plan", (q) => q.eq("planId", plan._id)).take(CONTENT_PLAN_LIMITS.items))
    .filter((content) => content.status === "approved" || content.status === "cancelled");
  for (const content of contents) {
    const mission = content.production ? await ctx.db.get(content.production.missionId) : null;
    const { state } = contentOutcome(content, mission ? await publicationsOfMission(ctx, mission._id) : [], cycle, mission, now);
    execution.planned += 1;
    execution[state === "late" ? "published" : state] += 1;
    if (state === "late") execution.late += 1;
  }
  return execution;
}
