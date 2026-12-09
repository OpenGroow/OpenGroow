import { utcDateOf } from "@opengroow/protocol/content-planning-pins";
import { v } from "convex/values";
import { internal } from "./_generated/api.js";
import type { Doc, Id } from "./_generated/dataModel.js";
import { internalAction, internalMutation, internalQuery, type ActionCtx, type QueryCtx } from "./_generated/server.js";
import { publicationAtOf } from "./marketing_loop_jobs.js";
import { startProduction } from "./production_start.js";
import { projectTimezoneOf } from "./project_timezone.js";

// Automatic Production Start (ADR-100, PRD marketing-loop-v1 §5): an approved content starts at once; the Runs then
// queue like any other. It is a pass over the contents, not a Job or a Schedule: a refused start is retried by the
// next passes until the publication date, and nothing starts after it ("Missed").

const DAY_MS = 86_400_000;

function isDue(content: Doc<"plannedContents">, timezone: string, now: number): boolean {
  if (content.status !== "approved" || content.production || content.autoStartExcluded) return false;
  return now < publicationAtOf(content, timezone);
}

/** The contents of a Project to start now, by date. */
async function dueContents(ctx: QueryCtx, instanceId: string, now: number): Promise<Doc<"plannedContents">[]> {
  // A publication instant is within a day of its planned day in UTC, whatever the timezone.
  const rows = await ctx.db
    .query("plannedContents")
    .withIndex("by_instance_status_plannedAt", (q) => q.eq("instanceId", instanceId).eq("status", "approved").gte("plannedAt", utcDateOf(now - DAY_MS)))
    .take(1000);
  const timezone = await projectTimezoneOf(ctx, instanceId);
  return rows.filter((content) => isDue(content, timezone, now));
}

/** Every Project with a Marketing Loop record; approving a Content Plan creates it. */
export const loopProjects = internalQuery({
  args: {},
  handler: async (ctx): Promise<string[]> => (await ctx.db.query("marketingLoops").take(1000)).map((record) => record.instanceId),
});

export const dueContentIds = internalQuery({
  args: { instanceId: v.string() },
  handler: async (ctx, { instanceId }): Promise<Id<"plannedContents">[]> =>
    (await dueContents(ctx, instanceId, Date.now())).map((content) => content._id),
});

/** Starts one content, if it is still eligible in this transaction. */
export const startContent = internalMutation({
  args: { contentId: v.id("plannedContents") },
  handler: async (ctx, { contentId }): Promise<null> => {
    const content = await ctx.db.get(contentId);
    if (!content) return null;
    if (isDue(content, await projectTimezoneOf(ctx, content.instanceId), Date.now())) await startProduction(ctx, contentId, "automatic");
    return null;
  },
});

/** One transaction per content, so that one failing never keeps the others from starting. */
async function startDue(ctx: ActionCtx, instanceId: string): Promise<void> {
  for (const contentId of await ctx.runQuery(internal.automatic_start.dueContentIds, { instanceId })) {
    try {
      await ctx.runMutation(internal.automatic_start.startContent, { contentId });
    } catch (error) {
      // A refused creation is already recorded on the content; this is anything else.
      console.error(`Automatic Production Start failed for Planned Content ${contentId}:`, error);
    }
  }
}

/** The pass of one Project, scheduled when something may have just entered its window. */
export const runProject = internalAction({
  args: { instanceId: v.string() },
  handler: async (ctx, { instanceId }): Promise<null> => {
    await startDue(ctx, instanceId);
    return null;
  },
});

export const tick = internalAction({
  args: {},
  handler: async (ctx): Promise<null> => {
    for (const instanceId of await ctx.runQuery(internal.automatic_start.loopProjects, {})) {
      await startDue(ctx, instanceId);
    }
    return null;
  },
});
