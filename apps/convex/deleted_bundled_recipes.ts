import type { MutationCtx, QueryCtx } from "./_generated/server.js";
import type { Doc } from "./_generated/dataModel.js";

// The marks of the Bundled Recipes a user deleted (ADR-105). A mark is the identity of the recipe (Project, Template,
// Mission type, bundled id): provisioning skips a declared recipe that has one, whatever the Agent or the Template
// version. No Convex function: the recipe deletion, provisioning and the Default Schedules use it.

/** The identity of a Bundled Recipe in a Project (ADR-091). */
export type BundledRecipeIdentity = { instanceId: string; templateId: string; missionType: string; bundledId: string };

const markOf = (ctx: Pick<QueryCtx, "db">, recipe: BundledRecipeIdentity) =>
  ctx.db
    .query("deletedBundledRecipes")
    .withIndex("by_instance_template_type_bundled", (q) =>
      q.eq("instanceId", recipe.instanceId).eq("templateId", recipe.templateId).eq("missionType", recipe.missionType).eq("bundledId", recipe.bundledId),
    )
    .unique();

/** Records that the user deleted this Bundled Recipe; nothing for a Custom Recipe. Idempotent. */
export async function markBundledRecipeDeleted(ctx: MutationCtx, recipe: Doc<"productionRecipes">): Promise<void> {
  if (recipe.bundledId === undefined) return;
  const identity: BundledRecipeIdentity = { instanceId: recipe.instanceId, templateId: recipe.templateId, missionType: recipe.missionType, bundledId: recipe.bundledId };
  if (await markOf(ctx, identity)) return;
  await ctx.db.insert("deletedBundledRecipes", identity);
}

/** Whether the user deleted the Bundled Recipe of this identity. */
export async function isBundledRecipeDeleted(
  ctx: Pick<QueryCtx, "db">,
  identity: BundledRecipeIdentity,
): Promise<boolean> {
  return (await markOf(ctx, identity)) !== null;
}

/** Deletes every mark of a Project, with the Project. */
export async function deleteProjectMarks(ctx: MutationCtx, instanceId: string): Promise<void> {
  const marks = await ctx.db
    .query("deletedBundledRecipes")
    .withIndex("by_instance_template_type_bundled", (q) => q.eq("instanceId", instanceId))
    .collect();
  for (const mark of marks) await ctx.db.delete(mark._id);
}
