import {
  isSingleJobType,
  JOB_TYPE_PHASES,
  loopScheduleProblem,
  SINGLE_JOB_TYPES,
} from "@opengroow/protocol/marketing-loop";
import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server.js";
import { ownerIdFor, ownerIdsFor, requireOwnedRow } from "./instance_ownership.js";
import { chosenAmong, ensureLoopRecord, jobsOfType, loopRecordOf, loopSettingsOf, storeChosenJob } from "./marketing_loop_jobs.js";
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

export const configure = mutation({
  args: { instanceId: v.string(), timezone: v.string(), publicationTime: v.string(), leadTimeHours: v.number() },
  handler: async (ctx, { instanceId, ...schedule }): Promise<null> => {
    await ownerIdFor(ctx, instanceId);
    const problem = loopScheduleProblem(schedule);
    if (problem) throw new ConvexError(problem);
    const record = await ensureLoopRecord(ctx, instanceId);
    await ctx.db.patch(record._id, { ...schedule, updatedAt: Date.now() });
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
