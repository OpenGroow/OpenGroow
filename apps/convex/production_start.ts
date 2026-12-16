import { START_FIXES } from "@opengroow/protocol/marketing-loop";
import { markCycleChanged } from "./strategic_cycle_evaluation";
import { ConvexError, v, type Infer } from "convex/values";
import { internal } from "./_generated/api.js";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, type MutationCtx } from "./_generated/server.js";
import { requireOwnedRow } from "./instance_ownership";
import { activeProjectAgent, assertMissionCreatable } from "./mission_validation";
import { insertMissionAndDispatch } from "./missions";
import { startErrorV } from "./planned_content_schema";
import { contentTypeOf } from "./planning_reads";
import { producibilityProblem } from "./producible_content";
import { assertCycleNotCancelled } from "./cycle_cancellation";
import { buildProductionPayload } from "./production_payload";
import { ownedRecipe } from "./production_recipe_reads";
import { projectPublishers } from "./project_publishers";
import { projectTimezoneOf } from "./project_timezone";
import { unschedulablePublisher } from "./publication_targets";
import { getTemplateRegistry } from "./template_registry";

// Production Start (ADR-100, PRD marketing-loop-v1 §5): the Mission of an approved Planned Content. The check of the
// production record and the insert are one transaction, whoever starts it. The creation runs as a nested mutation so
// that a refusal writes no Mission, while its reason is still recorded on the content.

type StartError = Infer<typeof startErrorV>;
type Trigger = NonNullable<Doc<"plannedContents">["production"]>["trigger"];
export type StartOutcome = { ok: true; missionId: Id<"missions"> } | ({ ok: false } & StartError);

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A refusal and where it is fixed, carried out of the nested mutation. */
const refusal = (message: string, fix?: StartError["fix"]) => new ConvexError({ message, ...(fix ? { fix } : {}) });

/** What to keep of a failed start, whatever was thrown: only a refusal of this file says where it is fixed. */
export function startErrorOf(error: unknown): StartError {
  const data: unknown = error instanceof ConvexError ? error.data : undefined;
  if (typeof data === "string") return { message: data };
  const { message, fix } = (data ?? {}) as Record<string, unknown>;
  if (typeof message !== "string") return { message: messageOf(error) };
  return { message, ...(typeof fix === "string" && fix in START_FIXES ? { fix: fix as StartError["fix"] } : {}) };
}

/** Runs a check of the ordinary Mission creation and says where its refusal is fixed. */
async function fixedOn<T>(fix: NonNullable<StartError["fix"]>, check: () => Promise<T>): Promise<T> {
  try {
    return await check();
  } catch (error) {
    throw refusal(messageOf(error), fix);
  }
}

/** The publication date, unless it has passed or a destination cannot schedule: publishing is then manual. */
async function publishAtOf(ctx: MutationCtx, content: Doc<"plannedContents">): Promise<number | undefined> {
  const publishAt = content.publishAt;
  if (publishAt === undefined || publishAt <= Date.now()) return undefined;
  const publishers = await projectPublishers(ctx, content.instanceId);
  return (await unschedulablePublisher(ctx, publishers, content.publishTargets)) ? undefined : publishAt;
}

/** The Source the Mission receives: only a type declaring the Source context takes one, and it then requires it. */
async function sourceFor(ctx: MutationCtx, content: Doc<"plannedContents">, required: boolean): Promise<Id<"sources"> | undefined> {
  if (!required) return undefined;
  const source = content.sourceId ? await ctx.db.get(content.sourceId) : null;
  if (source?.instanceId === content.instanceId) return source._id;
  throw refusal(`Mission type "${content.missionType}" needs a Source, and this content's Source ${content.sourceId ? "was deleted" : "is missing"}.`);
}

/** The Mission and its link on the content, or a thrown refusal that writes nothing. Called by `startProduction` only. */
export const createMission = internalMutation({
  args: { contentId: v.id("plannedContents"), trigger: v.union(v.literal("automatic"), v.literal("manual")) },
  handler: async (ctx, { contentId, trigger }): Promise<Id<"missions">> => {
    const content = (await ctx.db.get(contentId))!;
    const { instanceId, missionType, publishTargets } = content;
    const recipe = await ownedRecipe(ctx, instanceId, content.recipeId);
    if (!recipe) throw refusal("The Production Recipe of this content was deleted.", "recipe");
    const { templateId } = recipe;

    const publishAt = await publishAtOf(ctx, content);
    const checked = content.feasibility?.status === "feasible" ? content.feasibility.payload : undefined;
    const production = { publishTargets, ...(publishAt !== undefined ? { publishAt } : {}), ...(checked ? { checked } : {}) };
    const agent = await ctx.db.query("projectAgents").withIndex("by_instance_template", (q) => q.eq("instanceId", instanceId).eq("templateId", templateId)).unique();
    const manifest = (await getTemplateRegistry(ctx).resolve(instanceId, templateId))?.manifest;
    // Validates the final payload; manual creation does not check that the type is producible (hidden, publishing).
    const problem = producibilityProblem(agent, manifest, missionType, production);
    if (problem) throw refusal(problem.message, problem.fix);
    const declared = manifest!.missionTypes!.find((entry) => entry.type === missionType)!;
    const payload = buildProductionPayload(declared, production);

    await fixedOn("agent", () => activeProjectAgent(ctx, instanceId, templateId));
    await fixedOn("publisher", () => assertMissionCreatable(ctx, { instanceId, templateId, type: missionType, payload }));
    const plan = await ctx.db.get(content.planId);
    const sourceId = await sourceFor(ctx, content, contentTypeOf(declared, manifest!.contextProviders).sourceRequired);
    // What is left for the creation itself to refuse is the Recipe (a recipe written for another target, for instance).
    const { missionId } = await fixedOn("recipe", () =>
      insertMissionAndDispatch(ctx, {
        ownerId: content.ownerId, instanceId, templateId, type: missionType, payload, name: content.title, brief: content.brief,
        recipe: { recipeId: recipe._id }, plannedContentId: content._id,
        ...(plan ? { strategicCycleId: plan.strategicCycleId } : {}), ...(sourceId ? { sourceObservationId: sourceId } : {}),
      }),
    );

    // A production started after the cycle was evaluated changes its execution counts (ADR-109).
    if (plan) await markCycleChanged(ctx, plan.strategicCycleId, Date.now());

    const { previous = [], ...former } = content.production ?? {};
    await ctx.db.patch(content._id, {
      production: {
        startedAt: Date.now(), missionId, trigger,
        ...(content.production ? { previous: [...previous, former as Omit<NonNullable<Doc<"plannedContents">["production"]>, "previous">] } : {}),
      },
      startError: undefined,
    });
    return missionId;
  },
});

/**
 * Starts the production of a Planned Content, with or without a user session. Throws when the content is not one to
 * start; a refused creation is recorded on it as `startError` and returned. A content is started again only by hand,
 * once its Mission is deleted.
 */
export async function startProduction(ctx: MutationCtx, contentId: Id<"plannedContents">, trigger: Trigger): Promise<StartOutcome> {
  const content = await ctx.db.get(contentId);
  if (!content) throw new ConvexError("Planned Content not found.");
  if (content.status !== "approved") throw new ConvexError("Only an approved Planned Content can be started.");
  // A started content whose Mission was deleted stays `approved` in a cancelled cycle: it is not restarted (issue #422).
  await assertCycleNotCancelled(ctx, (await ctx.db.get(content.planId))?.strategicCycleId);
  if (content.production) {
    if (await ctx.db.get(content.production.missionId)) throw new ConvexError("Production has already started: its Mission still exists.");
    if (trigger === "automatic") throw new ConvexError("Production has already started: only you can start this content again.");
  }
  try {
    const missionId: Id<"missions"> = await ctx.runMutation(internal.production_start.createMission, { contentId, trigger });
    return { ok: true, missionId };
  } catch (error) {
    const startError = startErrorOf(error);
    // A refused start is retried every pass: the same reason is not written again.
    if (content.startError?.message !== startError.message || content.startError.fix !== startError.fix) {
      await ctx.db.patch(contentId, { startError });
    }
    return { ok: false, ...startError };
  }
}

export const start = mutation({
  args: { contentId: v.id("plannedContents") },
  handler: async (ctx, { contentId }): Promise<StartOutcome> => {
    const content = await ctx.db.get(contentId);
    if (!content) throw new ConvexError("Planned Content not found.");
    await requireOwnedRow(ctx, content);
    return await startProduction(ctx, contentId, "manual");
  },
});
