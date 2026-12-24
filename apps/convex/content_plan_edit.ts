import { isPublicationTime } from "@opengroow/protocol/marketing-loop";
import { ConvexError, v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { mutation, query, type MutationCtx } from "./_generated/server.js";
import { isCycleDay } from "@opengroow/protocol/strategic-cycle";
import { CONTENT_PLAN_LIMITS } from "./content_plan_rules";
import { NO_PINS_MESSAGE, itemResolver, pinsOf } from "./content_plans";
import { advanceChecks } from "./feasibility_checks";
import { readOwnerId, requireOwnedRow } from "./instance_ownership";
import { projectProducibilityProblem } from "./producible_content";
import { channelOf, projectPublishers } from "./project_publishers";
import { getTemplateRegistry } from "./template_registry";

// Editing a draft Content Plan (ADR-086, issue #180). The user may change a title, a brief, a cycle day, the Recipe (another
// one of the same Mission type, so Content Type and quota never change) and the Publish targets (only by removing), or remove
// a proposal (it becomes `rejected`, kept for history). Each edit is revalidated by the same rules as persistence
// (limits and dates from content_plan_rules, Recipe and Agent checks as in content_plans) and refused outside `draft`;
// an approved plan says it is immutable (ADR-108).

export const APPROVED_PLAN_IMMUTABLE =
  "An approved Content Plan cannot be changed: no content is added, removed or edited, and its times and Publish targets are fixed.";

/** The proposal to edit, once ownership, the draft status of its plan and its own status are checked. */
async function editableContent(ctx: MutationCtx, contentId: Doc<"plannedContents">["_id"]) {
  const content = await ctx.db.get(contentId);
  if (!content) throw new Error("Planned Content not found.");
  await requireOwnedRow(ctx, content);
  const plan = await ctx.db.get(content.planId);
  // Immutable once approved (ADR-108, issue #421): the plan engaged a Strategic Cycle and its production.
  if (plan?.status === "approved" || plan?.status === "cancelled") throw new ConvexError(APPROVED_PLAN_IMMUTABLE);
  if (!plan || plan.status !== "draft") throw new Error("Only the contents of a draft Content Plan can be edited.");
  if (content.status !== "proposed") throw new Error("This content was removed from the plan.");
  return { content, plan };
}

/** A new title or Brief is checked again (ADR-111) when the Mission type declares a Feasibility Check. */
async function recheckOf(ctx: MutationCtx, content: Doc<"plannedContents">, recipeId: Doc<"plannedContents">["recipeId"]): Promise<Partial<Doc<"plannedContents">>> {
  const recipe = await ctx.db.get(recipeId);
  const manifest = recipe ? (await getTemplateRegistry(ctx).resolve(content.instanceId, recipe.templateId))?.manifest : undefined;
  const checked = manifest?.missionTypes?.find((entry) => entry.type === content.missionType)?.feasibility !== undefined;
  const { title, brief, feasibility } = content;
  return {
    editRefusal: undefined,
    feasibility: checked ? { status: "pending" } : undefined,
    // Edited again while under check, the version to go back to stays the last accepted one.
    previous: checked ? (content.previous ?? { title, brief, feasibility }) : undefined,
  };
}

export const update = mutation({
  args: {
    contentId: v.id("plannedContents"),
    title: v.optional(v.string()),
    brief: v.optional(v.string()),
    cycleDay: v.optional(v.number()),
    plannedTime: v.optional(v.string()),
    recipeId: v.optional(v.id("productionRecipes")),
    publishTargets: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args) => {
    const { content, plan } = await editableContent(ctx, args.contentId);
    const L = CONTENT_PLAN_LIMITS;
    const patch: Partial<Doc<"plannedContents">> = {};

    // A content that cannot be produced is only removed (issue #356). A new Recipe is checked by `itemResolver` below.
    const current = args.recipeId === undefined ? await ctx.db.get(content.recipeId) : null;
    if (current) {
      const problem = await projectProducibilityProblem(ctx, content.instanceId, current.templateId, content.missionType);
      if (problem) throw new Error(problem.message);
    }

    if (args.title !== undefined) {
      if (args.title.trim() === "" || args.title.length > L.titleChars) throw new Error(`The title must be 1 to ${L.titleChars} characters.`);
      patch.title = args.title;
    }
    if (args.brief !== undefined) {
      if (args.brief.trim() === "" || args.brief.length > L.briefChars) throw new Error(`The brief must be 1 to ${L.briefChars} characters.`);
      patch.brief = args.brief;
    }
    if (args.cycleDay !== undefined) {
      const durationDays = (await ctx.db.get(plan.strategicCycleId))?.configuration.cycleDurationDays ?? 0;
      if (!isCycleDay(args.cycleDay, durationDays)) throw new Error(`The day must be a day of the cycle, from 1 to ${durationDays}.`);
      patch.cycleDay = args.cycleDay;
    }
    if (args.plannedTime !== undefined) {
      if (!isPublicationTime(args.plannedTime)) throw new Error("The time must be written HH:MM.");
      patch.plannedTime = args.plannedTime;
    }
    if (args.recipeId !== undefined) {
      // The very rules of persistence and approval: Recipe, Agent, Source requirement, pinned Content Type, Publisher compatibility.
      const carried = await pinsOf(ctx, plan);
      if (!carried) throw new Error(NO_PINS_MESSAGE);
      const resolve = itemResolver(ctx, carried.run, carried.pins, await projectPublishers(ctx, content.instanceId));
      const outcome = await resolve(
        { missionType: content.missionType, recipeId: args.recipeId, ...(content.sourceId ? { sourceId: content.sourceId } : {}) },
        "The Recipe",
      );
      if (!outcome.ok) throw new Error(outcome.errors.join(" "));
      if (outcome.value.contentType !== content.contentType) throw new Error(`The Recipe produces Content Type "${outcome.value.contentType}", not "${content.contentType}".`);
      patch.recipeId = args.recipeId;
    }
    if (args.publishTargets !== undefined) {
      if (args.publishTargets.length === 0) throw new Error("Keep at least one Publish target, or remove the content.");
      if (!args.publishTargets.every((target) => content.publishTargets.includes(target))) throw new Error("Publish targets can only be removed, never added.");
      patch.publishTargets = content.publishTargets.filter((target) => args.publishTargets!.includes(target));
      const publishers = await projectPublishers(ctx, content.instanceId);
      if (!patch.publishTargets.some((target) => channelOf(publishers, target))) {
        throw new Error("Keep at least one Publish target that is still available, or remove the content.");
      }
    }
    const rewritten = (patch.title !== undefined && patch.title !== content.title) || (patch.brief !== undefined && patch.brief !== content.brief);
    const check = rewritten ? await recheckOf(ctx, content, patch.recipeId ?? content.recipeId) : {};
    if (Object.keys(patch).length > 0) await ctx.db.patch(content._id, { ...patch, ...check });
    if (rewritten) await advanceChecks(ctx, plan._id);
  },
});

/** Removing a proposal keeps it as `rejected`: it stays in the history and no longer counts toward the targets. */
export const remove = mutation({
  args: { contentId: v.id("plannedContents") },
  handler: async (ctx, args) => {
    const { content } = await editableContent(ctx, args.contentId);
    await ctx.db.patch(content._id, { status: "rejected" });
  },
});

/** The Recipes a proposal can switch to: the Project's, written for its Mission type. */
export const recipeOptions = query({
  args: { contentId: v.id("plannedContents") },
  handler: async (ctx, args) => {
    const content = await ctx.db.get(args.contentId);
    if (!content || (await readOwnerId(ctx, content.instanceId)) === null) return [];
    const recipes = await ctx.db.query("productionRecipes").withIndex("by_instance_target", (q) => q.eq("instanceId", content.instanceId)).collect();
    return recipes.filter((recipe) => recipe.missionType === content.missionType).map((recipe) => ({ id: recipe._id, name: recipe.name }));
  },
});
