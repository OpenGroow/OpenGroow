import { v } from "convex/values";
import { internal } from "./_generated/api.js";
import type { Doc, Id } from "./_generated/dataModel.js";
import { internalAction, internalMutation, type MutationCtx } from "./_generated/server.js";
import { syncJobsWithAgentStatus } from "./jobs.js";
import { pendingPlannedContents } from "./production_recipes.js";
import { MIGRATED_TO_GENERIC_VIDEO } from "./schedule_reasons.js";

// Migration to the Generic Video Agent (ADR-093, issue #257), run once per deployment:
//   npx convex run video_migration:run '{"formerTemplateIds":["<id>", ...], "dryRun":true}'
// then again with "dryRun":false. The former video Template ids are an argument, never a guess: the hub Templates are
// external. Selection is by origin (a Bundled Recipe of id `freeform`) and Template, never by name; a Custom Recipe,
// a Provided Recipe and any other Bundled Recipe are never touched. Every page is idempotent and the driver keeps
// no state, so an interrupted run is simply started again. History (Missions, Runs, Publications, Recipe
// Snapshots) is never read or written. No environment variable is read or set.
// A deleted recipe takes its Versions and validation records with it (ADR-090: deleting a recipe deletes its versions);
// the Recipe Snapshot of each Mission is a full copy, so the Missions, Runs and Publications that used it stay readable.
// A recipe with more rows than one transaction handles is finished by running its page again (see BATCH).

export const FREEFORM_BUNDLED_ID = "freeform";
const PAGE = 50;

const argsV = { formerTemplateIds: v.array(v.string()), dryRun: v.boolean() };

export type MigrationReport = {
  dryRun: boolean;
  recipesDeleted: { recipeId: Id<"productionRecipes">; instanceId: string; templateId: string; missionType: string }[];
  agentsDeactivated: { agentId: Id<"projectAgents">; instanceId: string; templateId: string }[];
  schedulesPaused: { scheduleId: Id<"schedules">; instanceId: string; templateId: string }[];
};
type Page<K extends keyof MigrationReport> = { items: MigrationReport[K]; isDone: boolean; continueCursor: string };

const needsPause = (schedule: Doc<"schedules">) => schedule.pausedReason !== MIGRATED_TO_GENERIC_VIDEO || schedule.status !== "paused";

/** Pauses with the migration reason; `dropRecipe` clears a reference to a recipe that is being deleted. */
async function pause(ctx: MutationCtx, schedule: Doc<"schedules">, dropRecipe: boolean) {
  await ctx.db.patch(schedule._id, {
    status: "paused",
    pausedReason: MIGRATED_TO_GENERIC_VIDEO,
    ...(dropRecipe ? { recipeId: undefined } : {}),
    updatedAt: Date.now(),
  });
}

/** Rows deleted or paused per recipe and per transaction: a recipe with more is finished by running the page again. */
const BATCH = 100;

export const recipesPage = internalMutation({
  args: { ...argsV, cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, args): Promise<Page<"recipesDeleted"> & { schedules: MigrationReport["schedulesPaused"]; more: boolean }> => {
    const former = new Set(args.formerTemplateIds);
    const page = await ctx.db.query("productionRecipes").paginate({ numItems: PAGE, cursor: args.cursor });
    const items: MigrationReport["recipesDeleted"] = [];
    const schedules: MigrationReport["schedulesPaused"] = [];
    let more = false;
    for (const recipe of page.page) {
      if (recipe.bundledId !== FREEFORM_BUNDLED_ID || recipe.provided !== undefined || !former.has(recipe.templateId)) continue;
      items.push({ recipeId: recipe._id, instanceId: recipe.instanceId, templateId: recipe.templateId, missionType: recipe.missionType });
      if (args.dryRun) {
        // Read-only, so nothing shrinks between pages: stream the Schedules instead of batching them.
        for await (const schedule of ctx.db.query("schedules").withIndex("by_recipe", (q) => q.eq("recipeId", recipe._id))) {
          schedules.push({ scheduleId: schedule._id, instanceId: schedule.instanceId, templateId: schedule.templateId });
        }
        continue;
      }
      const using = await ctx.db.query("schedules").withIndex("by_recipe", (q) => q.eq("recipeId", recipe._id)).take(BATCH + 1);
      for (const schedule of using.slice(0, BATCH)) {
        schedules.push({ scheduleId: schedule._id, instanceId: schedule.instanceId, templateId: schedule.templateId });
        await pause(ctx, schedule, true);
      }
      // The recipe goes with its Versions and validation records (ADR-090); Recipe Snapshots on Missions keep their own
      // copy, so history stays readable. It is deleted only once everything else is gone, so a partial page is resumed.
      const pending = await pendingPlannedContents(ctx, recipe._id);
      const versions = await ctx.db.query("productionRecipeVersions").withIndex("by_recipe_version", (q) => q.eq("recipeId", recipe._id)).take(BATCH + 1);
      const validations = await ctx.db.query("recipeVersionValidations").withIndex("by_recipe_version", (q) => q.eq("recipeId", recipe._id)).take(BATCH + 1);
      for (const row of [...pending.slice(0, BATCH), ...versions.slice(0, BATCH), ...validations.slice(0, BATCH)]) await ctx.db.delete(row._id);
      if (using.length > BATCH || pending.length > BATCH || versions.length > BATCH || validations.length > BATCH) {
        more = true;
        continue;
      }
      await ctx.db.delete(recipe._id);
    }
    return { items, schedules, more, isDone: page.isDone, continueCursor: page.continueCursor };
  },
});

export const agentsPage = internalMutation({
  args: { ...argsV, cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, args): Promise<Page<"agentsDeactivated">> => {
    const former = new Set(args.formerTemplateIds);
    const page = await ctx.db.query("projectAgents").paginate({ numItems: PAGE, cursor: args.cursor });
    const items: MigrationReport["agentsDeactivated"] = [];
    for (const agent of page.page) {
      if (!former.has(agent.templateId) || agent.status === "inactive") continue;
      items.push({ agentId: agent._id, instanceId: agent.instanceId, templateId: agent.templateId });
      if (args.dryRun) continue;
      await ctx.db.patch(agent._id, { status: "inactive", updatedAt: Date.now() });
      await syncJobsWithAgentStatus(ctx, { instanceId: agent.instanceId, templateId: agent.templateId, status: "inactive" });
    }
    return { items, isDone: page.isDone, continueCursor: page.continueCursor };
  },
});

export const schedulesPage = internalMutation({
  args: { ...argsV, cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, args): Promise<Page<"schedulesPaused">> => {
    const former = new Set(args.formerTemplateIds);
    const page = await ctx.db.query("schedules").paginate({ numItems: PAGE, cursor: args.cursor });
    const items: MigrationReport["schedulesPaused"] = [];
    for (const schedule of page.page) {
      if (!former.has(schedule.templateId) || !needsPause(schedule)) continue;
      items.push({ scheduleId: schedule._id, instanceId: schedule.instanceId, templateId: schedule.templateId });
      if (!args.dryRun) await pause(ctx, schedule, false);
    }
    return { items, isDone: page.isDone, continueCursor: page.continueCursor };
  },
});

/** Runs the whole migration (or, with `dryRun`, lists what it would do) and returns the report. */
export const run = internalAction({
  args: argsV,
  handler: async (ctx, args): Promise<MigrationReport> => {
    const report: MigrationReport = { dryRun: args.dryRun, recipesDeleted: [], agentsDeactivated: [], schedulesPaused: [] };
    if (args.formerTemplateIds.length === 0) return report;
    const paused = new Map<string, MigrationReport["schedulesPaused"][number]>();
    const deleted = new Map<string, MigrationReport["recipesDeleted"][number]>();
    let cursor: string | null = null;
    let again = false;
    do {
      const page: Page<"recipesDeleted"> & { schedules: MigrationReport["schedulesPaused"]; more: boolean } = await ctx.runMutation(
        internal.video_migration.recipesPage,
        { ...args, cursor },
      );
      for (const item of page.items) deleted.set(item.recipeId, item);
      for (const s of page.schedules) paused.set(s.scheduleId, s);
      // A recipe too large for one transaction is not deleted yet: the same page runs again, from the same cursor.
      again = page.more;
      if (again) continue;
      cursor = page.isDone ? null : page.continueCursor;
    } while (cursor !== null || again);
    report.recipesDeleted = [...deleted.values()];
    // Schedules pass: after the recipes, so a Schedule already paused above is not counted twice. In a dry run the
    // recipes are still there, so the same Schedule is found by both passes and the map de-duplicates it.
    for (cursor = null; ; ) {
      const page: Page<"schedulesPaused"> = await ctx.runMutation(internal.video_migration.schedulesPage, { ...args, cursor });
      for (const s of page.items) paused.set(s.scheduleId, s);
      if (page.isDone) break;
      cursor = page.continueCursor;
    }
    report.schedulesPaused = [...paused.values()];
    for (cursor = null; ; ) {
      const page: Page<"agentsDeactivated"> = await ctx.runMutation(internal.video_migration.agentsPage, { ...args, cursor });
      report.agentsDeactivated.push(...page.items);
      if (page.isDone) break;
      cursor = page.continueCursor;
    }
    return report;
  },
});
