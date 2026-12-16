import { v } from "convex/values";
import { cycleDayInstant } from "@opengroow/protocol/strategic-cycle";
import type { Doc, Id } from "./_generated/dataModel";
import { internal } from "./_generated/api.js";
import { mutation, type MutationCtx } from "./_generated/server.js";
import { countByContentType } from "./content_plan_counts";
import { contentsOf } from "./content_plan_review";
import { NO_PINS_MESSAGE, itemResolver, pinsOf } from "./content_plans";
import { ownerIdFor } from "./instance_ownership";
import { ensureLoopRecord } from "./marketing_loop_jobs";
import { approvalBoundaries, userNoteOf } from "./strategic_cycle_records";
import { draftStaleReasonOf } from "./strategic_decision_history";
import { isUnderCheck } from "./feasibility_rules";
import { channelOf, projectPublishers } from "./project_publishers";

// Decision on a whole Content Plan (ADR-086, issue #181). Each decision is one atomic mutation: the plan is read
// as `draft` and written in the same transaction, so two concurrent decisions cannot both succeed. Approval activates
// the plan's Strategic Cycle (ADR-108): it fixes the cycle's boundaries and resolves each retained content's cycle day
// and time into its planned publication time. It creates no Mission, production or Publication itself; Production
// Start then takes the contents up (ADR-100).

export type DecisionResult =
  | { ok: true }
  | { ok: false; reason: "not_draft" | "not_preparing" | "checking" | "stale" | "no_content" | "invalid" | "over_quota"; message: string };

const refuse = (reason: Extract<DecisionResult, { ok: false }>["reason"], message: string): DecisionResult => ({ ok: false, reason, message });

const notDraft = (status: string) =>
  refuse("not_draft", status === "checking" ? "This Content Plan is still being checked: it can be decided once it is a draft." : `This Content Plan is already ${status}; only a draft can be decided.`);

/** The plan and its `proposed` contents, after the owner check; a plan that was already decided is refused before any content is read. */
async function loadDraft(ctx: MutationCtx, planId: Id<"contentPlans">): Promise<{ plan: Doc<"contentPlans">; retained: Doc<"plannedContents">[] } | DecisionResult> {
  const plan = await ctx.db.get(planId);
  if (!plan) throw new Error("Content Plan not found");
  await ownerIdFor(ctx, plan.instanceId);
  if (plan.status !== "draft") return notDraft(plan.status);
  return { plan, retained: (await contentsOf(ctx, planId)).filter((content) => content.status === "proposed") };
}

/**
 * Approves the plan and activates its cycle: revalidates every retained (`proposed`) content against the Project as
 * it is now and against the targets of the cycle pinned on the Run. Approving below the targets is allowed.
 */
export const approve = mutation({
  args: { planId: v.id("contentPlans") },
  handler: async (ctx, args): Promise<DecisionResult> => {
    const loaded = await loadDraft(ctx, args.planId);
    if ("ok" in loaded) return loaded;
    const { plan, retained } = loaded;
    const cycle = await ctx.db.get(plan.strategicCycleId);
    if (cycle?.status !== "preparing") return refuse("not_preparing", `Cycle #${cycle?.number ?? "?"} is no longer being prepared: this draft cannot be approved.`);
    // An edited content is approved once its new text is checked (ADR-111).
    if (retained.some(isUnderCheck)) return refuse("checking", "An edited content is still being checked: approve the plan once it is done.");
    const stale = await draftStaleReasonOf(ctx, cycle, plan);
    if (stale) return refuse("stale", stale);
    if (retained.length === 0) return refuse("no_content", "No content is retained: keep at least one content or reject the plan.");

    const carried = await pinsOf(ctx, plan);
    if (!carried) return refuse("invalid", NO_PINS_MESSAGE);
    const { run, pins } = carried;

    const publishers = await projectPublishers(ctx, plan.instanceId);
    const errors: string[] = [];
    const resolve = itemResolver(ctx, run, pins, publishers);
    for (const [index, content] of retained.entries()) {
      const outcome = await resolve({ missionType: content.missionType, recipeId: content.recipeId, ...(content.sourceId ? { sourceId: content.sourceId } : {}) }, `"${content.title}" (#${index + 1})`);
      if (!outcome.ok) errors.push(...outcome.errors);
      // The destinations of the content itself (possibly narrowed by an edit): none may be left without an available channel.
      if (!content.publishTargets.some((target) => channelOf(publishers, target))) {
        errors.push(`"${content.title}" (#${index + 1}): none of its Publish targets is available any more.`);
      }
    }
    if (errors.length > 0) return refuse("invalid", errors.join(" "));

    // Production targets are per cycle: one approved plan per cycle, so its contents are all that count.
    const retainedByContentType = countByContentType(retained);
    const overs = pins.targets
      .filter((target) => (retainedByContentType.get(target.contentType) ?? 0) > target.target)
      .map((target) => `Content Type "${target.contentType}": ${retainedByContentType.get(target.contentType)} contents retained but the cycle's target is ${target.target}.`);
    if (overs.length > 0) return refuse("over_quota", overs.join(" "));

    const now = Date.now();
    const { status, startedAt, expectedEndAt, renewalAt } = await approvalBoundaries(ctx, cycle, now);
    const { timezone } = cycle.configuration;
    for (const content of retained) {
      await ctx.db.patch(content._id, { status: "approved", publishAt: cycleDayInstant(startedAt, content.cycleDay, content.plannedTime, timezone) });
    }
    await ctx.db.patch(plan._id, { status: "approved", approvedAt: now });
    await ctx.db.patch(cycle._id, { status, approvedAt: now, startedAt, expectedEndAt, renewalAt });
    await ctx.scheduler.runAt(renewalAt, internal.strategic_cycles.renew, { cycleId: cycle._id });
    await ctx.scheduler.runAt(expectedEndAt, internal.strategic_cycles.close, { cycleId: cycle._id });
    // Production starts at approval (ADR-100), also for a scheduled cycle; the record is what the passes that retry a
    // refused start read.
    await ensureLoopRecord(ctx, plan.instanceId);
    await ctx.scheduler.runAfter(0, internal.automatic_start.runProject, { instanceId: plan.instanceId });
    return { ok: true };
  },
});

/**
 * Rejects the plan and its `proposed` contents, with an optional User note for the next planning of the cycle. The
 * cycle stays `preparing` without a draft and nothing is generated: the next preparation is explicit (issue #418).
 */
export const reject = mutation({
  args: { planId: v.id("contentPlans"), note: v.optional(v.string()) },
  handler: async (ctx, args): Promise<DecisionResult> => {
    const userNote = userNoteOf(args.note);
    const loaded = await loadDraft(ctx, args.planId);
    if ("ok" in loaded) return loaded;
    const { plan, retained } = loaded;
    for (const content of retained) await ctx.db.patch(content._id, { status: "rejected" });
    await ctx.db.patch(plan._id, { status: "rejected", rejectedAt: Date.now(), ...(userNote ? { userNote } : {}) });
    return { ok: true };
  },
});
