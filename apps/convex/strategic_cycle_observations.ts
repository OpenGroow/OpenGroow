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

/** The observation at `ageDays` of one adapter row of a Publication's current post. */
export function observationAtRow(
  ageDays: number,
  row: Doc<"publicationAnalytics">,
  snapshots: Doc<"performanceSnapshots">[],
  installed: AnalyticsAdapterMeta[],
  now: number,
): Observation {
  const adapter = row.adapter === undefined ? undefined : installed.find((a) => a.id === row.adapter);
  // Nothing measures the channel, or its adapter cannot report at that age.
  const supported = adapter !== undefined && row.state !== "unmeasured" && adapter.earliestDelayMs <= ageMs(ageDays) + OBSERVATION_TOLERANCE_MS;
  return observationOf({
    publishedAt: row.publishedAt,
    ageDays,
    supported,
    readings: snapshots.filter((s) => s.adapter === row.adapter).map((s) => s.takenAt),
    ...(row.state === "post_unknown" ? { unavailableAt: row.lastMiss?.at ?? row.updatedAt } : {}),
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

/** A published Publication of a cycle, with the readings of its current post series. */
export type CyclePublication = {
  publication: Doc<"publications">;
  mission: Doc<"missions">;
  /** One row per Analytics Adapter measuring the post. */
  analytics: Doc<"publicationAnalytics">[];
  snapshots: Doc<"performanceSnapshots">[];
  publishedAt: number;
};

/** Every published Publication of a cycle's Missions, oldest first, with its readings. */
export async function cyclePublications(ctx: Ctx, cycle: Doc<"strategicCycles">): Promise<CyclePublication[]> {
  const missions = await ctx.db
    .query("missions")
    .withIndex("by_cycle_status", (q) => q.eq("strategicCycleId", cycle._id))
    .take(MAX_MISSIONS);
  const found: CyclePublication[] = [];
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
      const snapshots = (
        await ctx.db
          .query("performanceSnapshots")
          .withIndex("by_publication", (q) => q.eq("publicationId", publication._id))
          .take(MAX_SNAPSHOTS)
      ).filter((s) => s.postSeries === postSeries);
      found.push({ publication, mission, analytics, snapshots, publishedAt: analytics[0]?.publishedAt ?? publication.updatedAt });
    }
  }
  return found.sort((a, b) => a.publishedAt - b.publishedAt);
}

/** The observations of every published Publication of a cycle, its maturity and its Measurement coverage, as of `now`. */
export async function cycleObservations(ctx: Ctx, cycle: Doc<"strategicCycles">, now: number): Promise<CycleObservations> {
  const { observationDays } = cycle.configuration;
  const ages = observationAges(observationDays);
  const installed = await installedAnalyticsAdapters(ctx);
  const publications: PublicationObservations[] = [];
  for (const found of await cyclePublications(ctx, cycle)) {
    const at = (age: number) => observationAt(age, found.analytics, found.snapshots, installed, now);
    publications.push({
      publicationId: found.publication._id,
      missionId: found.mission._id,
      publishedAt: found.publishedAt,
      ...(ages.provisional !== undefined ? { provisional: at(ages.provisional) } : {}),
      mature: at(ages.mature),
    });
  }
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
