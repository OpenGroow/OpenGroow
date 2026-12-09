import type { AnalyticsAdapterMeta } from "@opengroow/publisher-sdk";
import { analysisDaysOf } from "@opengroow/protocol/strategic-review-period";
import type { Doc } from "./_generated/dataModel.js";
import type { QueryCtx } from "./_generated/server.js";
import { installedAnalyticsAdapters, linkedAdapters } from "./analytics_adapters.js";
import { connectionFor, projectAnalyticsConnection } from "./analytics_connections.js";
import { publishedOf, SCAN_LIMIT } from "./analytics_window.js";
import { chosenJobOf } from "./marketing_loop_jobs.js";
import { channelOf, type ProjectPublisher } from "./project_publishers.js";

// What Feedback coverage is derived from (ADR-097, PRD marketing-loop-v1 §7, issue #362), read once per view and bounded
// as ADR-084 does:
// the newest SCAN_LIMIT published Publications, reading schedules and Performance Snapshots of the Project.

const DAY_MS = 24 * 3_600_000;

export type ChannelReaders = {
  /** The Analytics Adapters the channel is linked to and connected to. */
  connected: AnalyticsAdapterMeta[];
  /** The channel's first link: what a reading made before several links belongs to. */
  firstLink?: string;
};

export type FeedbackPublication = {
  target: string;
  mission: Doc<"missions">;
  publishedAt: number;
  /** The reading schedules of its current post. */
  rows: Doc<"publicationAnalytics">[];
  snapshots: Doc<"performanceSnapshots">[];
};

export type Feedback = {
  now: number;
  /** The analysis period of the chosen Strategic Review. */
  days: number;
  from: number;
  /** A read stopped at its limit inside the period: the coverage may miss readings. */
  partial: boolean;
  rows: Doc<"publicationAnalytics">[];
  /** The Publications to the loop's channels. */
  publications: FeedbackPublication[];
  readersOf: (target: string) => ChannelReaders;
};

/** Who can read a channel, as the collection resolves it (`analytics.readingItem`). */
async function readersOfChannel(ctx: QueryCtx, instanceId: string, publishers: readonly ProjectPublisher[], installed: AnalyticsAdapterMeta[], target: string): Promise<ChannelReaders> {
  const found = channelOf(publishers, target);
  if (!found) return { connected: [] };
  const links = linkedAdapters(installed, found.publisher.adapter, found.channel.analyticsAdapter);
  const connected: AnalyticsAdapterMeta[] = [];
  for (const { adapter } of links) {
    const own = await projectAnalyticsConnection(ctx, instanceId, adapter.id);
    if (connectionFor(own, adapter.publisher === found.publisher.adapter ? found.publisher : undefined)) connected.push(adapter);
  }
  return { connected, firstLink: links[0]?.adapter.id };
}

const groupByPublication = <T extends { publicationId: string }>(items: readonly T[]) => {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(item.publicationId, [...(groups.get(item.publicationId) ?? []), item]);
  return groups;
};

export async function readFeedback(
  ctx: QueryCtx,
  { instanceId, publishers, channels, now }: { instanceId: string; publishers: readonly ProjectPublisher[]; channels: readonly string[]; now: number },
): Promise<Feedback> {
  const [review, installed, published, rows, snapshots] = await Promise.all([
    chosenJobOf(ctx, instanceId, "strategic_review"),
    installedAnalyticsAdapters(ctx),
    publishedOf(ctx, instanceId, SCAN_LIMIT),
    ctx.db.query("publicationAnalytics").withIndex("by_instance", (q) => q.eq("instanceId", instanceId)).order("desc").take(SCAN_LIMIT),
    ctx.db.query("performanceSnapshots").withIndex("by_instance_and_takenAt", (q) => q.eq("instanceId", instanceId)).order("desc").take(SCAN_LIMIT),
  ]);
  const days = analysisDaysOf(review?.config);
  const from = now - days * DAY_MS;
  const cut = (read: readonly unknown[], oldest: number | undefined) => read.length >= SCAN_LIMIT && oldest !== undefined && oldest >= from;

  const readers = new Map<string, ChannelReaders>();
  for (const target of channels) readers.set(target, await readersOfChannel(ctx, instanceId, publishers, installed, target));

  const rowsOf = groupByPublication(rows);
  const snapshotsOf = groupByPublication(snapshots);
  const publications: FeedbackPublication[] = [];
  for (const publication of published) {
    if (!readers.has(publication.target)) continue;
    const mission = await ctx.db.get(publication.missionId);
    if (!mission) continue;
    const current = (rowsOf.get(publication._id) ?? []).filter((row) => row.postSeries === (publication.postSeries ?? 0));
    publications.push({
      target: publication.target,
      mission,
      publishedAt: current[0]?.publishedAt ?? publication.updatedAt,
      rows: current,
      snapshots: snapshotsOf.get(publication._id) ?? [],
    });
  }
  return {
    now,
    days,
    from,
    partial: cut(published, published.at(-1)?._creationTime) || cut(rows, rows.at(-1)?._creationTime) || cut(snapshots, snapshots.at(-1)?.takenAt),
    rows,
    publications,
    readersOf: (target) => readers.get(target) ?? { connected: [] },
  };
}
