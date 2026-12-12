import type { Doc, Id } from "./_generated/dataModel.js";
import type { QueryCtx } from "./_generated/server.js";
import { CONTENT_PLAN_LIMITS } from "./content_plan_rules.js";
import { executedPlanOf } from "./cycle_cancellation.js";

// Normal closure and Late publication (ADR-108, issue #423, PRD §5): closure stops nothing, a Mission of an ended
// cycle may still be produced and approved, but nothing of it is published automatically any more. Publishing it
// then takes an explicit human action and makes a Late publication, still attributed to its cycle. No Convex
// function here.

/** Whether the execution period of a cycle is over at `now`, closed by the scheduler yet or not. */
export function cycleHasEnded(cycle: Pick<Doc<"strategicCycles">, "expectedEndAt">, now: number): boolean {
  return cycle.expectedEndAt !== undefined && now >= cycle.expectedEndAt;
}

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
 * end. Otherwise it is an Unmet target once the cycle has ended or the content was cancelled, and pending before.
 */
export function contentExecution(
  content: Pick<Doc<"plannedContents">, "status">,
  publications: readonly Pick<Doc<"publications">, "status" | "publishedAt">[],
  cycle: Pick<Doc<"strategicCycles">, "expectedEndAt"> & { status?: Doc<"strategicCycles">["status"] },
  now: number,
): ContentExecution {
  const published = publications.filter((publication) => publication.status === "published");
  if (published.length > 0) {
    const first = published.reduce((a, b) => ((b.publishedAt ?? Infinity) < (a.publishedAt ?? Infinity) ? b : a));
    return publicationTiming(first, cycle).late ? "late" : "published";
  }
  return content.status === "cancelled" || cycle.status === "cancelled" || cycleHasEnded(cycle, now) ? "unmet" : "pending";
}

export type CycleExecution = { planned: number; published: number; late: number; pending: number; unmet: number };

/** Publications read per Mission: a Mission has one per Publish target. */
const PUBLICATIONS_PER_MISSION = 20;

async function publicationsOf(ctx: QueryCtx, missionId: Id<"missions">) {
  return await ctx.db.query("publications").withIndex("by_mission", (q) => q.eq("missionId", missionId)).take(PUBLICATIONS_PER_MISSION);
}

/** The execution of a cycle's approved plan at `now`: `published` includes the Late publications, also counted in `late`. */
export async function cycleExecutionOf(ctx: QueryCtx, cycle: Doc<"strategicCycles">, now: number): Promise<CycleExecution> {
  const execution: CycleExecution = { planned: 0, published: 0, late: 0, pending: 0, unmet: 0 };
  const plan = await executedPlanOf(ctx, cycle._id);
  if (!plan) return execution;
  const contents = (await ctx.db.query("plannedContents").withIndex("by_plan", (q) => q.eq("planId", plan._id)).take(CONTENT_PLAN_LIMITS.items))
    .filter((content) => content.status === "approved" || content.status === "cancelled");
  for (const content of contents) {
    const state = contentExecution(content, content.production ? await publicationsOf(ctx, content.production.missionId) : [], cycle, now);
    execution.planned += 1;
    execution[state === "late" ? "published" : state] += 1;
    if (state === "late") execution.late += 1;
  }
  return execution;
}
