import {
  DEFAULT_PUBLICATION_TIME,
  isSingleJobType,
  publicationClock,
  publicationInstant,
  SINGLE_JOB_TYPE_LABELS,
  type SingleJobType,
} from "@opengroow/protocol/marketing-loop";
import { strategicConfigurationOf, type StrategicConfiguration } from "@opengroow/protocol/strategic-configuration";
import { ConvexError } from "convex/values";
import type { Doc } from "./_generated/dataModel.js";
import type { MutationCtx, QueryCtx } from "./_generated/server.js";

// The Marketing Loop record of a Project and the chosen Job of each single type (ADR-097).

export async function loopRecordOf(ctx: QueryCtx, instanceId: string): Promise<Doc<"marketingLoops"> | null> {
  return await ctx.db.query("marketingLoops").withIndex("by_instance", (q) => q.eq("instanceId", instanceId)).unique();
}

/** The Project's strategic configuration (ADR-108): the saved one, or the defaults. */
export async function strategicConfigurationFor(ctx: QueryCtx, instanceId: string): Promise<StrategicConfiguration> {
  return strategicConfigurationOf((await loopRecordOf(ctx, instanceId))?.strategicConfiguration);
}

/** When a content is published: as fixed at approval, else its day and time in the Project's timezone (ADR-100). */
export function publicationAtOf(
  { plannedAt, plannedTime, publishAt }: Pick<Doc<"plannedContents">, "plannedAt" | "plannedTime" | "publishAt">,
  timezone: string,
): number {
  return publishAt ?? publicationInstant(plannedAt, plannedTime ?? DEFAULT_PUBLICATION_TIME, timezone);
}

/** The day and time a content is shown at: once approved, its instant read in the Project's current timezone. */
export function plannedClockOf(
  { plannedAt, plannedTime = DEFAULT_PUBLICATION_TIME, publishAt }: Pick<Doc<"plannedContents">, "plannedAt" | "plannedTime" | "publishAt">,
  timezone: string,
): { plannedAt: string; plannedTime: string } {
  if (publishAt === undefined) return { plannedAt, plannedTime };
  const { day, time } = publicationClock(publishAt, timezone);
  return { plannedAt: day, plannedTime: time };
}

/** The Project's record, created with the defaults when it has none. */
export async function ensureLoopRecord(ctx: MutationCtx, instanceId: string): Promise<Doc<"marketingLoops">> {
  const existing = await loopRecordOf(ctx, instanceId);
  if (existing) return existing;
  const now = Date.now();
  const id = await ctx.db.insert("marketingLoops", {
    instanceId,
    chosenJobs: {},
    createdAt: now,
    updatedAt: now,
  });
  return (await ctx.db.get(id))!;
}

/** The Project's Jobs of one type, oldest first. */
export async function jobsOfType(ctx: QueryCtx, instanceId: string, type: SingleJobType): Promise<Doc<"jobs">[]> {
  const jobs = await ctx.db
    .query("jobs")
    .withIndex("by_instance_type_template", (q) => q.eq("instanceId", instanceId).eq("type", type))
    .take(100);
  return jobs.sort((a, b) => a.createdAt - b.createdAt || a._creationTime - b._creationTime);
}

/** The stored choice while its Job exists, else the oldest active Job, else the oldest one. */
export function chosenAmong(
  record: Doc<"marketingLoops"> | null,
  type: SingleJobType,
  jobs: Doc<"jobs">[],
): Doc<"jobs"> | null {
  return jobs.find((job) => job._id === record?.chosenJobs[type]) ?? jobs.find((job) => job.state === "active") ?? jobs[0] ?? null;
}

export async function chosenJobOf(ctx: QueryCtx, instanceId: string, type: SingleJobType): Promise<Doc<"jobs"> | null> {
  return chosenAmong(await loopRecordOf(ctx, instanceId), type, await jobsOfType(ctx, instanceId, type));
}

export async function storeChosenJob(ctx: MutationCtx, job: Doc<"jobs">, type: SingleJobType): Promise<void> {
  const record = await ensureLoopRecord(ctx, job.instanceId);
  if (record.chosenJobs[type] === job._id) return;
  await ctx.db.patch(record._id, { chosenJobs: { ...record.chosenJobs, [type]: job._id }, updatedAt: Date.now() });
}

/** Stores the choice so that later state changes do not move it. */
export async function pinChosenJob(ctx: MutationCtx, instanceId: string, type: SingleJobType): Promise<Doc<"jobs"> | null> {
  const chosen = await chosenJobOf(ctx, instanceId, type);
  if (chosen) await storeChosenJob(ctx, chosen, type);
  return chosen;
}

/** A single type has one active Job: only the chosen one can be resumed. Run Now is not concerned. */
export async function assertResumable(ctx: QueryCtx, job: Doc<"jobs">): Promise<void> {
  if (!isSingleJobType(job.type)) return;
  const chosen = await chosenJobOf(ctx, job.instanceId, job.type);
  if (chosen && chosen._id !== job._id) {
    throw new ConvexError(
      `Another Job performs ${SINGLE_JOB_TYPE_LABELS[job.type]} in this Project. Choose this one on The Engine page first.`,
    );
  }
}

/** Brings a Project's Jobs of one type, created before the Marketing Loop, under its rule. */
export async function adoptSingleType(ctx: MutationCtx, instanceId: string, type: SingleJobType): Promise<void> {
  const chosen = await pinChosenJob(ctx, instanceId, type);
  if (!chosen) return;
  const duplicates = (await jobsOfType(ctx, instanceId, type)).filter((job) => job._id !== chosen._id && job.state === "active");
  if (duplicates.length === 0) return;
  for (const job of duplicates) await ctx.db.patch(job._id, { state: "paused", updatedAt: Date.now() });
  const record = await ensureLoopRecord(ctx, instanceId);
  await ctx.db.patch(record._id, {
    migrationPausedJobIds: [...(record.migrationPausedJobIds ?? []), ...duplicates.map((job) => job._id)],
    updatedAt: Date.now(),
  });
}
