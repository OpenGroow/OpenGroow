import type { Doc, Id } from "./_generated/dataModel.js";
import type { MutationCtx } from "./_generated/server.js";
import { isActiveFamily, requireOwnedFamily } from "./creative_families.js";
import { MAX_GENERATION_SOURCES, isReadableSource } from "./recipe_generation_shared.js";

// The Sources a Recipe Generation reads (ADR-087), resolved once at its start from the user's selection.

const SOURCE_SCAN_LIMIT = 500;

/** A family's readable Sources, most recent first (bounded scan). */
async function readableFamilySources(ctx: MutationCtx, instanceId: string, ownerId: string, familyId: Id<"creativeFamilies">): Promise<Doc<"sources">[]> {
  const rows = await ctx.db
    .query("sources")
    .withIndex("by_instance_owner_creativeFamily_createdAt", (q) => q.eq("instanceId", instanceId).eq("ownerId", ownerId).eq("creativeFamilyId", familyId))
    .order("desc")
    .take(SOURCE_SCAN_LIMIT);
  return rows.filter(isReadableSource);
}

/**
 * What a generation reads, resolved once at its start: the Sources the user selected (all of them, or the start is
 * refused) then, up to the limit, the most recent readable Sources of the selected families.
 */
export async function resolveSources(ctx: MutationCtx, instanceId: string, ownerId: string, selected: Id<"sources">[], familyIds: Id<"creativeFamilies">[]): Promise<Id<"sources">[]> {
  const explicit = [...new Set(selected)];
  if (explicit.length > MAX_GENERATION_SOURCES) {
    throw new Error(`${explicit.length} Sources are selected, a generation reads at most ${MAX_GENERATION_SOURCES}: unselect some.`);
  }
  const [documents, familySources] = await Promise.all([
    Promise.all(explicit.map((id) => ctx.db.get(id))),
    Promise.all(
      [...new Set(familyIds)].map(async (familyId) => {
        const family = await requireOwnedFamily(ctx, instanceId, familyId);
        if (!isActiveFamily(family)) throw new Error("This Creative Family is archived: its Sources cannot be selected.");
        return await readableFamilySources(ctx, instanceId, ownerId, familyId);
      }),
    ),
  ]);
  explicit.forEach((id, i) => {
    const source = documents[i];
    if (!source || source.instanceId !== instanceId || source.ownerId !== ownerId) throw new Error(`Source ${id} is not a Source of this Project`);
    if (!isReadableSource(source)) throw new Error(`Source ${id} is not ready or is excluded: an Agent cannot read it.`);
  });
  const fromFamilies = new Map<Id<"sources">, number>(familySources.flat().map((source) => [source._id, source.capturedAt]));
  const taken = new Set(explicit);
  const room = [...fromFamilies].filter(([id]) => !taken.has(id)).sort((a, b) => b[1] - a[1]).slice(0, MAX_GENERATION_SOURCES - explicit.length);
  return [...explicit, ...room.map(([id]) => id)];
}
