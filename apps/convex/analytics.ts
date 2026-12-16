import { v, type Infer } from "convex/values";
import { collectDelayMs, DEFAULT_COLLECT_DELAYS_MS, type AnalyticsAdapterMeta } from "@opengroow/publisher-sdk";
import type { Doc, Id } from "./_generated/dataModel.js";
import { internalMutation, internalQuery, query, type MutationCtx, type QueryCtx } from "./_generated/server.js";
import { installedAnalyticsAdapters, linkedAdapters } from "./analytics_adapters.js";
import { connectionFor, projectAnalyticsConnection } from "./analytics_connections.js";
import { ownerIdFor, readOwnerId } from "./instance_ownership.js";
import { channelOf, projectPublishers } from "./project_publishers.js";
import { getTemplateRegistry } from "./template_registry.js";
import { analyticsDeclarationFor } from "@opengroow/agent-templates";
import { analyticsMissV } from "./analytics_schema.js";
import { LIST_LIMIT, publishedOf, SCAN_LIMIT } from "./analytics_window.js";
import { hasPublicThumbnail, postFace } from "./analytics_face.js";
import { recipeNames } from "./recipe_current_name.js";
import { OBSERVATION_TOLERANCE_MS, observationAges } from "@opengroow/protocol/observation";
import { markCycleOfReading } from "./strategic_cycle_evaluation.js";

// Performance Snapshots (ADR-078, docs/domain/publishing.md): when a
// Publication becomes `published`, its readings are scheduled and the core
// takes them through the Analytics Adapter. A reading never changes the
// Publication.

/** Reads shared by the items of one query or mutation: each distinct key is read once. */
type Reads = Map<string, Promise<unknown>>;

function once<T>(reads: Reads, key: string, read: () => Promise<T>): Promise<T> {
  let reading = reads.get(key) as Promise<T> | undefined;
  if (!reading) reads.set(key, (reading = read()));
  return reading;
}

/** A reading that found nothing yet, or failed, is asked again after this. */
export const RETRY_AFTER_MS = 60 * 60_000;

const DAY_MS = 24 * 60 * 60_000;

/**
 * The delays (ms after publication, ascending) of a Publication's readings: the Template's, else
 * the adapter's, else the default, plus the `observedDays` a Strategic Cycle requires whatever
 * those are (ADR-108, issue #425). Delays that fall on the same moment once held back by the
 * adapter's earliest delay are one reading.
 */
export function readingDelays(templateDays: number[] | undefined, adapter: AnalyticsAdapterMeta | undefined, observedDays: number[] = []): number[] {
  const earliest = adapter?.earliestDelayMs ?? 0;
  const wanted = templateDays
    ? templateDays.map((days) => days * DAY_MS)
    : adapter?.collect
      ? adapter.collect.map(collectDelayMs)
      : DEFAULT_COLLECT_DELAYS_MS;
  const observed = observedDays.map((days) => days * DAY_MS);
  return [...new Set([...wanted, ...observed].map((delay) => Math.max(delay, earliest)))].sort((a, b) => a - b);
}

/** The ages (days) a Publication of a Strategic Cycle is observed at, whatever its Template declares; none outside a cycle. */
async function cycleObservedDays(ctx: Pick<QueryCtx, "db">, mission: Doc<"missions">): Promise<number[]> {
  if (!mission.strategicCycleId) return [];
  const cycle = await ctx.db.get(mission.strategicCycleId);
  if (!cycle) return [];
  const { provisional, mature } = observationAges(cycle.configuration.observationDays);
  return provisional === undefined ? [mature] : [provisional, mature];
}

/**
 * Called when a Publication becomes `published`: schedules its readings, once.
 * `backfill`: a Publication published before it was measured (or before its Mission type declared
 * `analytics`, in the Template version its Mission was made with): its delays count from when it was published, only the ones still to come are
 * scheduled, so no reading is recorded under a delay it does not stand for.
 */
export async function scheduleReadings(ctx: MutationCtx, publication: Doc<"publications">, options: { backfill?: boolean; reads?: Reads } = {}): Promise<void> {
  const reads = options.reads ?? new Map();
  const resolve = (templateId: string, version?: string) =>
    once(reads, `t:${publication.instanceId}:${templateId}:${version ?? ""}`, () => registry.resolve(publication.instanceId, templateId, version));
  // Only a Mission type that declares `analytics` is measured (ADR-078): none, no reading.
  const mission = await ctx.db.get(publication.missionId);
  if (!mission) return;
  const registry = getTemplateRegistry(ctx);
  const pinned = await resolve(mission.templateId, mission.templateVersion);
  let declaration = analyticsDeclarationFor(pinned?.manifest, mission.type);
  // A Publication made before its Mission type declared `analytics` was made under a version that does not: a backfill
  // asks the Template the Project has now, since only how to measure is at stake, not how the Mission ran.
  if (!declaration && options.backfill && mission.templateVersion !== undefined) {
    declaration = analyticsDeclarationFor((await resolve(mission.templateId))?.manifest, mission.type);
  }
  if (!declaration) return;
  const now = Date.now();
  // The one publication instant (`publications.publishedAt`); a post made again by a retry went out now.
  const recorded = (publication.postSeries ?? 0) === 0 ? publication.publishedAt : undefined;
  const publishedAt = recorded ?? (options.backfill ? publication.updatedAt : now);
  // A confirmation that came late leaves out the delays too old for a reading to still stand for them.
  const earliest = options.backfill ? now : now - OBSERVATION_TOLERANCE_MS;
  const publishers = await once(reads, `p:${publication.instanceId}`, () => projectPublishers(ctx, publication.instanceId));
  const found = channelOf(publishers, publication.target);
  const publisherAdapter = publication.attemptContext?.adapter ?? found?.publisher.adapter;
  // One row per adapter the channel is linked to (ADR-079); none: a single row that reads "analytics unavailable".
  const links = publisherAdapter ? linkedAdapters(await once(reads, "installed", () => installedAnalyticsAdapters(ctx)), publisherAdapter, found?.channel.analyticsAdapter) : [];
  const postSeries = publication.postSeries ?? 0;
  const rows = await ctx.db
    .query("publicationAnalytics")
    .withIndex("by_publication", (q) => q.eq("publicationId", publication._id))
    .collect();
  // A retry that created a new post: the old post is no longer measured, its Snapshots stay.
  for (const row of rows) if (row.postSeries !== postSeries && !row.done) await ctx.db.patch(row._id, { done: true, updatedAt: Date.now() });
  if (!publisherAdapter) return;
  const current = rows.filter((row) => row.postSeries === postSeries);
  const observedDays = await cycleObservedDays(ctx, mission);
  const wanted = links.length > 0 ? links.map((l) => l.adapter) : [undefined];
  for (const adapter of wanted) {
    if (current.some((row) => row.adapter === adapter?.id)) continue;
    const all = readingDelays(declaration.collect, adapter, observedDays);
    const delays = all.filter((delay) => publishedAt + delay > earliest);
    // Nothing left to schedule: the post is old enough that only a refresh reads it.
    const finished = delays.length === 0;
    await ctx.db.insert("publicationAnalytics", {
      publicationId: publication._id,
      postSeries,
      instanceId: publication.instanceId,
      ...(adapter ? { adapter: adapter.id } : {}),
      publisherAdapter,
      publishedAt,
      delays,
      taken: 0,
      state: finished ? "no_data" : "waiting",
      nextAt: publishedAt + (delays[0] ?? 0),
      done: finished,
      updatedAt: now,
    });
  }
}

/** Gives the Publications of a Project that were published before they were measured the rows of their readings. */
export const backfill = internalMutation({
  args: { instanceId: v.string() },
  handler: async (ctx, args) => {
    await ownerIdFor(ctx, args.instanceId);
    const published = await publishedOf(ctx, args.instanceId);
    const reads: Reads = new Map();
    for (const publication of published) await scheduleReadings(ctx, publication, { backfill: true, reads });
  },
});

/** Snapshots oldest first, as the pages read them. */
function snapshotView(rows: Doc<"performanceSnapshots">[]) {
  return [...rows]
    .sort((a, b) => a.takenAt - b.takenAt)
    .map((s) => ({ ...(s.adapter ? { adapter: s.adapter } : {}), postSeries: s.postSeries, delayMs: s.delayMs, takenAt: s.takenAt, metrics: s.metrics, source: s.source }));
}

/** The readings of a Publication: the state of its current post's series, why, when the next one is due, and all its Snapshots (oldest first, each with its `postSeries`). */
export const forPublication = query({
  args: { publicationId: v.id("publications") },
  handler: async (ctx, args) => {
    const publication = await ctx.db.get(args.publicationId);
    if (!publication || !(await readOwnerId(ctx, publication.instanceId))) return null;
    // Several adapters make several rows: the page shows the first. Snapshots of every adapter are returned, each with its `adapter`.
    const [row] = await ctx.db
      .query("publicationAnalytics")
      .withIndex("by_publication_and_series", (q) => q.eq("publicationId", args.publicationId).eq("postSeries", publication.postSeries ?? 0))
      .take(1);
    const snapshots = await ctx.db
      .query("performanceSnapshots")
      .withIndex("by_publication", (q) => q.eq("publicationId", args.publicationId))
      .collect();
    return {
      state: row?.state ?? ("unmeasured" as const),
      ...(row?.reason ? { reason: row.reason } : {}),
      ...(row && !row.done ? { nextAt: row.nextAt } : {}),
      snapshots: snapshotView(snapshots),
    };
  },
});

const missionLabel = (mission: Doc<"missions">) => mission.name ?? mission.summary ?? (mission.number !== undefined ? `Mission #${mission.number}` : "Mission");

/**
 * The Analytics Adapters of a Project, the first activated first: those its channels are linked to
 * and those it is connected to. An adapter is activated by the connection the Project made to it,
 * else by the Publisher it comes with.
 */
async function activatedAdapters(ctx: Pick<QueryCtx, "db">, instanceId: string, installed: AnalyticsAdapterMeta[], publishers: Doc<"publishers">[]) {
  const activatedAt = new Map<string, { at: number; adapter: AnalyticsAdapterMeta }>();
  const reads: Reads = new Map();
  const connectionOf = (adapter: string) => once(reads, adapter, () => projectAnalyticsConnection(ctx, instanceId, adapter));
  for (const publisher of publishers) {
    for (const target of publisher.targets) {
      for (const { adapter } of linkedAdapters(installed, publisher.adapter, target.analyticsAdapter)) {
        const connection = await connectionOf(adapter.id);
        const at = connection?._creationTime ?? publisher._creationTime;
        const known = activatedAt.get(adapter.id);
        if (!known || at < known.at) activatedAt.set(adapter.id, { at, adapter });
      }
    }
  }
  // An adapter the Project is connected to is activated too, whether or not a channel is linked to it yet.
  for (const adapter of installed) {
    const connection = await connectionOf(adapter.id);
    const known = activatedAt.get(adapter.id);
    if (connection && (!known || connection._creationTime < known.at)) activatedAt.set(adapter.id, { at: connection._creationTime, adapter });
  }
  return [...activatedAt.values()].sort((a, b) => a.at - b.at || a.adapter.id.localeCompare(b.adapter.id)).map((x) => x.adapter);
}

/**
 * The Analytics page's rows: a Project's published Publications with their
 * platform, channel, Mission, Source of origin, the adapter's ranking metric
 * and their readings. Only the Publications whose channel is linked to the
 * chosen adapter (by default the first activated) are listed, with the
 * Snapshots that adapter took: numbers of two adapters are never mixed.
 * Never a per-Mission total: each row is one Publication (ADR-078).
 */
export const listForProject = query({
  args: {
    instanceId: v.string(),
    adapter: v.optional(v.string()),
    // Drill-down from a recipe group (ADR-084): only the Publications attributed to it, by their Mission's
    // Recipe Snapshot. An unattributed Publication is in no recipe.
    recipeId: v.optional(v.string()),
    // The period, by publication date.
    from: v.optional(v.number()),
    to: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (!(await readOwnerId(ctx, args.instanceId))) return [];
    const narrowed = args.recipeId !== undefined || args.from !== undefined || args.to !== undefined;
    // A narrowed list reads as far as the summaries do, so a group's Publications are all reachable.
    const publications = await publishedOf(ctx, args.instanceId, narrowed ? SCAN_LIMIT : LIST_LIMIT);
    const publishers = await projectPublishers(ctx, args.instanceId);
    const adapters = await installedAnalyticsAdapters(ctx);
    const chosen = args.adapter ?? (await activatedAdapters(ctx, args.instanceId, adapters, publishers))[0]?.id;
    const recipeNameOf = recipeNames(ctx, args.instanceId);
    // The reads of one Publication do not depend on another's: they run together.
    const rows = await Promise.all(
      publications.map(async (publication) => {
      const mission = await ctx.db.get(publication.missionId);
      if (!mission) return null;
      const snapshot = mission.recipeSnapshot;
      if (args.recipeId !== undefined && snapshot?.recipeId !== args.recipeId) return null;
      const found = channelOf(publishers, publication.target);
      const links = found ? linkedAdapters(adapters, found.publisher.adapter, found.channel.analyticsAdapter) : [];
      const series = publication.postSeries ?? 0;
      const seriesRows = await ctx.db
        .query("publicationAnalytics")
        .withIndex("by_publication_and_series", (q) => q.eq("publicationId", publication._id).eq("postSeries", series))
        .collect();
      const row = seriesRows.find((r) => chosen === undefined || r.adapter === chosen);
      // A channel with no Analytics Adapter is not measured: nothing to show for it.
      if (!row || row.state === "unmeasured") return null;
      if ((args.from !== undefined && row.publishedAt < args.from) || (args.to !== undefined && row.publishedAt > args.to)) return null;
      if (chosen !== undefined && !links.some((l) => l.adapter.id === chosen)) return null;
      const snapshots = (
        await ctx.db
          .query("performanceSnapshots")
          .withIndex("by_publication", (q) => q.eq("publicationId", publication._id))
          .collect()
      ).filter((s) => chosen === undefined || s.adapter === chosen);
      // The adapter declares what ranks its posts (ADR-079).
      const linked = links.find((l) => l.adapter.id === chosen)?.adapter ?? links[0]?.adapter;
      const primaryMetric = linked?.primary;
      const platform = found?.channel.channelService ?? publication.target.split(":")[0];
      const face = postFace(mission, platform);
      // An article's page gives its image when the Publishable has none, or only a local one (a cover served by the
      // MCP on this machine, which nobody else can load).
      const pageImage = hasPublicThumbnail(face)
        ? undefined
        : (await ctx.db.query("pageThumbnails").withIndex("by_publication", (q) => q.eq("publicationId", publication._id)).first())?.url;
      return {
        ...face,
        ...(pageImage ? { thumbnailUrl: pageImage } : {}),
        publishedAt: row.publishedAt,
        // Absent: Unattributed. The recipe id and version are those of the Mission's snapshot, not the live recipe; the
        // name is the recipe's current one while it exists (issue #395).
        ...(snapshot ? { attribution: { recipeId: snapshot.recipeId as string, recipeName: await recipeNameOf(snapshot), version: snapshot.version } } : {}),
        publicationId: publication._id,
        missionId: mission._id,
        missionName: missionLabel(mission),
        missionType: mission.type,
        target: publication.target,
        platform,
        ...(found?.channel.channelName ? { channelName: found.channel.channelName } : {}),
        ...(found?.channel.channelProfile ? { channelProfile: found.channel.channelProfile } : {}),
        ...(found ? { publisherAdapter: found.publisher.adapter } : {}),
        ...(publication.externalUrl ? { externalUrl: publication.externalUrl } : {}),
        ...(primaryMetric ? { primaryMetric } : {}),
        state: row.state,
        ...(row.reason ? { reason: row.reason } : {}),
        ...(!row.done ? { nextAt: row.nextAt } : {}),
        snapshots: snapshotView(snapshots),
      };
      }),
    );
    return rows.filter((r) => r !== null).slice(0, LIST_LIMIT);
  },
});

/**
 * The published Publications that are not measured because their channel is linked to no Analytics
 * Adapter: the Analytics page lists them as "analytics unavailable" (ADR-078), not as "no data yet".
 */
export const unavailableForProject = query({
  args: { instanceId: v.string() },
  handler: async (ctx, args) => {
    if (!(await readOwnerId(ctx, args.instanceId))) return [];
    const publications = await publishedOf(ctx, args.instanceId);
    const publishers = await projectPublishers(ctx, args.instanceId);
    const adapters = await installedAnalyticsAdapters(ctx);
    const rows = [];
    for (const publication of publications) {
      const found = channelOf(publishers, publication.target);
      // A channel linked since the reading was scheduled is no longer unavailable.
      if (found && linkedAdapters(adapters, found.publisher.adapter, found.channel.analyticsAdapter).length > 0) continue;
      const analytics = await ctx.db
        .query("publicationAnalytics")
        .withIndex("by_publication_and_series", (q) => q.eq("publicationId", publication._id).eq("postSeries", publication.postSeries ?? 0))
        .first();
      if (analytics?.state !== "unmeasured") continue;
      const mission = await ctx.db.get(publication.missionId);
      if (!mission) continue;
      const platform = found?.channel.channelService ?? publication.target.split(":")[0];
      rows.push({
        publicationId: publication._id,
        missionName: missionLabel(mission),
        platform,
        ...(found?.channel.channelName ? { channelName: found.channel.channelName } : {}),
        publishedAt: analytics.publishedAt,
        ...(analytics.reason ? { reason: analytics.reason } : {}),
      });
    }
    return rows;
  },
});

/**
 * What the Analytics page builds its picker, columns, tiles and ranking from (ADR-079): the
 * Analytics Adapters the Project's channels are linked to, the first activated first, each with
 * the metrics and ranking metric it declares.
 */
export const adaptersForProject = query({
  args: { instanceId: v.string() },
  handler: async (ctx, args) => {
    if (!(await readOwnerId(ctx, args.instanceId))) return [];
    const installed = await installedAnalyticsAdapters(ctx);
    const activated = await activatedAdapters(ctx, args.instanceId, installed, await projectPublishers(ctx, args.instanceId));
    return activated.map((a) => ({ adapter: a.id, name: a.name, ...(a.icon ? { icon: a.icon } : {}), metrics: a.metrics, primary: a.primary }));
  },
});

/** Names listed in an empty-state sentence: never more than this many. */
const REASON_NAMES_CAP = 3;

const capped = (names: Iterable<string>) => [...new Set(names)].slice(0, REASON_NAMES_CAP);

/**
 * Why the Analytics page has nothing to list for an adapter, the dominant reason first: the Mission
 * types of the published posts do not declare `analytics` (`not_opted_in`), their channels are not
 * linked to the adapter (`not_linked`), their first reading is still to come (`waiting`), else `none`.
 * Built from the names the declarations carry, never from a specific adapter or Template.
 */
export const emptyReason = query({
  args: { instanceId: v.string(), adapter: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const none = { reason: "none" as const };
    if (!(await readOwnerId(ctx, args.instanceId))) return none;
    const publications = await publishedOf(ctx, args.instanceId);
    const publishers = await projectPublishers(ctx, args.instanceId);
    const adapters = await installedAnalyticsAdapters(ctx);
    const chosenId = args.adapter ?? (await activatedAdapters(ctx, args.instanceId, adapters, publishers))[0]?.id;
    const chosen = adapters.find((a) => a.id === chosenId);
    const registry = getTemplateRegistry(ctx);
    const reads: Reads = new Map();
    const resolve = (publication: Doc<"publications">, templateId: string, version?: string) =>
      once(reads, `t:${templateId}:${version ?? ""}`, () => registry.resolve(publication.instanceId, templateId, version));
    const missionTypes = new Set<string>();
    const templates = new Set<string>();
    const unlinkedChannels = new Set<string>();
    let waiting = 0;
    let nextAt: number | undefined;
    for (const publication of publications) {
      const mission = await ctx.db.get(publication.missionId);
      if (!mission) continue;
      // The Mission's pinned Template version, then the Project's current one, as the backfill resolves it.
      const pinned = (await resolve(publication, mission.templateId, mission.templateVersion))?.manifest;
      let manifest = pinned;
      let declaration = analyticsDeclarationFor(pinned, mission.type);
      if (!declaration && mission.templateVersion !== undefined) {
        manifest = (await resolve(publication, mission.templateId))?.manifest;
        declaration = analyticsDeclarationFor(manifest, mission.type);
      }
      if (!declaration) {
        missionTypes.add(manifest?.missionTypes?.find((t) => t.type === mission.type)?.label ?? mission.type);
        templates.add(manifest?.name ?? mission.templateId);
        continue;
      }
      const found = channelOf(publishers, publication.target);
      const links = found ? linkedAdapters(adapters, found.publisher.adapter, found.channel.analyticsAdapter) : [];
      if (!chosenId || !links.some((l) => l.adapter.id === chosenId)) {
        unlinkedChannels.add(found?.channel.channelName ?? publication.target);
        continue;
      }
      const row = await ctx.db
        .query("publicationAnalytics")
        .withIndex("by_publication_and_series", (q) => q.eq("publicationId", publication._id).eq("postSeries", publication.postSeries ?? 0))
        .collect()
        .then((rows) => rows.find((r) => r.adapter === chosenId));
      if (row && row.state === "waiting" && !row.done) {
        waiting += 1;
        nextAt = nextAt === undefined ? row.nextAt : Math.min(nextAt, row.nextAt);
      }
    }
    if (missionTypes.size > 0) return { reason: "not_opted_in" as const, missionTypes: capped(missionTypes), templates: capped(templates) };
    if (unlinkedChannels.size > 0) return { reason: "not_linked" as const, channels: capped(unlinkedChannels), adapterName: chosen?.name ?? chosenId ?? "an analytics provider" };
    if (waiting > 0 && nextAt !== undefined) return { reason: "waiting" as const, count: waiting, nextAt };
    return none;
  },
});

async function insertSnapshot(
  ctx: MutationCtx,
  row: Doc<"publicationAnalytics">,
  snapshot: { delayMs: number; takenAt: number; metrics: Record<string, number>; source: "adapter" | "refresh" },
) {
  await ctx.db.insert("performanceSnapshots", {
    publicationId: row.publicationId,
    postSeries: row.postSeries,
    instanceId: row.instanceId,
    ...snapshot,
    ...(row.adapter ? { adapter: row.adapter } : {}),
  });
  // A reading written may make its cycle's observations final (ADR-109).
  await markCycleOfReading(ctx, row.publicationId, snapshot.takenAt);
}

type ReadingRow = Doc<"publicationAnalytics">;

/** What an adapter needs to take the reading of one Publication (its channel's adapter and connection). */
async function readingItem(ctx: Pick<QueryCtx, "db">, row: ReadingRow, adapters: Awaited<ReturnType<typeof installedAnalyticsAdapters>>, delayMs: number, reads: Reads) {
  const publication = await ctx.db.get(row.publicationId);
  if (!publication) return null;
  // The adapter is the one the channel is linked to now (ADR-078): none reads "analytics unavailable".
  const found = channelOf(await once(reads, `p:${row.instanceId}`, () => projectPublishers(ctx, row.instanceId)), publication.target);
  const links = found ? linkedAdapters(adapters, found.publisher.adapter, found.channel.analyticsAdapter) : [];
  const link = links.find((l) => l.adapter.id === row.adapter) ?? null;
  // The Project's own connection to the adapter, else (for the adapter of the Publisher's own service) the Publisher's.
  const publisher = found && link?.adapter.publisher === found.publisher.adapter ? found.publisher : undefined;
  const connection = link ? connectionFor(await once(reads, `c:${row.instanceId}:${link.adapter.id}`, () => projectAnalyticsConnection(ctx, row.instanceId, link.adapter.id)), publisher) : undefined;
  return {
    id: row._id,
    analyticsAdapter: link?.adapter.id ?? null,
    declaredMetrics: link?.adapter.metrics ?? [],
    publishedAt: row.publishedAt,
    delayMs,
    externalId: publication.externalId,
    externalUrl: publication.externalUrl,
    ...(connection ? { connection } : {}),
  };
}

/** Readings due now, with what the adapter needs to take them. */
export const due = internalQuery({
  args: { now: v.number() },
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query("publicationAnalytics")
      .withIndex("by_done_and_next", (q) => q.eq("done", false).lte("nextAt", args.now))
      .take(100);
    const adapters = await installedAnalyticsAdapters(ctx);
    const out = [];
    const reads: Reads = new Map();
    for (const row of rows) {
      const item = await readingItem(ctx, row, adapters, row.delays[row.taken], reads);
      if (item) out.push(item);
    }
    return out;
  },
});

/** The most posts a refresh reads. */
const REFRESH_LIMIT = 100;

/**
 * Every measured post of a Project, to read again now: what "Refresh" on the Analytics page takes,
 * whatever their schedule. Only the adapter's own earliest delay holds a reading back (`delayMs` 0).
 */
export const forRefresh = internalQuery({
  args: { instanceId: v.string() },
  handler: async (ctx, args) => {
    await ownerIdFor(ctx, args.instanceId);
    const rows = await ctx.db
      .query("publicationAnalytics")
      .withIndex("by_instance", (q) => q.eq("instanceId", args.instanceId))
      .order("desc")
      .take(REFRESH_LIMIT);
    const adapters = await installedAnalyticsAdapters(ctx);
    const out = [];
    const reads: Reads = new Map();
    for (const row of rows) {
      // The post of the Publication's current series, and not one whose post the service does not know.
      const publication = await ctx.db.get(row.publicationId);
      if (!publication || (publication.postSeries ?? 0) !== row.postSeries || row.state === "post_unknown") continue;
      const item = await readingItem(ctx, row, adapters, 0, reads);
      if (item) out.push(item);
    }
    return out;
  },
});

/** Records readings the owner asked for: Snapshots outside the schedule, which they never advance. A miss only dates the try. */
export const recordRefreshed = internalMutation({
  args: {
    readings: v.array(v.object({ id: v.id("publicationAnalytics"), metrics: v.record(v.string(), v.number()) })),
    misses: v.array(v.object({ id: v.id("publicationAnalytics"), kind: analyticsMissV })),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    for (const { id, kind } of args.misses) {
      const row = await ctx.db.get(id);
      if (!row) continue;
      // The service answered that it no longer knows the post: as for a scheduled reading, it is never read again
      // and its observation is decided (ADR-109).
      const gone = kind === "post_unknown";
      await ctx.db.patch(id, { lastMiss: { at: now, kind }, ...(gone ? { state: "post_unknown" as const, done: true, updatedAt: now } : {}) });
      if (gone) await markCycleOfReading(ctx, row.publicationId, now);
    }
    for (const { id, metrics } of args.readings) {
      const row = await ctx.db.get(id);
      if (!row) continue;
      await insertSnapshot(ctx, row, { delayMs: now - row.publishedAt, takenAt: now, metrics, source: "refresh" });
      // A post the service now answers for is no longer failing or empty; its schedule resumes.
      if (row.state === "failed" || row.state === "no_data") {
        await ctx.db.patch(row._id, {
          state: row.done ? "complete" : "waiting",
          reason: undefined,
          nextAt: Math.max(now, row.publishedAt + (row.delays[row.taken] ?? 0)),
          updatedAt: now,
        });
      }
    }
  },
});

export const outcomeV = v.union(
  v.object({ kind: v.literal("taken"), metrics: v.record(v.string(), v.number()) }),
  v.object({ kind: v.literal("no_data") }),
  v.object({ kind: v.literal("failed"), error: v.string() }),
  v.object({ kind: v.literal("post_unknown"), reason: v.string() }),
  // Not due yet (the adapter reports later than the Template asked) or its key is missing: no reading tried.
  v.object({ kind: v.literal("postponed"), nextAt: v.number() }),
  // Nothing measures this channel (yet): kept and asked again, so linking an adapter later resumes the readings.
  v.object({ kind: v.literal("unmeasured"), reason: v.optional(v.string()) }),
);

type Outcome = Infer<typeof outcomeV>;

async function applyOutcome(ctx: MutationCtx, id: Id<"publicationAnalytics">, outcome: Outcome): Promise<void> {
  const row = await ctx.db.get(id);
  if (!row || row.done) return;
  const now = Date.now();
  switch (outcome.kind) {
    case "taken": {
      await insertSnapshot(ctx, row, { delayMs: row.delays[row.taken], takenAt: now, metrics: outcome.metrics, source: "adapter" });
      const taken = row.taken + 1;
      const complete = taken >= row.delays.length;
      await ctx.db.patch(row._id, {
        taken,
        state: complete ? "complete" : "waiting",
        reason: undefined,
        done: complete,
        nextAt: complete ? row.nextAt : row.publishedAt + row.delays[taken],
        updatedAt: now,
      });
      return;
    }
    case "no_data":
      await ctx.db.patch(row._id, { state: "no_data", reason: undefined, nextAt: now + RETRY_AFTER_MS, updatedAt: now, lastMiss: { at: now, kind: outcome.kind } });
      return;
    case "failed":
      await ctx.db.patch(row._id, { state: "failed", reason: outcome.error, nextAt: now + RETRY_AFTER_MS, updatedAt: now, lastMiss: { at: now, kind: outcome.kind } });
      return;
    case "post_unknown":
      await ctx.db.patch(row._id, { state: "post_unknown", reason: outcome.reason, done: true, updatedAt: now, lastMiss: { at: now, kind: outcome.kind } });
      await markCycleOfReading(ctx, row.publicationId, now);
      return;
    case "postponed":
      await ctx.db.patch(row._id, { nextAt: outcome.nextAt, updatedAt: now });
      return;
    case "unmeasured":
      await ctx.db.patch(row._id, { state: "unmeasured", reason: outcome.reason, nextAt: now + RETRY_AFTER_MS, updatedAt: now });
      return;
  }
}

/** Records the outcomes of the readings tried in one tick. Never touches a Publication. */
export const recordMany = internalMutation({
  args: { outcomes: v.array(v.object({ id: v.id("publicationAnalytics"), outcome: outcomeV })) },
  handler: async (ctx, args) => {
    for (const { id, outcome } of args.outcomes) await applyOutcome(ctx, id, outcome);
  },
});
