import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server.js";
import { parseReplacementEnvelope } from "./content_plan_rules";
import { startReplacementRun } from "./content_planning_runs";
import { insertContent, itemResolver, type Resolved } from "./content_plans";
import { advanceChecks } from "./feasibility_checks";
import { projectPublishers } from "./project_publishers";
import { newRunBlock } from "./template_runnable";

// The one replacement round of a plan under Feasibility Check (ADR-111, #460): the refused contents go back to the
// Strategy Agent in a Content Planning Run of their own, and what it proposes is checked like the rest.

type Plan = Doc<"contentPlans">;

/** Keeps on the plan's Run what was refused, after what it already holds; returns the whole list. */
export async function recordDropped(ctx: MutationCtx, runId: Id<"runs">, refused: readonly Doc<"plannedContents">[]) {
  const run = await ctx.db.get(runId);
  const dropped = [...(run?.droppedContents ?? []), ...refused.map((content) => ({ title: content.title, reason: content.feasibility!.reason! }))];
  if (run && refused.length > 0) await ctx.db.patch(run._id, { droppedContents: dropped });
  return dropped;
}

/**
 * Takes the refused contents out of the plan and starts the Run that replaces them. False, changing nothing, when no
 * Run can start: they are then dropped at once.
 */
export async function requestReplacements(ctx: MutationCtx, plan: Plan, refused: readonly Doc<"plannedContents">[]): Promise<boolean> {
  const run = await ctx.db.get(plan.runId);
  const jobId = (run as { jobId?: Id<"jobs"> } | null)?.jobId;
  const job = jobId ? await ctx.db.get(jobId) : null;
  if (!run?.contentPlanning || !job || (await newRunBlock(ctx, job.instanceId, job.templateId))) return false;

  await recordDropped(ctx, run._id, refused);
  for (const content of refused) await ctx.db.delete(content._id);
  await ctx.db.patch(plan._id, { replacement: { status: "requested", unanswered: refused.length } });
  await startReplacementRun(ctx, job, run.agentName, {
    ...run.contentPlanning,
    replacement: {
      planId: plan._id,
      refused: refused.map(({ title, brief, feasibility, decisionId, contentType, cycleDay, plannedTime, missionType, recipeId, sourceId }, index) => ({
        ref: `r${index + 1}`, title, brief, reason: feasibility!.reason!, decisionId, contentType, cycleDay, plannedTime, missionType, recipeId,
        ...(sourceId ? { sourceId } : {}),
      })),
    },
  });
  return true;
}

/**
 * Validates the answer of a replacement Run and adds its contents to the plan, or refuses it whole with the reasons.
 * A plan no longer waiting for it takes nothing.
 */
export async function persistReplacements(ctx: MutationCtx, run: Doc<"runs">, envelope: unknown): Promise<{ ok: true; count: number } | { ok: false; errors: string[] }> {
  const pins = run.contentPlanning!;
  const { planId, refused } = pins.replacement!;
  const plan = await ctx.db.get(planId);
  if (plan?.status !== "checking" || plan.replacement?.status !== "requested") return { ok: true, count: 0 };
  const parsed = parseReplacementEnvelope(envelope, refused.map((content) => content.ref));
  if (!parsed.ok) return parsed;

  const resolve = itemResolver(ctx, run, pins, await projectPublishers(ctx, run.instanceId));
  const errors: string[] = [];
  const accepted: Array<{ item: (typeof parsed.value)[number]; content: (typeof refused)[number]; resolved: Resolved }> = [];
  for (const [index, item] of parsed.value.entries()) {
    const at = `replacements[${index}]`;
    const content = refused.find((entry) => entry.ref === item.replaces)!;
    const outcome = await resolve(item, at);
    if (!outcome.ok) errors.push(...outcome.errors);
    else if (outcome.value.contentType !== content.contentType) {
      errors.push(`${at}: "${item.replaces}" is replaced by a content of Content Type "${content.contentType}", not "${outcome.value.contentType}".`);
    } else accepted.push({ item, content, resolved: outcome.value });
  }
  if (errors.length > 0) return { ok: false, errors };

  const now = Date.now();
  for (const { item, content, resolved } of accepted) {
    const { decisionId, cycleDay, plannedTime } = content;
    await insertContent(ctx, run, planId, { ...item, decisionId, cycleDay, plannedTime }, resolved, now);
  }
  await ctx.db.patch(planId, { replacement: { status: "requested", unanswered: refused.length - accepted.length } });
  return { ok: true, count: accepted.length };
}

/** The replacement round ended, answered or not: the checks of what it added follow, then the draft. */
export async function endReplacementRound(ctx: MutationCtx, planId: Id<"contentPlans">): Promise<void> {
  const plan = await ctx.db.get(planId);
  if (plan?.status !== "checking" || !plan.replacement) return;
  await ctx.db.patch(planId, { replacement: { ...plan.replacement, status: "over" } });
  await advanceChecks(ctx, planId);
}
