/**
 * Retention of the Runtime traffic (commands sent to the gateway, their results
 * and the `runtime.*` events). It is only read while an exchange is in flight,
 * and nothing else ever removed it, so the database grew without bound.
 * Domain events (`ReviewApproved`, …) are kept.
 */
import { RUNTIME_WORKSPACE_LIST_RESULT } from "@opengroow/protocol";
import { v } from "convex/values";
import { internal } from "./_generated/api.js";
import type { Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server.js";

const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
/** A workspace listing weighs hundreds of KB and is read right away. */
const LISTING_RETENTION_MS = 60 * 60 * 1000;
/** Small pages: a single result can weigh several hundred KB. */
const PAGE_SIZE = 25;

export async function expireIfListing(
  ctx: MutationCtx,
  type: string,
  id: Id<"events"> | Id<"commandResults">,
) {
  if (type !== RUNTIME_WORKSPACE_LIST_RESULT) return;
  await ctx.scheduler.runAfter(LISTING_RETENTION_MS, internal.runtime_history.drop, { id });
}

export const drop = internalMutation({
  args: { id: v.union(v.id("events"), v.id("commandResults")) },
  handler: async (ctx, { id }) => {
    if (await ctx.db.get(id)) await ctx.db.delete(id);
  },
});

export const purge = internalMutation({
  args: {
    table: v.optional(v.union(v.literal("events"), v.literal("commandResults"), v.literal("commands"))),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, { table = "events", cursor = null }) => {
    const cutoff = Date.now() - RETENTION_MS;
    const options = { numItems: PAGE_SIZE, cursor };
    const page =
      table === "events"
        ? await ctx.db
            .query("events")
            .withIndex("by_created_at", (q) => q.lt("createdAt", cutoff))
            .paginate(options)
        : await ctx.db
            .query(table)
            .withIndex("by_creation_time", (q) => q.lt("_creationTime", cutoff))
            .paginate(options);

    for (const row of page.page) {
      if (table === "events" && !row.type.startsWith("runtime.")) continue;
      // A queued command is still waiting to be delivered.
      if ("status" in row && row.status === "queued") continue;
      await ctx.db.delete(row._id);
    }

    const next = !page.isDone
      ? { table, cursor: page.continueCursor }
      : table === "events"
        ? { table: "commandResults" as const }
        : table === "commandResults"
          ? { table: "commands" as const }
          : null;
    if (next) await ctx.scheduler.runAfter(0, internal.runtime_history.purge, next);
  },
});
