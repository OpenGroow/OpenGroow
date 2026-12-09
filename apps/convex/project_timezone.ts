import { DEFAULT_PROJECT_TIMEZONE, isIanaTimezone } from "@opengroow/protocol/marketing-loop";
import { ConvexError, v } from "convex/values";
import { internalMutation, mutation, query, type QueryCtx } from "./_generated/server.js";
import { ownerIdFor, ownerIdsFor } from "./instance_ownership.js";

// The timezone of a Project: the days and times of its Content Plans are read in it (ADR-100). A Job or a Schedule
// keeps its own.

async function projectOf(ctx: QueryCtx, instanceId: string) {
  const instance = await ctx.db.query("instances").withIndex("by_openclaw_id", (q) => q.eq("openclawId", instanceId)).first();
  return instance ? await ctx.db.get(instance.projectId) : null;
}

export async function projectTimezoneOf(ctx: QueryCtx, instanceId: string): Promise<string> {
  return (await projectOf(ctx, instanceId))?.timezone ?? DEFAULT_PROJECT_TIMEZONE;
}

/** The saved timezone, null while there is none; null too for a Project the caller does not own. */
export const get = query({
  args: { instanceId: v.string() },
  handler: async (ctx, { instanceId }): Promise<{ timezone: string | null } | null> => {
    if ((await ownerIdsFor(ctx, instanceId)) === null) return null;
    return { timezone: (await projectOf(ctx, instanceId))?.timezone ?? null };
  },
});

/** Changes what is planned from now on: an approved content and a scheduled publication keep their instant. */
export const set = mutation({
  args: { instanceId: v.string(), timezone: v.string() },
  handler: async (ctx, { instanceId, timezone }): Promise<null> => {
    await ownerIdFor(ctx, instanceId);
    if (!isIanaTimezone(timezone)) throw new ConvexError("Enter an IANA timezone, such as Europe/Paris.");
    const project = await projectOf(ctx, instanceId);
    if (!project) throw new ConvexError("Project not found.");
    await ctx.db.patch(project._id, { timezone, updatedAt: Date.now() });
    return null;
  },
});

/** The browser's timezone, given when the Project is created. An unknown one is ignored. */
export const setForJob = internalMutation({
  args: { jobId: v.string(), timezone: v.string() },
  handler: async (ctx, { jobId, timezone }): Promise<null> => {
    const instance = await ctx.db.query("instances").withIndex("by_job_id", (q) => q.eq("jobId", jobId)).first();
    if (instance && isIanaTimezone(timezone)) await ctx.db.patch(instance.projectId, { timezone, updatedAt: Date.now() });
    return null;
  },
});
