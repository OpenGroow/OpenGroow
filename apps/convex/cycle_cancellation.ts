import { ConvexError } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel.js";
import type { MutationCtx, QueryCtx } from "./_generated/server.js";
import { CONTENT_PLAN_LIMITS } from "./content_plan_rules.js";
import { cancelRunDoc } from "./runs.js";
import { activateScheduledIfDue, type StrategicCycle } from "./strategic_cycle_records.js";

// Strategic Cycle cancellation (ADR-108, PRD strategic-cycles §4, issue #422): the only business interruption of a
// cycle. One transaction takes the cycle, its plan, the contents not started, its Missions and their pending
// Publications to `cancelled`, so a completion or a publication racing it sees either all of it or none. Everything
// produced, published and measured is kept. A post already scheduled at a Publisher is not revoked: the user deletes it.
// Every downstream entry point calls `assertCycleNotCancelled`.

/** The refusal of every downstream entry point once a cycle is cancelled. */
export const cycleCancelledMessage = (number: number) => `Cycle #${number} was cancelled: nothing of it starts or continues.`;

/** The cycle when it is cancelled, otherwise null; a Mission or content outside any cycle never is. */
export async function cancelledCycleOf(ctx: QueryCtx, strategicCycleId: Id<"strategicCycles"> | undefined): Promise<StrategicCycle | null> {
  const cycle = strategicCycleId ? await ctx.db.get(strategicCycleId) : null;
  return cycle?.status === "cancelled" ? cycle : null;
}

/** Refuses, naming the cycle, what belongs to a cancelled Strategic Cycle: production start, Run, approval, publication. */
export async function assertCycleNotCancelled(ctx: QueryCtx, strategicCycleId: Id<"strategicCycles"> | undefined): Promise<void> {
  const cycle = await cancelledCycleOf(ctx, strategicCycleId);
  if (cycle) throw new ConvexError(cycleCancelledMessage(cycle.number));
}

/** The Mission statuses a cancellation stops: every one but the terminal `done` and `cancelled`. */
export const STOPPABLE_MISSION_STATUSES = ["todo", "doing", "blocked", "to_validate", "approved", "failed"] as const;

/** A Mission has one Publication per Publish target. */
const PUBLICATIONS_PER_MISSION = 100;
/** Runs of one status of one Mission: a Mission has at most a few live ones. */
const RUNS_PER_STATUS = 50;
const LIVE_RUN_STATUSES = ["dispatching", "running", "awaiting_job"] as const;
const OPEN_RUN_STATUSES = ["pending", ...LIVE_RUN_STATUSES] as const;

/** The Missions of a cycle in the given statuses, bounded by what a plan can hold. */
export async function cycleMissions(ctx: QueryCtx, cycleId: Id<"strategicCycles">, statuses: readonly Doc<"missions">["status"][]): Promise<Doc<"missions">[]> {
  const found: Doc<"missions">[] = [];
  for (const status of statuses) {
    found.push(...(await ctx.db.query("missions").withIndex("by_cycle_status", (q) => q.eq("strategicCycleId", cycleId).eq("status", status)).take(CONTENT_PLAN_LIMITS.items)));
  }
  return found;
}

export const publicationsOfMission = (ctx: QueryCtx, missionId: Id<"missions">) =>
  ctx.db.query("publications").withIndex("by_mission", (q) => q.eq("missionId", missionId)).take(PUBLICATIONS_PER_MISSION);

/** The plan an approved cycle carries out, cancelled or not. */
export async function executedPlanOf(ctx: QueryCtx, cycleId: Id<"strategicCycles">): Promise<Doc<"contentPlans"> | null> {
  const approved = await ctx.db.query("contentPlans").withIndex("by_cycle_status", (q) => q.eq("strategicCycleId", cycleId).eq("status", "approved")).first();
  return approved ?? (await ctx.db.query("contentPlans").withIndex("by_cycle_status", (q) => q.eq("strategicCycleId", cycleId).eq("status", "cancelled")).first());
}

/** A Run that was live on the runtime when its Mission was stopped: its session must be killed there. */
export type StoppedSession = { instanceId: string; sessionKey: string };

/**
 * Cancels an `active` or `scheduled` cycle at `now` and everything it started. Idempotent: a cancelled cycle is left
 * as it is. Returns the sessions of the Runs that were live, for the caller to kill on the runtime, best effort.
 */
export async function cancelCycle(
  ctx: MutationCtx,
  cycle: StrategicCycle,
  note: string | undefined,
  now: number,
): Promise<{ alreadyCancelled: boolean; sessions: StoppedSession[] }> {
  if (cycle.status === "cancelled") return { alreadyCancelled: true, sessions: [] };
  if (cycle.status !== "active" && cycle.status !== "scheduled") {
    throw new ConvexError(`Cycle #${cycle.number} is ${cycle.status === "preparing" ? "still being prepared" : cycle.status}: only an active or scheduled cycle can be cancelled.`);
  }
  const wasActive = cycle.status === "active";
  await ctx.db.patch(cycle._id, { status: "cancelled", cancelledAt: now, renewalAt: undefined, ...(note ? { cancelNote: note } : {}) });

  const plan = await ctx.db.query("contentPlans").withIndex("by_cycle_status", (q) => q.eq("strategicCycleId", cycle._id).eq("status", "approved")).first();
  if (plan) {
    await ctx.db.patch(plan._id, { status: "cancelled", cancelledAt: now });
    const contents = await ctx.db.query("plannedContents").withIndex("by_plan", (q) => q.eq("planId", plan._id)).take(CONTENT_PLAN_LIMITS.items);
    // A content with a record has started: its Mission is what stops.
    for (const content of contents) {
      if (content.status === "approved" && !content.production) await ctx.db.patch(content._id, { status: "cancelled", cancelledAt: now });
    }
  }

  const sessions: StoppedSession[] = [];
  for (const mission of await cycleMissions(ctx, cycle._id, STOPPABLE_MISSION_STATUSES)) {
    for (const status of OPEN_RUN_STATUSES) {
      const runs = await ctx.db.query("runs").withIndex("by_mission_status_created", (q) => q.eq("missionId", mission._id).eq("status", status)).take(RUNS_PER_STATUS);
      for (const run of runs) {
        await cancelRunDoc(ctx, run);
        if ((LIVE_RUN_STATUSES as readonly string[]).includes(run.status)) sessions.push({ instanceId: run.instanceId, sessionKey: run.sessionKey });
      }
    }
    await ctx.db.patch(mission._id, { status: "cancelled", cancelling: false, updatedAt: now });
    for (const publication of await publicationsOfMission(ctx, mission._id)) {
      if (publication.status === "pending") await ctx.db.patch(publication._id, { status: "cancelled", updatedAt: now });
    }
  }
  // The scheduled cycle that follows an active one is left as it is, and starts by itself when its day comes.
  if (wasActive) await activateScheduledIfDue(ctx, cycle.instanceId, now);
  return { alreadyCancelled: false, sessions };
}

/** What a cancellation of the cycle would stop, for the confirmation dialog. */
export type CancellationPreview = {
  number: number;
  status: "active" | "scheduled";
  /** The Missions that stop: not `done` and not already stopped. */
  missions: { missionId: Id<"missions">; name: string; status: Doc<"missions">["status"] }[];
  /** Planned Contents with no Mission yet: they will never be produced. */
  contentsNotStarted: number;
  /** Publications that were about to be sent. */
  pendingPublications: number;
  /** Posts already scheduled at a Publisher: not revoked, the user deletes them there. */
  scheduledPosts: { missionName: string; target: string; scheduledAt?: number; externalUrl?: string }[];
};

const nameOf = (mission: Doc<"missions">) => mission.name ?? mission.summary ?? mission.type;

export async function cancellationPreviewOf(ctx: QueryCtx, cycle: StrategicCycle): Promise<CancellationPreview | null> {
  if (cycle.status !== "active" && cycle.status !== "scheduled") return null;
  const plan = await ctx.db.query("contentPlans").withIndex("by_cycle_status", (q) => q.eq("strategicCycleId", cycle._id).eq("status", "approved")).first();
  const contents = plan ? await ctx.db.query("plannedContents").withIndex("by_plan", (q) => q.eq("planId", plan._id)).take(CONTENT_PLAN_LIMITS.items) : [];
  const stopped = await cycleMissions(ctx, cycle._id, STOPPABLE_MISSION_STATUSES);
  const everyMission = [...stopped, ...(await cycleMissions(ctx, cycle._id, ["done"]))];
  let pendingPublications = 0;
  const scheduledPosts: CancellationPreview["scheduledPosts"] = [];
  for (const mission of everyMission) {
    for (const publication of await publicationsOfMission(ctx, mission._id)) {
      if (publication.status === "pending") pendingPublications += 1;
      if (publication.status === "scheduled") {
        scheduledPosts.push({
          missionName: nameOf(mission), target: publication.target,
          ...(publication.scheduledAt !== undefined ? { scheduledAt: publication.scheduledAt } : {}),
          ...(publication.externalUrl !== undefined ? { externalUrl: publication.externalUrl } : {}),
        });
      }
    }
  }
  return {
    number: cycle.number,
    status: cycle.status,
    missions: stopped.map((mission) => ({ missionId: mission._id, name: nameOf(mission), status: mission.status })),
    contentsNotStarted: contents.filter((content) => content.status === "approved" && !content.production).length,
    pendingPublications,
    scheduledPosts,
  };
}
