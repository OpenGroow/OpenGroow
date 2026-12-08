import {
  isSingleJobType,
  JOB_TYPE_PHASES,
  loopScheduleProblem,
  SINGLE_JOB_TYPES,
} from "@opengroow/protocol/marketing-loop";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api.js";
import { mutation, query, type MutationCtx } from "./_generated/server.js";
import { dueContents } from "./automatic_start.js";
import { confirmStarts, confirmationArgs, type AutomationChange } from "./automation_preview.js";
import { ownerIdFor, ownerIdsFor, requireOwnedRow } from "./instance_ownership.js";
import { chosenAmong, ensureLoopRecord, jobsOfType, loopRecordOf, loopSettingsOf, storeChosenJob } from "./marketing_loop_jobs.js";
import { restorePlanningRecurrence } from "./planning_cycle.js";
import { getTemplateRegistry } from "./template_registry.js";

/** What the Marketing Loop page shows; null for a Project the caller does not own. */
export const get = query({
  args: { instanceId: v.string() },
  handler: async (ctx, { instanceId }) => {
    if ((await ownerIdsFor(ctx, instanceId)) === null) return null;
    const record = await loopRecordOf(ctx, instanceId);
    const registry = getTemplateRegistry(ctx);
    const agentNameOf = async (templateId: string) => (await registry.resolve(instanceId, templateId))?.manifest.name ?? templateId;
    const singleTypes = await Promise.all(SINGLE_JOB_TYPES.map(async (type) => {
      const jobs = await jobsOfType(ctx, instanceId, type);
      return {
        type,
        phase: JOB_TYPE_PHASES[type],
        chosenJobId: chosenAmong(record, type, jobs)?._id ?? null,
        jobs: await Promise.all(jobs.map(async (job) => ({
          _id: job._id,
          templateId: job.templateId,
          agentName: await agentNameOf(job.templateId),
          state: job.state,
        }))),
      };
    }));
    const pausedByMigration = singleTypes.flatMap(({ type, jobs }) =>
      jobs
        .filter((job) => job.state === "paused" && record?.migrationPausedJobIds?.includes(job._id))
        .map((job) => ({ jobId: job._id, type, agentName: job.agentName })));
    // A stored timezone only: the page proposes the browser's until the settings are first saved.
    return { settings: { ...loopSettingsOf(record), timezone: record?.timezone ?? null }, singleTypes, pausedByMigration };
  },
});

const runPass = (ctx: MutationCtx, instanceId: string) => ctx.scheduler.runAfter(0, internal.automatic_start.runProject, { instanceId });

/** Saves the settings. While automation is on, a change that would start contents is first confirmed (ADR-100). */
export const configure = mutation({
  args: { instanceId: v.string(), timezone: v.string(), publicationTime: v.string(), leadTimeHours: v.number(), ...confirmationArgs },
  handler: async (ctx, { instanceId, seen, exclude, ...schedule }): Promise<AutomationChange> => {
    await ownerIdFor(ctx, instanceId);
    const problem = loopScheduleProblem(schedule);
    if (problem) throw new ConvexError(problem);
    const record = await ensureLoopRecord(ctx, instanceId);
    const { automation } = loopSettingsOf(record);
    const now = Date.now();
    // What is due under the current settings starts anyway: only what the change adds is shown.
    const already = new Set(automation ? (await dueContents(ctx, instanceId, loopSettingsOf(record), now)).map((content) => content._id) : []);
    const added = automation ? (await dueContents(ctx, instanceId, schedule, now)).filter((content) => !already.has(content._id)) : [];
    const change = await confirmStarts(ctx, instanceId, schedule, added, { seen, exclude });
    if (!change.ok) return change;
    await ctx.db.patch(record._id, { ...schedule, updatedAt: now });
    if (automation) await runPass(ctx, instanceId);
    return change;
  },
});

/**
 * Turns automation on, with a complete loop or not. The contents that would start at once are first returned, then
 * confirmed with those the user excludes: nothing changes while one of them has not been shown (ADR-100).
 */
export const turnAutomationOn = mutation({
  args: { instanceId: v.string(), ...confirmationArgs },
  handler: async (ctx, { instanceId, ...answer }): Promise<AutomationChange> => {
    await ownerIdFor(ctx, instanceId);
    const record = await loopRecordOf(ctx, instanceId);
    if (!record?.timezone) throw new ConvexError("Save the settings first: publication dates are computed in your timezone.");
    const settings = loopSettingsOf(record);
    const change = await confirmStarts(ctx, instanceId, settings, await dueContents(ctx, instanceId, settings, Date.now()), answer);
    if (!change.ok) return change;
    await ctx.db.patch(record._id, { automation: true, updatedAt: Date.now() });
    await runPass(ctx, instanceId);
    return change;
  },
});

/**
 * Stops what is automatic: Jobs keep their state, Missions and publishing are left as they are. The chosen planning
 * Job gets its recurrence back (ADR-099).
 */
export const turnAutomationOff = mutation({
  args: { instanceId: v.string() },
  handler: async (ctx, { instanceId }): Promise<null> => {
    await ownerIdFor(ctx, instanceId);
    const record = await loopRecordOf(ctx, instanceId);
    if (!record?.automation) return null;
    await ctx.db.patch(record._id, { automation: false, updatedAt: Date.now() });
    await restorePlanningRecurrence(ctx, record);
    return null;
  },
});

/** Makes this Job the one that performs its type and pauses the others. Its own state does not change. */
export const chooseJob = mutation({
  args: { jobId: v.id("jobs") },
  handler: async (ctx, { jobId }): Promise<null> => {
    const job = await ctx.db.get(jobId);
    if (!job) throw new Error("Forbidden");
    await requireOwnedRow(ctx, job);
    if (!isSingleJobType(job.type)) throw new ConvexError("Jobs of this type run together: there is nothing to choose.");
    await storeChosenJob(ctx, job, job.type);
    for (const other of await jobsOfType(ctx, job.instanceId, job.type)) {
      if (other._id !== job._id && other.state === "active") {
        await ctx.db.patch(other._id, { state: "paused", updatedAt: Date.now() });
      }
    }
    return null;
  },
});
