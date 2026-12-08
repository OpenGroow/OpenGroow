import { ConvexError, v } from "convex/values";
import { mutation } from "./_generated/server.js";
import { requireOwnedRow } from "./instance_ownership.js";

// Cancelling a Planned Content (ADR-100, issue #357): an approved one whose production has not started. It is kept as
// `cancelled`, so it leaves the Editorial Calendar and no longer counts against its Production target. A content with
// a production record has started, whether or not its Mission still exists.

export const cancel = mutation({
  args: { contentId: v.id("plannedContents") },
  handler: async (ctx, args) => {
    const content = await ctx.db.get(args.contentId);
    if (!content) throw new Error("Planned Content not found.");
    await requireOwnedRow(ctx, content);
    if (content.status !== "approved") throw new ConvexError("Only an approved Planned Content can be cancelled.");
    if (content.production) throw new ConvexError("This content cannot be cancelled: its production has started.");
    await ctx.db.patch(content._id, { status: "cancelled", cancelledAt: Date.now(), startError: undefined });
  },
});
