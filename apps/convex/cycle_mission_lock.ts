import { ConvexError } from "convex/values";
import type { Doc } from "./_generated/dataModel.js";

// An approved Content Plan is immutable (ADR-108, PRD strategic-cycles §3, issue #421): the Missions that carry it out
// keep their planned publication time and their Publish targets. Review, Run retry and Stop stay. Standalone Missions
// (manual or from a Schedule) belong to no cycle and keep their freedom.

export const CYCLE_MISSION_LOCKED =
  "This Mission carries out an approved Content Plan: you cannot change its publication time or its Publish targets.";

/** Why the publication time and Publish targets of a Mission cannot change, or undefined when they can. */
export function cycleMissionLock(mission: Pick<Doc<"missions">, "strategicCycleId">): string | undefined {
  return mission.strategicCycleId !== undefined ? CYCLE_MISSION_LOCKED : undefined;
}

/** Refuses, with the reason, a change of the publication time or Publish targets of a cycle Mission. */
export function assertNotCycleMission(mission: Pick<Doc<"missions">, "strategicCycleId">): void {
  const lock = cycleMissionLock(mission);
  if (lock) throw new ConvexError(lock);
}
