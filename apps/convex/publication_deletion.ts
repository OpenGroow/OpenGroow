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
