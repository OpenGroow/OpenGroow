import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel.js";
import { query, type QueryCtx } from "./_generated/server.js";
import { readOwnerId } from "./instance_ownership.js";
import { exploreSources, familySources, sourceFilterArgs, sourceListItem, sourceSortV } from "./source_exploration.js";

// Read side of the Creative Library (ADR-082): a Creative Family is a list the
// user curates, and its `description` states the mechanic its Sources share.
// Every read resolves ownership through the Instance, like `sources.ts`.

/** The most families read for one Instance (a curated list, far below this). */
export const FAMILY_LIST_CAP = 200;
/** The most Sources counted per family; beyond it the count is reported capped. */
export const FAMILY_COUNT_CAP = 100;
/** The most Sources a family's statistics are computed over. */
export const STATS_SOURCE_CAP = 500;
/** Recent Sources shown with each family. */
export const RECENT_SOURCES = 3;
const EMPTY_PAGE = { page: [], isDone: true, continueCursor: "" };

/** `creativeFamilyId` of a Source that belongs to no family. */
const UNCLASSIFIED = undefined;

/** The fields of a family shown by `list` and `get`. */
function familyView(family: Doc<"creativeFamilies">) {
  return {
    _id: family._id,
    slug: family.slug,
    name: family.name,
    description: family.description,
    status: family.status ?? ("active" as const),
    mergedIntoId: family.mergedIntoId,
  };
}

/** True for a family that can receive Sources: `status` is absent on families written before archiving. */
export function isActiveFamily(family: { status?: "active" | "archived" }): boolean {
  return family.status !== "archived";
}

/** The Instance's active families, up to {@link FAMILY_LIST_CAP} read: what a Family Suggestion lists and offers. */
export async function activeFamilies(ctx: Pick<QueryCtx, "db">, instanceId: string): Promise<Doc<"creativeFamilies">[]> {
  const families = await ctx.db.query("creativeFamilies").withIndex("by_instance", (q) => q.eq("instanceId", instanceId)).take(FAMILY_LIST_CAP);
  return families.filter(isActiveFamily);
}

/** A family of the caller's Instance, or null (another Instance's family is "not found"). */
export async function ownedFamily(ctx: QueryCtx, instanceId: string, familyId: Id<"creativeFamilies">) {
  const family = await ctx.db.get(familyId);
  return family && family.instanceId === instanceId ? family : null;
}

/** Like {@link ownedFamily} but throws "Creative Family not found"; for mutations. */
export async function requireOwnedFamily(ctx: QueryCtx, instanceId: string, familyId: Id<"creativeFamilies">) {
  const family = await ownedFamily(ctx, instanceId, familyId);
  if (!family) throw new Error("Creative Family not found");
  return family;
}

/**
 * Up to `limit` Sources still assigned to a family, for the batched merge and
 * delete. Sources are indexed per owner, and an Instance can hold rows of several.
 */
export async function sourcesOfFamily(
  ctx: QueryCtx,
  instanceId: string,
  ownerIds: ReadonlySet<string>,
  familyId: Id<"creativeFamilies">,
  limit: number,
): Promise<Doc<"sources">[]> {
  const found: Doc<"sources">[] = [];
  for (const ownerId of ownerIds) {
    if (found.length >= limit) break;
    found.push(
      ...(await ctx.db
        .query("sources")
        .withIndex("by_instance_owner_creativeFamily_createdAt", (q) =>
          q.eq("instanceId", instanceId).eq("ownerId", ownerId).eq("creativeFamilyId", familyId),
        )
        .take(limit - found.length)),
    );
  }
  return found;
}

/** The Project's families with their capped Source count and three recent Sources. */
export const list = query({
  args: { instanceId: v.string() },
  handler: async (ctx, args) => {
    const ownerId = await readOwnerId(ctx, args.instanceId);
    if (ownerId === null) return [];
    const families = await ctx.db
      .query("creativeFamilies")
      .withIndex("by_instance", (q) => q.eq("instanceId", args.instanceId))
      .take(FAMILY_LIST_CAP);
    return await Promise.all(
      families.map(async (family) => {
        const sources = await familySources(ctx, args.instanceId, ownerId, family._id).take(FAMILY_COUNT_CAP + 1);
        return {
          ...familyView(family),
          sourceCount: Math.min(sources.length, FAMILY_COUNT_CAP),
          sourceCountCapped: sources.length > FAMILY_COUNT_CAP,
          recentSources: await Promise.all(sources.slice(0, RECENT_SOURCES).map((s) => sourceListItem(ctx, s))),
        };
      }),
    );
  },
});

/** One family, or null for a stranger or a family of another Instance. */
export const get = query({
  args: { instanceId: v.string(), familyId: v.id("creativeFamilies") },
  handler: async (ctx, args) => {
    const ownerId = await readOwnerId(ctx, args.instanceId);
    if (ownerId === null) return null;
    const family = await ownedFamily(ctx, args.instanceId, args.familyId);
    if (!family) return null;
    return familyView(family);
  },
});

/** A family's Sources, paginated, with the sorts and filters of All Sources (`source_exploration.ts`). */
export const listSources = query({
  args: {
    instanceId: v.string(),
    familyId: v.id("creativeFamilies"),
    sort: v.optional(sourceSortV),
    ...sourceFilterArgs,
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    const ownerId = await readOwnerId(ctx, args.instanceId);
    if (ownerId === null) return EMPTY_PAGE;
    if (!(await ownedFamily(ctx, args.instanceId, args.familyId))) return EMPTY_PAGE;
    const { paginationOpts, familyId, ...exploration } = args;
    return await exploreSources(ctx, { ...exploration, ownerId, family: { id: familyId } }, paginationOpts);
  },
});

/** The Sources that belong to no family, paginated, with the sorts and filters of All Sources. */
export const listUnclassified = query({
  args: { instanceId: v.string(), sort: v.optional(sourceSortV), ...sourceFilterArgs, paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const ownerId = await readOwnerId(ctx, args.instanceId);
    if (ownerId === null) return EMPTY_PAGE;
    const { paginationOpts, ...exploration } = args;
    return await exploreSources(ctx, { ...exploration, ownerId, family: { id: UNCLASSIFIED } }, paginationOpts);
  },
});

/** Median of a non-empty ascending list. */
function medianOf(sorted: number[]): number {
  const upperMiddle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[upperMiddle]! : (sorted[upperMiddle - 1]! + sorted[upperMiddle]!) / 2;
}

/**
 * A family's statistics, computed at read time (nothing is stored) over its
 * newest Sources, at most STATS_SOURCE_CAP, with a flag when it was cut short.
 * Median and maximum cover only the Sources with views in their Source Performance; a missing metric is
 * unknown (`null`), never zero. Null for a stranger or a family of another Instance.
 */
export const stats = query({
  args: { instanceId: v.string(), familyId: v.id("creativeFamilies") },
  handler: async (ctx, args) => {
    const ownerId = await readOwnerId(ctx, args.instanceId);
    if (ownerId === null) return null;
    if (!(await ownedFamily(ctx, args.instanceId, args.familyId))) return null;
    const fetched = await familySources(ctx, args.instanceId, ownerId, args.familyId).take(STATS_SOURCE_CAP + 1);
    const sources = fetched.slice(0, STATS_SOURCE_CAP);
    const views = sources
      .map((s) => s.performance?.views)
      .filter((n): n is number => n !== undefined)
      .sort((a, b) => a - b);
    return {
      sourceCount: sources.length,
      withViewsCount: views.length,
      medianViews: views.length > 0 ? medianOf(views) : null,
      maxViews: views.length > 0 ? views[views.length - 1]! : null,
      truncated: fetched.length > STATS_SOURCE_CAP,
    };
  },
});
