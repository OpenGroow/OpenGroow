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

/** The filters every Source list takes: processing status, Source type (the platform) and the Agent that wrote it.
 * A summary search index declares the same fields as its filter fields. */
export const sourceFilterArgs = {
  status: v.optional(sourceStatusV),
  sourceId: v.optional(v.string()),
  templateId: v.optional(v.string()),
};

/** The most rows and bytes one page reads, whatever the client asks. */
export const PAGE_MAX_ROWS_READ = 500;
export const PAGE_MAX_BYTES_READ = 4 * 1024 * 1024;

export type SourceListItem = Omit<Doc<"sources">, "raw" | "rawData"> & { thumbnailUrl: string | null };

/** A Source without its large raw capture fields, with a loadable thumbnail URL. */
export async function sourceListItem(ctx: Pick<QueryCtx, "storage">, source: Doc<"sources">): Promise<SourceListItem> {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { raw, rawData, ...rest } = source;
  const thumbnailUrl = source.thumbnailStorageId ? await ctx.storage.getUrl(source.thumbnailStorageId) : null;
  return { ...rest, thumbnailUrl };
}

type Exploration = {
  instanceId: string;
  ownerId: string;
  sort?: SourceSort;
  status?: Doc<"sources">["status"];
  sourceId?: string;
  templateId?: string;
  /** Only the Sources of this Creative Family; `{ id: undefined }` is the unclassified ones. */
  family?: { id: Id<"creativeFamilies"> | undefined };
};

const PERFORMANCE_INDEXES = {
  views: "by_instance_owner_views",
  engagementRate: "by_instance_owner_engagementRate",
  shareRate: "by_instance_owner_shareRate",
  saveRate: "by_instance_owner_saveRate",
} as const;

/** The Sources an Exploration selects in its sort order: a missing value is the lowest, so it comes last. */
function sorted(ctx: QueryCtx, exploration: Exploration) {
  const { instanceId, ownerId, sort = "collected", family } = exploration;
  const sources = ctx.db.query("sources");
  if (sort !== "collected") {
    return sources.withIndex(PERFORMANCE_INDEXES[sort], (q) => q.eq("instanceId", instanceId).eq("ownerId", ownerId)).order("desc");
  }
  if (family) {
    return sources
      .withIndex("by_instance_owner_creativeFamily_createdAt", (q) =>
        q.eq("instanceId", instanceId).eq("ownerId", ownerId).eq("creativeFamilyId", family.id),
      )
      .order("desc");
  }
  return sources.withIndex("by_instance_owner_createdAt", (q) => q.eq("instanceId", instanceId).eq("ownerId", ownerId)).order("desc");
}

/** One bounded page of the Sources an Exploration selects. */
export async function exploreSources(ctx: QueryCtx, exploration: Exploration, paginationOpts: PaginationOptions) {
  const { status, sourceId, templateId, family } = exploration;
  // The family is in the index only for the collection sort.
  const familyFilter = family && (exploration.sort ?? "collected") !== "collected" ? family : undefined;
  const filtered = sorted(ctx, exploration).filter((q) =>
    q.and(
      status === undefined ? true : q.eq(q.field("status"), status),
      sourceId === undefined ? true : q.eq(q.field("sourceId"), sourceId),
      templateId === undefined ? true : q.eq(q.field("templateId"), templateId),
      familyFilter === undefined ? true : q.eq(q.field("creativeFamilyId"), familyFilter.id),
    ),
  );
  const result = await filtered.paginate({
    ...paginationOpts,
    maximumRowsRead: Math.min(paginationOpts.maximumRowsRead ?? PAGE_MAX_ROWS_READ, PAGE_MAX_ROWS_READ),
    maximumBytesRead: Math.min(paginationOpts.maximumBytesRead ?? PAGE_MAX_BYTES_READ, PAGE_MAX_BYTES_READ),
  });
  return { ...result, page: await Promise.all(result.page.map((source) => sourceListItem(ctx, source))) };
}
