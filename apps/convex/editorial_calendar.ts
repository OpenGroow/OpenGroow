import { utcDateOf } from "@opengroow/protocol/content-planning-pins";
import { v } from "convex/values";
import { query } from "./_generated/server.js";
import { channelLabel } from "./content_plan_review.js";
import { readOwnerId } from "./instance_ownership.js";
import { plannedClockOf } from "./marketing_loop_jobs.js";
import { channelOf, projectPublishers } from "./project_publishers.js";
import { projectTimezoneOf } from "./project_timezone.js";

// The Editorial Calendar read (ADR-086, issue #182): the approved Planned Contents of every Content Plan of a Project
// within a date range. Owner-scoped and read-only. Nothing is stored for the calendar: it is the contents by date.

const MAX_CONTENTS = 500;
const dayFrom = (day: string, days: number) => utcDateOf(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000);

export const range = query({
  args: { instanceId: v.string(), from: v.string(), to: v.string() },
  handler: async (ctx, args) => {
    if ((await readOwnerId(ctx, args.instanceId)) === null) return { items: [], truncated: false };
    const found = await ctx.db
      .query("plannedContents")
      // A change of timezone can show a content a day away from the day it was planned for.
      .withIndex("by_instance_status_plannedAt", (q) => q.eq("instanceId", args.instanceId).eq("status", "approved").gte("plannedAt", dayFrom(args.from, -1)).lte("plannedAt", dayFrom(args.to, 1)))
      .take(MAX_CONTENTS + 1);
    const timezone = await projectTimezoneOf(ctx, args.instanceId);
    const shown = found
      .map((row) => ({ ...row, plannedAt: plannedClockOf(row, timezone).plannedAt }))
      .filter((row) => row.plannedAt >= args.from && row.plannedAt <= args.to);
    const truncated = found.length > MAX_CONTENTS;
    const rows = shown.slice(0, MAX_CONTENTS);
    const planIds = [...new Set(rows.map((row) => row.planId))];
    const recipeIds = [...new Set(rows.map((row) => row.recipeId))];
    const [planDocs, recipeDocs, publishers] = await Promise.all([
      Promise.all(planIds.map((id) => ctx.db.get(id))),
      Promise.all(recipeIds.map((id) => ctx.db.get(id))),
      projectPublishers(ctx, args.instanceId),
    ]);
    const plans = new Map(planIds.map((id, i) => {
      const plan = planDocs[i];
      return [id, plan && plan.instanceId === args.instanceId ? { periodStart: plan.periodStart, periodEnd: plan.periodEnd } : null] as const;
    }));
    // The Agent producing a content is its Recipe's Template.
    const templates = new Map(recipeIds.map((id, i) => {
      const recipe = recipeDocs[i];
      return [id, recipe && recipe.instanceId === args.instanceId ? recipe.templateId : undefined] as const;
    }));
    const items = rows.map((row) => {
      const { _id, planId, title, brief, plannedAt, intent, rationale, publishTargets } = row;
      // `targets`: each publish target resolved for display (same label rule as the Content Plans page).
      const targets = publishTargets.map((target) => {
        const found = channelOf(publishers, target);
        return found ? { target, label: channelLabel(found.channel), service: found.channel.channelService, adapter: found.publisher.adapter } : { target, label: target };
      });
      return { _id, planId, contentType: row.contentType, title, brief, plannedAt, intent, rationale, publishTargets, targets, plan: plans.get(planId) ?? null, templateId: templates.get(row.recipeId) };
    });
    // `truncated`: the range holds more contents than are returned, so the calendar must say it shows only part of it.
    return { items, truncated };
  },
});
