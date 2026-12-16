import { v } from "convex/values";
import type { AnalyticsAdapterMeta } from "@opengroow/publisher-sdk";
import {
  ageMs,
  combineObservations,
  cycleMeasurement,
  OBSERVATION_TOLERANCE_MS,
  observationAges,
  observationOf,
  type Observation,
} from "@opengroow/protocol/observation";
import type { Doc, Id } from "./_generated/dataModel.js";
import { query, type QueryCtx } from "./_generated/server.js";
import { installedAnalyticsAdapters } from "./analytics_adapters.js";
import { readOwnerId } from "./instance_ownership.js";

// Observation by age of a Strategic Cycle (ADR-108, PRD strategic-cycles §7, issue #425): derived on read from the
// cycle's Missions, their published Publications and the readings `analytics.ts` takes. Nothing is stored: a Late
// publication is a new published Publication of the cycle and reopens its maturity by itself.

/** The most Missions a cycle is read with (its Production targets keep it far below). */
const MAX_MISSIONS = 500;
/** The most Publications per Mission (one per publish target). */
const MAX_PUBLICATIONS = 50;
/** The most Snapshots read per Publication: its scheduled readings and the owner's refreshes. */
const MAX_SNAPSHOTS = 500;

type Ctx = Pick<QueryCtx, "db">;

export type PublicationObservations = {
  publicationId: Id<"publications">;
  missionId: Id<"missions">;
  publishedAt: number;
  /** Day 7; absent when the Observation period is 7 (day 7 is then the mature one). */
  provisional?: Observation;
  mature: Observation;
};

export type CycleObservations = {
  observationDays: number;
  /** Every expected observation reached a terminal state, once the cycle ended. */
  mature: boolean;
  /** Published Publications with a mature observation; `null`: no Publication, no performance data. */
  coverage: { measured: number; published: number } | null;
  publications: PublicationObservations[];
};

/** What a read of a cycle found for one Publication, beyond its observations: what the Strategy Agent's tools describe. */
export type PublicationDetail = PublicationObservations & {
  publication: Doc<"publications">;
  mission: Doc<"missions">;
  /** The adapter rows of its current post, and the readings known at the instant of the read. */
  rows: Doc<"publicationAnalytics">[];
  snapshots: Doc<"performanceSnapshots">[];
};

/** Whether the adapter of a row can take the measure at `ageDays`: nothing measures the channel, or its adapter cannot report at that age, otherwise. */
export function rowSupportsAge(ageDays: number, row: Doc<"publicationAnalytics">, installed: AnalyticsAdapterMeta[]): boolean {
  const adapter = row.adapter === undefined ? undefined : installed.find((a) => a.id === row.adapter);
  return adapter !== undefined && row.state !== "unmeasured" && adapter.earliestDelayMs <= ageMs(ageDays) + OBSERVATION_TOLERANCE_MS;
}

/** The observation at `ageDays` of one adapter row of a Publication's current post. */
export function observationAtRow(
  ageDays: number,
  row: Doc<"publicationAnalytics">,
  snapshots: Doc<"performanceSnapshots">[],
  installed: AnalyticsAdapterMeta[],
  now: number,
): Observation {
  const supported = rowSupportsAge(ageDays, row, installed);
  return observationOf({
    publishedAt: row.publishedAt,
    ageDays,
    supported,
    readings: snapshots.filter((s) => s.adapter === row.adapter).map((s) => s.takenAt),
    // The service's answer counts from when it was given: a later one is not known yet.
    ...(row.state === "post_unknown" && (row.lastMiss?.at ?? row.updatedAt) <= now ? { unavailableAt: row.lastMiss?.at ?? row.updatedAt } : {}),
    now,
  });
}

/** The observation at `ageDays` of one Publication, from each adapter row of its current post. */
function observationAt(
  ageDays: number,
  rows: Doc<"publicationAnalytics">[],
  snapshots: Doc<"performanceSnapshots">[],
  installed: AnalyticsAdapterMeta[],
  now: number,
): Observation {
  // No row: the Mission type declares no `analytics`, or the Publication went through no Publisher.
  return combineObservations(rows.map((row) => observationAtRow(ageDays, row, snapshots, installed, now)));
}

/**
 * The observations of every published Publication of a cycle, its maturity and its Measurement coverage, as of `now`:
 * a Publication made, or a reading taken, after `now` is not known yet (the Strategy Agent reads as of its Run's start).
 */
export async function cycleObservations(ctx: Ctx, cycle: Doc<"strategicCycles">, now: number): Promise<CycleObservations> {
  const { publications, ...rest } = await cycleObservationDetails(ctx, cycle, now);
  return { ...rest, publications: publications.map(({ publication: _p, mission: _m, rows: _r, snapshots: _s, ...observed }) => observed) };
}

/** `cycleObservations` with the records each observation rests on. */
export async function cycleObservationDetails(ctx: Ctx, cycle: Doc<"strategicCycles">, now: number): Promise<Omit<CycleObservations, "publications"> & { publications: PublicationDetail[] }> {
  const { observationDays } = cycle.configuration;
  const ages = observationAges(observationDays);
  const installed = await installedAnalyticsAdapters(ctx);
  const missions = await ctx.db
    .query("missions")
    .withIndex("by_cycle_status", (q) => q.eq("strategicCycleId", cycle._id))
    .take(MAX_MISSIONS);
  const publications: PublicationDetail[] = [];
  for (const mission of missions) {
    const rows = await ctx.db
      .query("publications")
      .withIndex("by_mission", (q) => q.eq("missionId", mission._id))
      .take(MAX_PUBLICATIONS);
    for (const publication of rows) {
      if (publication.status !== "published") continue;
      const postSeries = publication.postSeries ?? 0;
      const analytics = await ctx.db
        .query("publicationAnalytics")
        .withIndex("by_publication_and_series", (q) => q.eq("publicationId", publication._id).eq("postSeries", postSeries))
        .take(MAX_PUBLICATIONS);
      const publishedAt = analytics[0]?.publishedAt ?? publication.publishedAt ?? publication.updatedAt;
      if (publishedAt > now) continue;
      const snapshots = (
        await ctx.db
          .query("performanceSnapshots")
          .withIndex("by_publication", (q) => q.eq("publicationId", publication._id))
          .take(MAX_SNAPSHOTS)
      ).filter((s) => s.postSeries === postSeries && s.takenAt <= now);
      const at = (age: number) => observationAt(age, analytics, snapshots, installed, now);
      publications.push({
        publicationId: publication._id,
        missionId: mission._id,
        publishedAt,
        ...(ages.provisional !== undefined ? { provisional: at(ages.provisional) } : {}),
        mature: at(ages.mature),
        publication,
        mission,
        rows: analytics,
        snapshots,
      });
    }
  }
  publications.sort((a, b) => a.publishedAt - b.publishedAt);
  const ended = cycle.status === "closed" || cycle.status === "cancelled";
  return { observationDays, ...cycleMeasurement({ ended, mature: publications.map((p) => p.mature) }), publications };
}

/** The observations of a cycle for its owner; null for a cycle out of reach. */
export const forCycle = query({
  args: { cycleId: v.id("strategicCycles") },
  handler: async (ctx, args): Promise<CycleObservations | null> => {
    const cycle = await ctx.db.get(args.cycleId);
    if (!cycle || !(await readOwnerId(ctx, cycle.instanceId))) return null;
    // Maturity moves with time: a reactive read is refreshed by the readings the collection records.
    return await cycleObservations(ctx, cycle, Date.now());
  },
});
