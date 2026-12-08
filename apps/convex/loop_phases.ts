import { productionTargetsOf } from "@opengroow/protocol/content-planning-config";
import { utcDateOf } from "@opengroow/protocol/content-planning-pins";
import type { LoopPhaseView } from "@opengroow/protocol/loop-view";
import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel.js";
import { query, type QueryCtx } from "./_generated/server.js";
import { planningOptionsOf, publishingMissionTypesOf } from "./content_planning_jobs.js";
import { contentViews } from "./content_plan_review.js";
import { ownerIdsFor } from "./instance_ownership.js";
import { isClosed, loopCoverage, readFeedback } from "./loop_feedback.js";
import { distributePhase, loopChannelsOf, measurePhase } from "./loop_phase_delivery.js";
import { discoverPhase, learnPhase, planningStoppedBy, planPhase, understandPhase } from "./loop_phase_jobs.js";
import { producePhase } from "./loop_phase_produce.js";
import { chosenJobOf, loopRecordOf } from "./marketing_loop_jobs.js";
import { projectPublishers } from "./project_publishers.js";
import { projectOfInstance } from "./projects.js";

// The Loop phases view of the Marketing Loop page (ADR-097, PRD marketing-loop-v1 §1, §7 and §8). Everything is
// derived on read: no loop or phase status is stored.

type MissionTypes = Awaited<ReturnType<typeof publishingMissionTypesOf>>;

/**
 * Whether a planned Mission type needs a Source, which makes Discover and Understand required. Planned is: the Mission
 * type of a content still to produce (proposed or approved, from today), or a production target whose format only
 * Mission types needing a Source can produce.
 */
async function sourceNeeded(ctx: QueryCtx, instanceId: string, planningConfig: unknown, types: MissionTypes, now: number): Promise<boolean> {
  const targetNeedsOne = productionTargetsOf(planningConfig).some((target) => {
    const ofFormat = types.filter((type) => type.problem === null && type.format === target.contentType);
    return ofFormat.length > 0 && ofFormat.every((type) => type.sourceRequired);
  });
  if (targetNeedsOne) return true;
  for (const status of ["proposed", "approved"] as const) {
    const contents = await ctx.db
      .query("plannedContents")
      .withIndex("by_instance_status_plannedAt", (q) => q.eq("instanceId", instanceId).eq("status", status).gte("plannedAt", utcDateOf(now)))
      .take(200);
    if (contents.some((content) => !content.production && types.some((type) => type.sourceRequired && type.missionType === content.missionType))) return true;
  }
  return false;
}

async function projectNameOf(ctx: QueryCtx, instanceId: string): Promise<string | undefined> {
  const instance = await ctx.db.query("instances").withIndex("by_openclaw_id", (q) => q.eq("openclawId", instanceId)).first();
  return instance ? (await projectOfInstance(ctx, instance))?.displayName : undefined;
}

/** The page's header and phases; null for a Project the caller does not own. */
export const get = query({
  args: { instanceId: v.string() },
  handler: async (ctx, { instanceId }) => {
    if ((await ownerIdsFor(ctx, instanceId)) === null) return null;
    const now = Date.now();
    const [record, planningJob, options, types, publishers] = await Promise.all([
      loopRecordOf(ctx, instanceId),
      chosenJobOf(ctx, instanceId, "content_planning"),
      planningOptionsOf(ctx, instanceId),
      publishingMissionTypesOf(ctx, instanceId),
      projectPublishers(ctx, instanceId),
    ]);
    const loop = { instanceId, record };
    const planningConfig = (planningJob as Doc<"jobs"> | null)?.config;
    const channels = loopChannelsOf(planningConfig, publishers);
    const needsSource = await sourceNeeded(ctx, instanceId, planningConfig, types, now);
    const feedback = await readFeedback(ctx, { instanceId, publishers, channels, now });
    const [discover, understand, learn, plan, produce, measure] = await Promise.all([
      discoverPhase(ctx, loop, needsSource),
      understandPhase(ctx, loop, needsSource),
      learnPhase(ctx, loop),
      planPhase(ctx, loop, options, now),
      producePhase(ctx, { instanceId, record, planningConfig, options, types, now }),
      measurePhase(publishers, channels, feedback),
    ]);
    const distribute = await distributePhase(ctx, instanceId, publishers, channels, produce.approvedMissions, now);
    const phases: LoopPhaseView[] = [discover, understand, learn.view, plan, produce.view, distribute, measure];
    const required = phases.filter((phase) => phase.required);
    const readyCount = required.filter((phase) => phase.readiness === "ready").length;
    const review = learn.review;
    const targets = productionTargetsOf(planningConfig);
    const coverage = await loopCoverage(ctx, { instanceId, targets, types, publishers, feedback });
    return {
      projectName: await projectNameOf(ctx, instanceId),
      readiness: readyCount === required.length ? ("ready" as const) : ("incomplete" as const),
      readyCount,
      requiredCount: required.length,
      phases,
      closed: isClosed(required, targets, coverage, feedback),
      coverage,
      coverageDays: feedback.days,
      coveragePartial: feedback.partial,
      nextReviewAt: review && review.problems.length === 0 ? review.job.nextRunAt : null,
      planningStopped: await planningStoppedBy(ctx, loop, review, now),
      unavailableFormats: options.unavailable ?? [],
      contents: await contentViews(ctx, produce.contents, publishers),
    };
  },
});
