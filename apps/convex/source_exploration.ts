import type { PaginationOptions } from "convex/server";
import { v, type Infer } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel.js";
import type { QueryCtx } from "./_generated/server.js";
import { sourceStatusV } from "./source_schema.js";

// Exploring All Sources (ADR-102): one sort, served by an index scoped by Project and owner, and filters applied on
// the server to that index. A filter can skip most of the rows a page reads, so each page is bounded in rows and bytes
// read: a page may be short, or empty, before the end (`isDone` says when it is).

/** The five sorts, all descending. `collected` (the default) is the collection date. */
export const sourceSortV = v.union(
  v.literal("collected"),
  v.literal("views"),
  v.literal("engagementRate"),
  v.literal("shareRate"),
  v.literal("saveRate"),
);
export type SourceSort = Infer<typeof sourceSortV>;

/** The filters every Source list takes: processing status, Source type (the platform) and the Agent that wrote it,
 * and a search of the marketing summary. The summary search index declares the same fields as its filter fields. */
export const sourceFilterArgs = {
  status: v.optional(sourceStatusV),
  sourceId: v.optional(v.string()),
  templateId: v.optional(v.string()),
  search: v.optional(v.string()),
};

/** The most rows and bytes one page reads, whatever the client asks. */
export const PAGE_MAX_ROWS_READ = 500;
export const PAGE_MAX_BYTES_READ = 4 * 1024 * 1024;

export type SourceListItem = Omit<Doc<"sources">, "raw" | "rawData" | "scoring" | "scoreMissionId"> & { thumbnailUrl: string | null };

/** A Source's thumbnail is a stored file: the URL a page can load, or null. */
export async function thumbnailUrlOf(ctx: Pick<QueryCtx, "storage">, source: Doc<"sources">): Promise<string | null> {
  return source.thumbnailStorageId ? await ctx.storage.getUrl(source.thumbnailStorageId) : null;
}

/** A Source without its large raw capture fields, with a loadable thumbnail URL. */
export async function sourceListItem(ctx: Pick<QueryCtx, "storage">, source: Doc<"sources">): Promise<SourceListItem> {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { raw, rawData, scoring, scoreMissionId, ...rest } = source;
  return { ...rest, thumbnailUrl: await thumbnailUrlOf(ctx, source) };
}

type Exploration = {
  instanceId: string;
  ownerId: string;
  sort?: SourceSort;
  status?: Doc<"sources">["status"];
  sourceId?: string;
  templateId?: string;
  /** Words searched in the marketing summary: the results come by relevance and the sort is ignored. */
  search?: string;
  /** Only the Sources of this Creative Family; `{ id: undefined }` is the unclassified ones. */
  family?: { id: Id<"creativeFamilies"> | undefined };
};

const PERFORMANCE_INDEXES = {
  views: "by_instanceId_ownerId_performance_views",
  engagementRate: "by_instanceId_ownerId_performance_engagementRate",
  shareRate: "by_instanceId_ownerId_performance_shareRate",
  saveRate: "by_instanceId_ownerId_performance_saveRate",
} as const;

/** The Sources of one Creative Family, or the unclassified Sources, newest first. */
export function familySources(ctx: QueryCtx, instanceId: string, ownerId: string, familyId: Id<"creativeFamilies"> | undefined) {
  return ctx.db
    .query("sources")
    .withIndex("by_instance_owner_creativeFamily_createdAt", (q) =>
      q.eq("instanceId", instanceId).eq("ownerId", ownerId).eq("creativeFamilyId", familyId),
    )
    .order("desc");
}

/** The Sources an Exploration selects in its sort order: a missing value is the lowest, so it comes last. */
function sorted(ctx: QueryCtx, exploration: Exploration) {
  const { instanceId, ownerId, sort = "collected", family } = exploration;
  const sources = ctx.db.query("sources");
  if (sort !== "collected") {
    return sources.withIndex(PERFORMANCE_INDEXES[sort], (q) => q.eq("instanceId", instanceId).eq("ownerId", ownerId)).order("desc");
  }
  if (family) return familySources(ctx, instanceId, ownerId, family.id);
  return sources.withIndex("by_instance_owner_createdAt", (q) => q.eq("instanceId", instanceId).eq("ownerId", ownerId)).order("desc");
}

/** The Sources whose summary matches `search`, by relevance, with the filters in the search index. */
function searched(ctx: QueryCtx, exploration: Exploration, search: string) {
  const { instanceId, ownerId, status, sourceId, templateId, family } = exploration;
  return ctx.db.query("sources").withSearchIndex("search_marketing_summary", (q) => {
    let query = q.search("marketing.summary", search).eq("instanceId", instanceId).eq("ownerId", ownerId);
    if (status !== undefined) query = query.eq("status", status);
    if (sourceId !== undefined) query = query.eq("sourceId", sourceId);
    if (templateId !== undefined) query = query.eq("templateId", templateId);
    if (family) query = query.eq("creativeFamilyId", family.id);
    return query;
  });
}

/** One bounded page of the Sources an Exploration selects. */
export async function exploreSources(ctx: QueryCtx, exploration: Exploration, paginationOpts: PaginationOptions) {
  const { status, sourceId, templateId, family } = exploration;
  const search = exploration.search?.trim();
  const boundedPage = {
    ...paginationOpts,
    maximumRowsRead: Math.min(paginationOpts.maximumRowsRead ?? PAGE_MAX_ROWS_READ, PAGE_MAX_ROWS_READ),
    maximumBytesRead: Math.min(paginationOpts.maximumBytesRead ?? PAGE_MAX_BYTES_READ, PAGE_MAX_BYTES_READ),
  };
  if (search) {
    // Convex does not enforce the row/byte bounds on search indexes. A fixed
    // endCursor overrides numItems, so search pages use start cursors only.
    // A stored Source can be up to 1 MiB.
    const result = await searched(ctx, exploration, search).paginate({
      cursor: paginationOpts.cursor,
      numItems: Math.min(paginationOpts.numItems, PAGE_MAX_BYTES_READ / (1024 * 1024)),
    });
    return { ...result, page: await Promise.all(result.page.map((source) => sourceListItem(ctx, source))) };
  }
  // ADR-102 applies optional filters on the selected sort index to keep global order with four performance indexes.
  // The family is already in the index for the collection sort.
  const familyFilter = family && (exploration.sort ?? "collected") !== "collected" ? family : undefined;
  const filtered = sorted(ctx, exploration).filter((q) =>
    q.and(
      status === undefined ? true : q.eq(q.field("status"), status),
      sourceId === undefined ? true : q.eq(q.field("sourceId"), sourceId),
      templateId === undefined ? true : q.eq(q.field("templateId"), templateId),
      familyFilter === undefined ? true : q.eq(q.field("creativeFamilyId"), familyFilter.id),
    ),
  );
  const result = await filtered.paginate(boundedPage);
  return { ...result, page: await Promise.all(result.page.map((source) => sourceListItem(ctx, source))) };
}
