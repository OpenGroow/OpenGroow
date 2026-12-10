import { v } from "convex/values";
import { mutation } from "./_generated/server.js";
import { FAMILY_LIST_CAP, requireOwnedFamily, sourcesOfFamily } from "./creative_families.js";
import { ownerIdsFor } from "./instance_ownership.js";

// Deleting a Creative Family (ADR-082: the user curates the list). Its Sources
// are kept and become unclassified. Like the merge, no progress is stored:
// calling again after an interruption resumes from what is still assigned.

/** The most Sources unassigned by one call; the page repeats the call until none remain. */
export const DELETE_BATCH = 100;

/**
 * Unassigns up to DELETE_BATCH Sources of the family and reports how many
 * remain (read after the change, capped at DELETE_BATCH; 0 means done). When
 * none remain, in the same transaction, the family is deleted and the families
 * merged into it forget it. Sources are never deleted. A family already
 * deleted is done; one of another Instance is refused.
 */
export const remove = mutation({
  args: { instanceId: v.string(), familyId: v.id("creativeFamilies") },
  handler: async (ctx, args) => {
    const ownerIds = await ownerIdsFor(ctx, args.instanceId);
    if (!ownerIds) throw new Error("Forbidden");
    if ((await ctx.db.get(args.familyId)) === null) return { unassigned: 0, remaining: 0 };
    const family = await requireOwnedFamily(ctx, args.instanceId, args.familyId);

    const batch = await sourcesOfFamily(ctx, args.instanceId, ownerIds, family._id, DELETE_BATCH);
    for (const source of batch) await ctx.db.patch(source._id, { creativeFamilyId: undefined });
    const remaining = (await sourcesOfFamily(ctx, args.instanceId, ownerIds, family._id, DELETE_BATCH)).length;
    if (remaining === 0) {
      const families = await ctx.db
        .query("creativeFamilies")
        .withIndex("by_instance", (q) => q.eq("instanceId", args.instanceId))
        .take(FAMILY_LIST_CAP);
      for (const merged of families) {
        if (merged.mergedIntoId === family._id) await ctx.db.patch(merged._id, { mergedIntoId: undefined });
      }
      await ctx.db.delete(family._id);
    }
    return { unassigned: batch.length, remaining };
  },
});
