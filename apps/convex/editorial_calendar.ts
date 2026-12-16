import { v } from "convex/values";
import { query } from "./_generated/server.js";
import { channelLabel, planView } from "./content_plan_review.js";
import { readOwnerId } from "./instance_ownership.js";
import { plannedClockOf } from "./marketing_loop_jobs.js";
import { channelOf, projectPublishers } from "./project_publishers.js";
import { projectTimezoneOf } from "./project_timezone.js";

// The Editorial Calendar read (ADR-086, issue #182): the approved Planned Contents of every Content Plan of a Project
// within a date range. Owner-scoped. Nothing is stored for the calendar: it is the contents by date.

const MAX_CONTENTS = 500;
const DAY_MS = 86_400_000;

export const range = query({
  args: { instanceId: v.string(), from: v.string(), to: v.string() },
  handler: async (ctx, args) => {
    if ((await readOwnerId(ctx, args.instanceId)) === null) return { items: [], truncated: false };
    const found = await ctx.db
      .query("plannedContents")
      // A local day is within a day of the same UTC day, whatever the timezone.
      .withIndex("by_instance_status_publishAt", (q) =>
        q.eq("instanceId", args.instanceId).eq("status", "approved").gte("publishAt", Date.parse(`${args.from}T00:00:00Z`) - DAY_MS).lt("publishAt", Date.parse(`${args.to}T00:00:00Z`) + 2 * DAY_MS))
      .take(MAX_CONTENTS + 1);
    const timezone = await projectTimezoneOf(ctx, args.instanceId);
    const shown = found
      .map((row) => ({ ...row, plannedAt: plannedClockOf(row, timezone).plannedAt ?? "" }))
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
    const plans = new Map(await Promise.all(planIds.map(async (id, i) => {
      const plan = planDocs[i];
      if (!plan || plan.instanceId !== args.instanceId) return [id, null] as const;
      const { cycle, periodStart, periodEnd, decisions } = await planView(ctx, plan);
      return [id, { cycleNumber: cycle?.number ?? null, periodStart: periodStart ?? null, periodEnd: periodEnd ?? null, decisions }] as const;
    })));
    // The Agent producing a content is its Recipe's Template.
    const templates = new Map(recipeIds.map((id, i) => {
      const recipe = recipeDocs[i];
      return [id, recipe && recipe.instanceId === args.instanceId ? recipe.templateId : undefined] as const;
    }));
    const missions = new Map(await Promise.all(rows.flatMap((row) => (row.production ? [row.production.missionId] : [])).map(async (id) => [id, await ctx.db.get(id)] as const)));
    const items = rows.map((row) => {
      const { _id, planId, title, brief, plannedAt, rationale, publishTargets } = row;
      const plan = plans.get(planId) ?? null;
      // The decision the content carries out (issue #419).
      const found = plan?.decisions.find((d) => d.id === row.decisionId);
      const decision = found ? { ref: found.ref, kind: found.kind, statement: found.statement } : null;
      // `targets`: each publish target resolved for display (same label rule as the Content Plans page).
      const targets = publishTargets.map((target) => {
        const found = channelOf(publishers, target);
        return found ? { target, label: channelLabel(found.channel), service: found.channel.channelService, adapter: found.publisher.adapter } : { target, label: target };
      });
      const planInfo = plan && { cycleNumber: plan.cycleNumber, periodStart: plan.periodStart, periodEnd: plan.periodEnd };
      const mission = row.production ? missions.get(row.production.missionId) : null;
      // What the content's production needs (ADR-100), and where its Mission stands.
      const production = {
        instanceId: row.instanceId, status: row.status, production: row.production, startError: row.startError, publicationAt: row.publishAt,
        missionDeleted: row.production !== undefined && !mission, missionStatus: mission?.status ?? null,
      };
      return { ...production, _id, planId, contentType: row.contentType, title, brief, plannedAt, decision, rationale, publishTargets, targets, plan: planInfo, templateId: templates.get(row.recipeId) };
    });
    // `truncated`: the range holds more contents than are returned, so the calendar must say it shows only part of it.
    return { items, truncated };
  },
});
