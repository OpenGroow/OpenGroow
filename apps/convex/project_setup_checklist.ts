import { ConvexError, v } from "convex/values";
import { mutation, query, type QueryCtx } from "./_generated/server.js";
import type { Doc } from "./_generated/dataModel.js";
import { ownerIdFor, ownerIdsFor } from "./instance_ownership.js";
import { projectOfInstance } from "./projects.js";

// The Project setup checklist of the Overview (PRD onboarding-and-marketing-loop §6). Completion is read from the
// Brand Core and the Project's Agents every time, never stored; only the dismissal is, in `projects.settings`.

const DISMISSED = "setupChecklistDismissed";

const BRAND_CORE_FIELDS = [
  "audience",
  "tone",
  "offer",
  "positioning",
  "editorialRules",
  "constraints",
  "avoid",
  "notes",
] as const satisfies ReadonlyArray<keyof Doc<"brandCores">>;

async function projectOf(ctx: QueryCtx, instanceId: string) {
  const instance = await ctx.db
    .query("instances")
    .withIndex("by_openclaw_id", (q) => q.eq("openclawId", instanceId))
    .first();
  return instance ? await projectOfInstance(ctx, instance) : null;
}

export const get = query({
  args: { instanceId: v.string() },
  handler: async (
    ctx,
    { instanceId },
  ): Promise<{ brandCoreDefined: boolean; agentActive: boolean; dismissed: boolean } | null> => {
    if ((await ownerIdsFor(ctx, instanceId)) === null) return null;
    const brandCore = await ctx.db
      .query("brandCores")
      .withIndex("by_instance", (q) => q.eq("instanceId", instanceId))
      .unique();
    const activeAgent = await ctx.db
      .query("projectAgents")
      .withIndex("by_instance_status", (q) => q.eq("instanceId", instanceId).eq("status", "active"))
      .first();
    const project = await projectOf(ctx, instanceId);
    return {
      brandCoreDefined: BRAND_CORE_FIELDS.some((field) => (brandCore?.[field] ?? "").trim() !== ""),
      agentActive: activeAgent !== null,
      dismissed: project?.settings?.[DISMISSED] === true,
    };
  },
});

export const dismiss = mutation({
  args: { instanceId: v.string() },
  handler: async (ctx, { instanceId }): Promise<null> => {
    await ownerIdFor(ctx, instanceId);
    const project = await projectOf(ctx, instanceId);
    if (!project) throw new ConvexError("Project not found.");
    await ctx.db.patch(project._id, { settings: { ...project.settings, [DISMISSED]: true }, updatedAt: Date.now() });
    return null;
  },
});
