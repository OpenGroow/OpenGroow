import { v } from "convex/values";
import { internal } from "./_generated/api.js";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server.js";
import { recordDropped, requestReplacements } from "./content_plan_replacement";
import { planningRunAndJob } from "./content_planning_launch";
import { draftedSummary } from "./content_planning_shared";
import { CHECK_TIMEOUT_MS, checkKeyOf, unchecked, type FeasibilityVerdict } from "./feasibility_rules";
import { feasibilityVerdictV } from "./planned_content_schema";
import { declaredPayloadKeys } from "./production_payload";
import { getTemplateRegistry } from "./template_registry";
import { contentsOf } from "./strategic_cycle_records";

// The checking step of a Content Plan (ADR-111, #458). A content to check holds `feasibility.status: "pending"`;
// `advanceChecks` claims one at a time per plan, so that each is told what the others took, and shows the draft once
// none is left. The service is called by feasibility_checks_node.ts.

type Plan = Doc<"contentPlans">;
type Content = Doc<"plannedContents">;

/** Whether checks may still write on the plan: not superseded, decided or gone. */
const isOpen = (plan: Plan | null): plan is Plan => plan?.status === "checking" || plan?.status === "draft";

/**
 * The planning Job of the plan and its latest execution, when that execution is still one of this plan: the planning
 * Run itself or its replacement Run.
 */
async function planningJobOf(ctx: MutationCtx, plan: Plan): Promise<{ job: Doc<"jobs">; latest: Doc<"runs"> } | null> {
  const { job } = await planningRunAndJob(ctx, plan.runId);
  const latest = job?.latestRunId ? await ctx.db.get(job.latestRunId) : null;
  if (!job || !latest || (latest._id !== plan.runId && latest.contentPlanning?.replacement?.planId !== plan._id)) return null;
  return { job, latest };
}

/** Nothing of the plan can be produced: there is no plan, and the preparation fails with the reasons. */
async function failPreparation(ctx: MutationCtx, plan: Plan, dropped: readonly { title: string; reason: string }[]): Promise<void> {
  const error = `Nothing in the Content Plan is feasible. ${dropped.map(({ title, reason }) => `"${title}": ${reason}`).join(" ")}`;
  const planning = await planningJobOf(ctx, plan);
  await ctx.db.delete(plan._id);
  const now = Date.now();
  const last = planning?.latest ?? (await ctx.db.get(plan.runId));
  if (!last) return;
  // The last Run of the preparation says why; a replacement Run that failed keeps its own error.
  await ctx.db.patch(last._id, { status: "failed", errorMessage: last.status === "failed" ? last.errorMessage : error, droppedContents: [...dropped], updatedAt: now });
  if (planning) await ctx.db.patch(planning.job._id, { lastOutcome: "failed", lastSummary: undefined, lastError: error, updatedAt: now });
}

/**
 * Every check of the plan is over. The first time, the refused contents go back to the Strategy Agent for one round of
 * replacements (#460); what is refused after it, or with no round possible, is dropped, the reasons kept on the planning
 * Run, and the draft appears with what is left.
 */
async function finishChecks(ctx: MutationCtx, plan: Plan, contents: readonly Content[]): Promise<void> {
  if (plan.status !== "checking" || plan.replacement?.status === "requested") return;
  const refused = contents.filter((content) => content.feasibility?.status === "infeasible");
  if (refused.length > 0 && !plan.replacement && (await requestReplacements(ctx, plan, refused))) return;
  for (const content of refused) await ctx.db.delete(content._id);
  const dropped = await recordDropped(ctx, plan.runId, refused);
  const count = contents.length - refused.length;
  if (count === 0) return await failPreparation(ctx, plan, dropped);

  await ctx.db.patch(plan._id, { status: "draft" });
  const droppedCount = refused.length + (plan.replacement?.unanswered ?? 0);
  const left = droppedCount > 0 ? `${droppedCount} dropped as infeasible, ` : "";
  const planning = await planningJobOf(ctx, plan);
  if (planning) {
    const summary = draftedSummary(count, `${left}waiting for review`);
    await ctx.db.patch(planning.job._id, { lastOutcome: "succeeded", lastSummary: summary, lastError: undefined, updatedAt: Date.now() });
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

  // The key identifies a text, which may be checked again (A, B, then A): each claim has its own `attempt`, so
  // that the timers and polls of an earlier one end with it.
  const attempt = Math.random().toString(36).slice(2);
  await ctx.db.patch(next._id, { feasibility: { status: "checking", key: checkKeyOf(next), attempt } });
  const check = { planId, contentId: next._id, attempt };
  await ctx.scheduler.runAfter(0, internal.feasibility_checks_node.poll, check);
  // The deadline of the check, which also recovers one whose action died.
  await ctx.scheduler.runAfter(CHECK_TIMEOUT_MS, internal.feasibility_checks.expire, check);
}

/** The replacement round ended, answered or not: the checks of what it added follow, then the draft. */
export async function endReplacementRound(ctx: MutationCtx, planId: Id<"contentPlans">): Promise<void> {
  const plan = await ctx.db.get(planId);
  if (plan?.status !== "checking" || !plan.replacement) return;
  await ctx.db.patch(planId, { replacement: { ...plan.replacement, status: "over" } });
  await advanceChecks(ctx, planId);
}

/** What the content holds once its check is over. Only a plan not shown yet drops what is infeasible. */
function checkedAs(verdict: FeasibilityVerdict, beforeDraft: boolean): NonNullable<Content["feasibility"]> {
  if (verdict.outcome === "feasible") return { status: "feasible", summary: verdict.summary, ...(verdict.payload ? { payload: verdict.payload } : {}) };
  if (verdict.outcome === "infeasible" && beforeDraft) return { status: "infeasible", reason: verdict.summary };
  return { status: "unchecked", reason: verdict.outcome === "infeasible" ? verdict.summary : verdict.reason };
}

/** A refused edit goes back to the previous text and payload: a retouch never loses a content, so never drops it. */
function patchAfterVerdict(content: Content, verdict: FeasibilityVerdict, beforeDraft: boolean): Partial<Content> {
  const { previous } = content;
  if (previous && verdict.outcome === "infeasible") {
    const { title, brief, feasibility } = previous;
    return { title, brief, feasibility, previous: undefined, editRefusal: verdict.summary };
  }
  return { feasibility: checkedAs(verdict, beforeDraft), previous: undefined };
}

/** The content the check `attempt` still runs for: a changed text, a removed content or a closed plan ignore its result. */
async function checkedContent(ctx: QueryCtx | MutationCtx, planId: Id<"contentPlans">, contentId: Id<"plannedContents">, attempt: string): Promise<Content | null> {
  const content = isOpen(await ctx.db.get(planId)) ? await ctx.db.get(contentId) : null;
  return content?.status === "proposed" && content.feasibility?.status === "checking" && content.feasibility.attempt === attempt ? content : null;
}

async function endCheck(ctx: MutationCtx, planId: Id<"contentPlans">, contentId: Id<"plannedContents">, attempt: string, verdict: FeasibilityVerdict): Promise<void> {
  const content = await checkedContent(ctx, planId, contentId, attempt);
  if (content) {
    const beforeDraft = (await ctx.db.get(planId))!.status === "checking";
    await ctx.db.patch(content._id, patchAfterVerdict(content, verdict, beforeDraft));
  }
  await advanceChecks(ctx, planId);
}

const checkArgs = { planId: v.id("contentPlans"), contentId: v.id("plannedContents"), attempt: v.string() };

/** `verdict` is absent when the check was found stale before the service was called. */
export const record = internalMutation({
  args: { ...checkArgs, verdict: v.optional(feasibilityVerdictV) },
  handler: async (ctx, { planId, contentId, attempt, verdict }) => {
    if (verdict) await endCheck(ctx, planId, contentId, attempt, verdict);
    else await advanceChecks(ctx, planId);
  },
});

export const expire = internalMutation({
  args: checkArgs,
  handler: async (ctx, { planId, contentId, attempt }) => await endCheck(ctx, planId, contentId, attempt, unchecked("The check did not finish within 15 minutes.")),
});

export const setRunId = internalMutation({
  args: { ...checkArgs, runId: v.string() },
  handler: async (ctx, { planId, contentId, attempt, runId }) => {
    const content = await checkedContent(ctx, planId, contentId, attempt);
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
  handler: async (ctx, { planId, contentId, attempt }): Promise<CheckRequest | null> => {
    const content = await checkedContent(ctx, planId, contentId, attempt);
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
      input: { key: content.feasibility!.key!, title, brief, taken: await takenBy(ctx, content, recipe.templateId) },
    };
  },
});
