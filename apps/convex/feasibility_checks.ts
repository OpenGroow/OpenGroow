import { v } from "convex/values";
import { internal } from "./_generated/api.js";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server.js";
import { contentsOf } from "./content_plan_review";
import { CHECK_TIMEOUT_MS, checkKeyOf, unchecked, type FeasibilityVerdict } from "./feasibility_rules";
import { feasibilityVerdictV } from "./planned_content_schema";
import { declaredPayloadKeys } from "./production_payload";
import { getTemplateRegistry } from "./template_registry";

// The checking step of a Content Plan (ADR-111, #458). A content to check holds `feasibility.status: "pending"`;
// `advanceChecks` claims one at a time per plan, so that each is told what the others took, and shows the draft once
// none is left. The service is called by feasibility_checks_node.ts.

type Plan = Doc<"contentPlans">;
type Content = Doc<"plannedContents">;

/** Whether checks may still write on the plan: not superseded, decided or gone. */
const isOpen = (plan: Plan | null): plan is Plan => plan?.status === "checking" || plan?.status === "draft";

/** Every check of the plan is over: the draft appears. */
async function finishChecks(ctx: MutationCtx, plan: Plan, contents: readonly Content[]): Promise<void> {
  if (plan.status !== "checking") return;
  await ctx.db.patch(plan._id, { status: "draft" });
  const run = await ctx.db.get(plan.runId);
  const jobId = (run as { jobId?: Id<"jobs"> } | null)?.jobId;
  const job = jobId ? await ctx.db.get(jobId) : null;
  if (job && job.latestRunId === plan.runId) {
    const count = contents.filter((content) => content.status === "proposed").length;
    await ctx.db.patch(job._id, { lastSummary: `Content Plan drafted with ${count} content${count === 1 ? "" : "s"}, waiting for review`, updatedAt: Date.now() });
  }
}

/**
 * Starts the next pending check of a plan, unless one is in flight; with none left, the checks are over. Called
 * whenever a content becomes `pending` or a check ends; safe to call at any time.
 */
export async function advanceChecks(ctx: MutationCtx, planId: Id<"contentPlans">): Promise<void> {
  const plan = await ctx.db.get(planId);
  if (!isOpen(plan)) return;
  const contents = await contentsOf(ctx, planId);
  const proposed = contents.filter((content) => content.status === "proposed");
  if (proposed.some((content) => content.feasibility?.status === "checking")) return;
  const next = proposed.find((content) => content.feasibility?.status === "pending");
  if (!next) return await finishChecks(ctx, plan, contents);

  const key = checkKeyOf(next);
  await ctx.db.patch(next._id, { feasibility: { status: "checking", key } });
  const check = { planId, contentId: next._id, key };
  await ctx.scheduler.runAfter(0, internal.feasibility_checks_node.poll, check);
  // The deadline of the check, which also recovers one whose action died.
  await ctx.scheduler.runAfter(CHECK_TIMEOUT_MS, internal.feasibility_checks.expire, check);
}

/** What the content holds once its check is over. */
function checkedAs(verdict: FeasibilityVerdict): NonNullable<Content["feasibility"]> {
  if (verdict.outcome === "feasible") return { status: "feasible", summary: verdict.summary, ...(verdict.payload ? { payload: verdict.payload } : {}) };
  // Until infeasible contents are dropped (#459), one is kept, unchecked, with the service's reason.
  return { status: "unchecked", reason: verdict.outcome === "infeasible" ? verdict.summary : verdict.reason };
}

/** A refused edit goes back to the previous text and payload: a retouch never loses a content, so never drops it. */
function settled(content: Content, verdict: FeasibilityVerdict): Partial<Content> {
  const { previous } = content;
  if (previous && verdict.outcome === "infeasible") {
    const { title, brief, feasibility } = previous;
    return { title, brief, feasibility, previous: undefined, editRefusal: verdict.summary };
  }
  return { feasibility: checkedAs(verdict), previous: undefined };
}

/** The content the check `key` still runs for: a changed text, a removed content or a closed plan ignore its result. */
async function checkedContent(ctx: QueryCtx | MutationCtx, planId: Id<"contentPlans">, contentId: Id<"plannedContents">, key: string): Promise<Content | null> {
  const content = isOpen(await ctx.db.get(planId)) ? await ctx.db.get(contentId) : null;
  return content?.status === "proposed" && content.feasibility?.status === "checking" && content.feasibility.key === key ? content : null;
}

async function endCheck(ctx: MutationCtx, planId: Id<"contentPlans">, contentId: Id<"plannedContents">, key: string, verdict: FeasibilityVerdict): Promise<void> {
  const content = await checkedContent(ctx, planId, contentId, key);
  if (content) await ctx.db.patch(content._id, settled(content, verdict));
  await advanceChecks(ctx, planId);
}

const checkArgs = { planId: v.id("contentPlans"), contentId: v.id("plannedContents"), key: v.string() };

/** `verdict` is absent when the check was found stale before the service was called. */
export const record = internalMutation({
  args: { ...checkArgs, verdict: v.optional(feasibilityVerdictV) },
  handler: async (ctx, { planId, contentId, key, verdict }) => {
    if (verdict) await endCheck(ctx, planId, contentId, key, verdict);
    else await advanceChecks(ctx, planId);
  },
});

export const expire = internalMutation({
  args: checkArgs,
  handler: async (ctx, { planId, contentId, key }) => await endCheck(ctx, planId, contentId, key, unchecked("The check did not finish within 15 minutes.")),
});

export const setRunId = internalMutation({
  args: { ...checkArgs, runId: v.string() },
  handler: async (ctx, { planId, contentId, key, runId }) => {
    const content = await checkedContent(ctx, planId, contentId, key);
    if (content) await ctx.db.patch(content._id, { feasibility: { ...content.feasibility!, runId } });
  },
});

/** The payloads already given to the other contents of the plan produced by the same Template. */
async function takenBy(ctx: QueryCtx, content: Content, templateId: string): Promise<unknown[]> {
  const taken: unknown[] = [];
  for (const other of await contentsOf(ctx, content.planId)) {
    if (other._id === content._id || other.status !== "proposed") continue;
    // An edited content keeps what it may go back to.
    const held = other.previous ? other.previous.feasibility : other.feasibility;
    if (held?.status !== "feasible" || held.payload === undefined) continue;
    if ((await ctx.db.get(other.recipeId))?.templateId === templateId) taken.push(held.payload);
  }
  return taken;
}

export type CheckRequest =
  | { problem: string }
  | {
      instanceId: string;
      templateId: string;
      server: string;
      mcpTool: string;
      statusTool: string;
      declaredKeys: string[];
      runId?: string;
      input: { key: string; title: string; brief: string; taken: unknown[] };
    };

/** What a check is called with, or null when its result would be ignored. */
export const load = internalQuery({
  args: checkArgs,
  handler: async (ctx, { planId, contentId, key }): Promise<CheckRequest | null> => {
    const content = await checkedContent(ctx, planId, contentId, key);
    if (!content) return null;
    const { instanceId, missionType, title, brief } = content;
    const recipe = await ctx.db.get(content.recipeId);
    if (!recipe) return { problem: "The Production Recipe of this content was deleted." };
    const declared = (await getTemplateRegistry(ctx).resolve(instanceId, recipe.templateId))?.manifest.missionTypes?.find((entry) => entry.type === missionType);
    if (!declared?.feasibility) return { problem: `Mission type "${missionType}" no longer declares a Feasibility Check.` };
    const { server, mcpTool, statusTool } = declared.feasibility;
    return {
      instanceId,
      templateId: recipe.templateId,
      server,
      mcpTool,
      statusTool,
      declaredKeys: declaredPayloadKeys(declared),
      runId: content.feasibility!.runId,
      input: { key, title, brief, taken: await takenBy(ctx, content, recipe.templateId) },
    };
  },
});
