import type { Doc, Id } from "./_generated/dataModel.js";
import type { MutationCtx } from "./_generated/server.js";

const BATCH = 64;

/**
 * Statuses of a Publication the service may be acting on: a POST under way or of unknown outcome, or a post
 * scheduled there. Deleting it would leave a post that goes live with nothing to track it.
 */
export const PUBLICATION_IN_FLIGHT: ReadonlySet<Doc<"publications">["status"]> = new Set(["submitting", "uncertain", "scheduled"]);

/**
 * Deletes a Publication with what only it uses: its readings, its Snapshots and its page thumbnail.
 * A Strategic Review that cited it keeps the id and reads it as gone. Returns the number of documents deleted.
 */
export async function deletePublication(ctx: MutationCtx, publicationId: Id<"publications">): Promise<number> {
  const batches = [
    () => ctx.db.query("publicationAnalytics").withIndex("by_publication", (q) => q.eq("publicationId", publicationId)).take(BATCH),
    () => ctx.db.query("performanceSnapshots").withIndex("by_publication", (q) => q.eq("publicationId", publicationId)).take(BATCH),
    () => ctx.db.query("pageThumbnails").withIndex("by_publication", (q) => q.eq("publicationId", publicationId)).take(BATCH),
  ];
  let deleted = 0;
  for (const next of batches) {
    for (let rows = await next(); rows.length > 0; rows = await next()) {
      for (const row of rows) await ctx.db.delete(row._id);
      deleted += rows.length;
    }
  }
  await ctx.db.delete(publicationId);
  return deleted + 1;
}

/**
 * The Publications of a Mission whose result may be produced again, or null when one is being sent, scheduled or
 * published. To delete with the replaced result: kept, they would send its media again.
 */
export async function unsentPublications(ctx: MutationCtx, missionId: Id<"missions">): Promise<Doc<"publications">[] | null> {
  // A Mission has one Publication per target it publishes to: a handful.
  const publications = await ctx.db.query("publications").withIndex("by_mission", (q) => q.eq("missionId", missionId)).take(100);
  return publications.every((publication) => publication.status === "failed" || publication.status === "cancelled") ? publications : null;
}
