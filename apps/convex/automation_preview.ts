import type { LoopSchedule } from "@opengroow/protocol/marketing-loop";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel.js";
import type { MutationCtx } from "./_generated/server.js";
import { publicationAtOf } from "./marketing_loop_jobs.js";

// The preview of what a change of automation or of its settings would start at once (ADR-100, PRD marketing-loop-v1
// §6). The mutation that applies the change is also what returns the preview, so it is evaluated again on confirmation.

export const confirmationArgs = {
  // The contents the preview showed, and those among them the user keeps out of automatic starts.
  seen: v.optional(v.array(v.id("plannedContents"))),
  exclude: v.optional(v.array(v.id("plannedContents"))),
};

export type WouldStart = { _id: Id<"plannedContents">; title: string; plannedAt: string; publicationAt: number };
export type AutomationChange = { ok: true } | { ok: false; wouldStart: WouldStart[] };

/**
 * Applies the user's exclusions and lets the change through, or returns the preview and writes nothing when it would
 * start a content the user was not shown.
 */
export async function confirmStarts(
  ctx: MutationCtx,
  instanceId: string,
  settings: LoopSchedule,
  starting: Doc<"plannedContents">[],
  { seen = [], exclude = [] }: { seen?: Id<"plannedContents">[]; exclude?: Id<"plannedContents">[] },
): Promise<AutomationChange> {
  const shown = new Set([...seen, ...exclude]);
  if (starting.some((content) => !shown.has(content._id))) {
    return {
      ok: false,
      wouldStart: starting.map((content) => ({
        _id: content._id, title: content.title, plannedAt: content.plannedAt, publicationAt: publicationAtOf(content, settings),
      })),
    };
  }
  for (const contentId of exclude) {
    // Even one that left its window meanwhile: the user's choice is about the content.
    if ((await ctx.db.get(contentId))?.instanceId === instanceId) await ctx.db.patch(contentId, { autoStartExcluded: true });
  }
  return { ok: true };
}
