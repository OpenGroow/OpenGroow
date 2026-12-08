import { START_FIXES, type StartFix } from "@opengroow/protocol/marketing-loop";
import { v } from "convex/values";

// The Production Start fields of a Planned Content (ADR-100, PRD marketing-loop-v1 section 5).

const startFields = {
  startedAt: v.number(),
  // May point to a deleted Mission: the record outlives it, so the content is never started automatically again.
  missionId: v.id("missions"),
  trigger: v.union(v.literal("automatic"), v.literal("manual")),
};

/** The production record: the latest start, and the former ones (each replaced after its Mission was deleted), oldest first. */
export const productionRecordV = v.object({ ...startFields, previous: v.optional(v.array(v.object(startFields))) });

/** Why the last start was refused, and where the user fixes it. */
export const startErrorV = v.object({
  message: v.string(),
  fix: v.optional(v.union(...(Object.keys(START_FIXES) as StartFix[]).map((fix) => v.literal(fix)))),
});
