import type { LoopSchedule } from "@opengroow/protocol/marketing-loop";
import { utcDateOf } from "@opengroow/protocol/content-planning-pins";
import { v } from "convex/values";
import { internal } from "./_generated/api.js";
import type { Doc, Id } from "./_generated/dataModel.js";
import { internalAction, internalMutation, internalQuery, type ActionCtx, type QueryCtx } from "./_generated/server.js";
import { loopRecordOf, loopSettingsOf, publicationAtOf } from "./marketing_loop_jobs.js";
import { startProduction } from "./production_start.js";

// Automatic Production Start (ADR-100, PRD marketing-loop-v1 §5 and §6): while a Project's automation is on, each
// approved content starts a lead time before its publication date. It is a pass over the contents, not a Job or a
// Schedule; a refused start is retried by the next passes until that date, and nothing starts after it ("Missed").

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** Eligibility apart from automation itself: `publishAt - lead <= now < publishAt`, from the settings given. */
function isDue(content: Doc<"plannedContents">, settings: LoopSchedule, now: number): boolean {
  if (content.status !== "approved" || content.production || content.autoStartExcluded) return false;
  const publishAt = publicationAtOf(content, settings);
  return publishAt - settings.leadTimeHours * HOUR_MS <= now && now < publishAt;
}

/** The contents of a Project that automation would start now under these settings, by date. */
export async function dueContents(ctx: QueryCtx, instanceId: string, settings: LoopSchedule, now: number): Promise<Doc<"plannedContents">[]> {
  // A publication instant is within a day of its planned day in UTC, whatever the timezone.
  const from = utcDateOf(now - DAY_MS);
  const to = utcDateOf(now + settings.leadTimeHours * HOUR_MS + DAY_MS);
  const rows = await ctx.db
    .query("plannedContents")
    .withIndex("by_instance_status_plannedAt", (q) => q.eq("instanceId", instanceId).eq("status", "approved").gte("plannedAt", from).lte("plannedAt", to))
    .take(1000);
  return rows.filter((content) => isDue(content, settings, now));
}

export const automatedProjects = internalQuery({
  args: {},
  handler: async (ctx): Promise<string[]> => {
    const records = await ctx.db.query("marketingLoops").withIndex("by_automation", (q) => q.eq("automation", true)).take(1000);
    return records.map((record) => record.instanceId);
  },
});

export const dueContentIds = internalQuery({
  args: { instanceId: v.string() },
  handler: async (ctx, { instanceId }): Promise<Id<"plannedContents">[]> => {
    const settings = loopSettingsOf(await loopRecordOf(ctx, instanceId));
    if (!settings.automation) return [];
    return (await dueContents(ctx, instanceId, settings, Date.now())).map((content) => content._id);
  },
});

/** Starts one content, if it is still eligible in this transaction. */
export const startContent = internalMutation({
  args: { contentId: v.id("plannedContents") },
  handler: async (ctx, { contentId }): Promise<null> => {
    const content = await ctx.db.get(contentId);
    if (!content) return null;
    const settings = loopSettingsOf(await loopRecordOf(ctx, content.instanceId));
    if (settings.automation && isDue(content, settings, Date.now())) await startProduction(ctx, contentId, "automatic");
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
    for (const instanceId of await ctx.runQuery(internal.automatic_start.automatedProjects, {})) {
      await startDue(ctx, instanceId);
    }
    return null;
  },
});
