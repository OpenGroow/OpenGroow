import { ConvexError } from "convex/values";
import { cycleEndAt, nextLocalMidnight, renewalAt } from "@opengroow/protocol/strategic-cycle";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server.js";
import { strategicConfigurationFor } from "./marketing_loop_jobs";
import { projectTimezoneOf } from "./project_timezone";
import { markCycleChanged } from "./strategic_cycle_evaluation";

// The records of the Strategic Cycles of a Project (ADR-108): reading the active cycle and the next iteration,
// opening a preparation with its Configuration snapshot, and the boundaries fixed at approval. No Convex function
// here: the lifecycle entry points are in strategic_cycles.ts, the approval in content_plan_decision.ts.

export type StrategicCycle = Doc<"strategicCycles">;

async function cycleWithStatus(ctx: QueryCtx, instanceId: string, status: StrategicCycle["status"]): Promise<StrategicCycle | null> {
  return await ctx.db.query("strategicCycles").withIndex("by_instance_status", (q) => q.eq("instanceId", instanceId).eq("status", status)).first();
}

export const activeCycleOf = (ctx: QueryCtx, instanceId: string) => cycleWithStatus(ctx, instanceId, "active");

/** The next iteration of the Project: the cycle being prepared, or the one approved to follow the active cycle. */
export async function nextIterationOf(ctx: QueryCtx, instanceId: string): Promise<StrategicCycle | null> {
  return (await cycleWithStatus(ctx, instanceId, "preparing")) ?? (await cycleWithStatus(ctx, instanceId, "scheduled"));
}

/** Why the preparation cannot plan yet because of its Review; null when it can. */
export function reviewBlock(cycle: StrategicCycle): string | null {
  if (cycle.review?.status === "running") return `The Strategic Review of Cycle #${cycle.number} is running.`;
  if (cycle.review?.status === "failed" && cycle.plannedWithoutReviewAt === undefined) {
    return `The Strategic Review of Cycle #${cycle.number} failed: retry it or plan without it.`;
  }
  return null;
}

/** Every Planned Content of a plan, whatever its status. */
export const contentsOf = (ctx: Pick<QueryCtx, "db">, planId: Id<"contentPlans">) => ctx.db.query("plannedContents").withIndex("by_plan", (q) => q.eq("planId", planId)).collect();

/** The draft Content Plan of a cycle, if any. */
export async function draftOfCycle(ctx: QueryCtx, cycleId: Id<"strategicCycles">): Promise<Doc<"contentPlans"> | null> {
  return await ctx.db.query("contentPlans").withIndex("by_cycle_status", (q) => q.eq("strategicCycleId", cycleId).eq("status", "draft")).first();
}

/** The plan of a preparation whose contents are under Feasibility Check, not shown yet (ADR-111). */
export async function checkingPlanOfCycle(ctx: QueryCtx, cycleId: Id<"strategicCycles">): Promise<Doc<"contentPlans"> | null> {
  return await ctx.db.query("contentPlans").withIndex("by_cycle_status", (q) => q.eq("strategicCycleId", cycleId).eq("status", "checking")).first();
}

/** The same, of whichever preparation the Project has. */
export async function checkingPlanOfInstance(ctx: QueryCtx, instanceId: string): Promise<Doc<"contentPlans"> | null> {
  return await ctx.db.query("contentPlans").withIndex("by_instance_status", (q) => q.eq("instanceId", instanceId).eq("status", "checking")).first();
}

/** The plan a preparation already holds, shown or not: nothing is planned beside it. */
export async function openPlanOfCycle(ctx: QueryCtx, cycleId: Id<"strategicCycles">): Promise<Doc<"contentPlans"> | null> {
  return (await draftOfCycle(ctx, cycleId)) ?? (await checkingPlanOfCycle(ctx, cycleId));
}

/** Opens the preparation of the Project's next cycle, numbered after its latest one, with the Configuration snapshot. */
export async function openPreparation(ctx: MutationCtx, instanceId: string, ownerId: string, now: number): Promise<StrategicCycle> {
  const latest = await ctx.db.query("strategicCycles").withIndex("by_instance_number", (q) => q.eq("instanceId", instanceId)).order("desc").first();
  const id = await ctx.db.insert("strategicCycles", {
    ownerId,
    instanceId,
    number: (latest?.number ?? 0) + 1,
    status: "preparing",
    configuration: await configurationSnapshotOf(ctx, instanceId),
    createdAt: now,
  });
  return (await ctx.db.get(id))!;
}

/** Ends an active cycle whose end has come and starts the cycle scheduled after it, at that very end. Stops nothing else. */
export async function closeCycle(ctx: MutationCtx, cycle: StrategicCycle, now: number): Promise<void> {
  if (cycle.status !== "active" || cycle.expectedEndAt === undefined || now < cycle.expectedEndAt) return;
  await ctx.db.patch(cycle._id, { status: "closed", endedAt: cycle.expectedEndAt, renewalAt: undefined });
  // A closed cycle may be evaluated: one without any Publication, on its execution (ADR-109).
  await markCycleChanged(ctx, cycle._id, now);
  const scheduled = await cycleWithStatus(ctx, cycle.instanceId, "scheduled");
  if (scheduled) await ctx.db.patch(scheduled._id, { status: "active" });
}

/**
 * Starts the cycle scheduled after an active one that is no longer there (cancelled): once its own start has come,
 * and only when no cycle is active. Idempotent.
 */
export async function activateScheduledIfDue(ctx: MutationCtx, instanceId: string, now: number): Promise<void> {
  if (await activeCycleOf(ctx, instanceId)) return;
  const scheduled = await cycleWithStatus(ctx, instanceId, "scheduled");
  if (scheduled?.startedAt !== undefined && now >= scheduled.startedAt) await ctx.db.patch(scheduled._id, { status: "active" });
}

export type ConfigurationSnapshot = StrategicCycle["configuration"];

/** The Project's strategic configuration as it is now, in the shape of a cycle's Configuration snapshot. */
export async function configurationSnapshotOf(ctx: QueryCtx, instanceId: string): Promise<ConfigurationSnapshot> {
  const { cycleDurationDays, observationDays, productionTargets } = await strategicConfigurationFor(ctx, instanceId);
  return { cycleDurationDays, observationDays, productionTargets, timezone: await projectTimezoneOf(ctx, instanceId) };
}

/** Takes the cycle's Configuration snapshot again, before a new planning of its preparation (Regenerate, issue #418). */
export async function refreshSnapshot(ctx: MutationCtx, cycle: StrategicCycle): Promise<void> {
  await ctx.db.patch(cycle._id, { configuration: await configurationSnapshotOf(ctx, cycle.instanceId) });
}

/**
 * The status and boundaries a preparing cycle takes when its plan is approved at `now`: with an active cycle it is
 * `scheduled` from that cycle's end, otherwise `active` from the next local midnight. Either way it gets its whole
 * duration in local days; time spent before approval consumes nothing. An active cycle whose end has passed is closed
 * first, so a late approval never starts in the past. The next cycle is prepared at `renewalAt` (J−2 local).
 */
export async function approvalBoundaries(
  ctx: MutationCtx,
  cycle: StrategicCycle,
  now: number,
): Promise<{ status: "active" | "scheduled"; startedAt: number; expectedEndAt: number; renewalAt: number }> {
  const { cycleDurationDays, timezone } = cycle.configuration;
  const ending = await activeCycleOf(ctx, cycle.instanceId);
  if (ending) await closeCycle(ctx, ending, now);
  const active = await activeCycleOf(ctx, cycle.instanceId);
  // The active cycle ends at a midnight of its own timezone: this one starts at the first midnight of its timezone
  // that is not before that end (the same instant when the timezone did not change).
  const startedAt = nextLocalMidnight(active?.expectedEndAt !== undefined ? active.expectedEndAt - 1 : now, timezone);
  const expectedEndAt = cycleEndAt(startedAt, cycleDurationDays, timezone);
  return { status: active ? "scheduled" : "active", startedAt, expectedEndAt, renewalAt: renewalAt(expectedEndAt, timezone) };
}

/** The longest User note left on Reject or Regenerate (issue #418). */
export const MAX_USER_NOTE_LENGTH = 2000;

/** An optional User note as stored: trimmed, absent when blank, refused when too long. */
export function userNoteOf(note: string | undefined): string | undefined {
  const trimmed = note?.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > MAX_USER_NOTE_LENGTH) throw new ConvexError(`A note is at most ${MAX_USER_NOTE_LENGTH} characters.`);
  return trimmed;
}

/** A canonical form of Production targets: order of entries and of Publish targets does not matter. */
function targetsKey(targets: ConfigurationSnapshot["productionTargets"]): string {
  return JSON.stringify(
    targets.map((t) => [t.contentType, t.quantity, [...t.publishTargets].sort()]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  );
}

/** What differs between a Configuration snapshot and the configuration now, as readable phrases. */
export function configurationChanges(snapshot: ConfigurationSnapshot, now: ConfigurationSnapshot): string[] {
  const changes: string[] = [];
  if (snapshot.cycleDurationDays !== now.cycleDurationDays) changes.push(`cycle duration ${snapshot.cycleDurationDays} → ${now.cycleDurationDays} days`);
  if (snapshot.observationDays !== now.observationDays) changes.push(`observation period ${snapshot.observationDays} → ${now.observationDays} days`);
  if (targetsKey(snapshot.productionTargets) !== targetsKey(now.productionTargets)) changes.push("production targets");
  if (snapshot.timezone !== now.timezone) changes.push(`timezone ${snapshot.timezone} → ${now.timezone}`);
  return changes;
}

/**
 * Why a draft of the cycle is stale, or null: its Run planned with the cycle's Configuration snapshot, and the Project's
 * configuration differs from it now, also when it changed while the Run was in flight (ADR-108, issue #418).
 */
export async function staleReasonOf(ctx: QueryCtx, cycle: StrategicCycle): Promise<string | null> {
  const changes = configurationChanges(cycle.configuration, await configurationSnapshotOf(ctx, cycle.instanceId));
  if (changes.length === 0) return null;
  return `The strategic configuration changed since this draft was planned: ${changes.join("; ")}. Regenerate the draft to plan with the current configuration before approving it.`;
}
