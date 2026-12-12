import { v } from "convex/values";
import type { AnalyticsAdapterMeta } from "@opengroow/publisher-sdk";
import { compareCycles, seriesKey, type Maturity, type Series } from "@opengroow/protocol/cycle-comparison";
import { combineObservations, cycleMeasurement, observationAges, PROVISIONAL_AGE_DAYS } from "@opengroow/protocol/observation";
import type { Doc, Id } from "./_generated/dataModel.js";
import { query, type QueryCtx } from "./_generated/server.js";
import { installedAnalyticsAdapters } from "./analytics_adapters.js";
import { ownerIdsFor } from "./instance_ownership.js";
import { cyclePublications, observationAtRow, type CyclePublication } from "./strategic_cycle_observations.js";
import { cycleExecution, type Funnel } from "./strategic_cycle_history.js";

// Performance, trends and comparison of Strategic Cycles (ADR-108, PRD strategic-cycles §9, issue #427). All derived
// on read from the cycle's published Publications and their readings: nothing is stored. A figure is the first
// successful reading within the observation window at an age; a missing one is missing, never zero. Figures are per
// adapter, channel and Recipe: a metric is never summed across channels, adapters or Recipes.

/** The most cycles a Project's history is scanned for trends, newest first. */
const SCANNED_CYCLES = 24;
/** The most points of a trend. */
const TREND_POINTS = 12;
/** The most cycles compared at once. */
const MAX_COMPARED = 6;

type MetricFigure = {
  /** Publications of the group read at this age with this metric. */
  measured: number;
  /** Summed within the group, for a counter only; absent for a level and across different Configuration series. */
  total?: number;
  /** Average per measured Publication: the normalised figure. */
  average: number;
};

export type PerformanceGroup = {
  adapter: string;
  channel: string;
  recipe: { id: Id<"productionRecipes">; name: string } | null;
  /** Published Publications measured by this adapter on this channel for this Recipe. */
  published: number;
  /** Of them, those with an observation at this age. */
  measured: number;
  metrics: Record<string, MetricFigure>;
};

export type PerformanceAge = { ageDays: number; label: Maturity; groups: PerformanceGroup[] };

type AdapterMetrics = { id: string; name: string; metrics: Array<Pick<AnalyticsAdapterMeta["metrics"][number], "key" | "label" | "type" | "format">> };

export type CyclePerformance = {
  cycleId: Id<"strategicCycles">;
  number: number;
  status: string;
  series: Series;
  mature: boolean;
  /** Published Publications with a mature observation; null when none was published. */
  coverage: { measured: number; published: number } | null;
  targets: Doc<"strategicCycles">["configuration"]["productionTargets"];
  execution: Funnel;
  /** Published Publications of the cycle: the volume it delivered. */
  publications: number;
  normalised: { publishedPerDay: number; completionRate: number | null };
  ages: PerformanceAge[];
  adapters: AdapterMetrics[];
};

const labelOf = (ageDays: number, observationDays: number): Maturity => (ageDays === PROVISIONAL_AGE_DAYS && observationDays !== PROVISIONAL_AGE_DAYS ? "provisional" : "mature");

const seriesOf = (cycle: Doc<"strategicCycles">): Series => ({ cycleDurationDays: cycle.configuration.cycleDurationDays, observationDays: cycle.configuration.observationDays });

/** Cancelled is read defensively as a string: the status comes with cycle cancellation (issue #422). */
const isCancelled = (cycle: Doc<"strategicCycles">) => (cycle.status as string) === "cancelled";

/** Cycles that ran: active or closed. Cancelled ones stay in the history only. */
const hasRun = (cycle: Doc<"strategicCycles">) => cycle.status === "active" || cycle.status === "closed";

function groupsAt(ageDays: number, found: CyclePublication[], installed: AnalyticsAdapterMeta[], now: number): PerformanceGroup[] {
  const groups = new Map<string, PerformanceGroup & { sums: Record<string, { total: number; measured: number }> }>();
  for (const { publication, mission, analytics, snapshots } of found) {
    for (const row of analytics) {
      if (row.adapter === undefined) continue;
      const recipe = mission.recipeSnapshot ? { id: mission.recipeSnapshot.recipeId, name: mission.recipeSnapshot.recipeName } : null;
      const key = [row.adapter, publication.target, recipe?.id ?? ""].join("\u0000");
      let group = groups.get(key);
      if (!group) {
        group = { adapter: row.adapter, channel: publication.target, recipe, published: 0, measured: 0, metrics: {}, sums: {} };
        groups.set(key, group);
      }
      group.published += 1;
      const observation = observationAtRow(ageDays, row, snapshots, installed, now);
      if (observation.state !== "observed") continue;
      const reading = snapshots.find((s) => s.adapter === row.adapter && s.takenAt === observation.takenAt);
      if (!reading) continue;
      group.measured += 1;
      for (const [metric, value] of Object.entries(reading.metrics)) {
        const sum = (group.sums[metric] ??= { total: 0, measured: 0 });
        sum.total += value;
        sum.measured += 1;
      }
    }
  }
  return [...groups.values()].map(({ sums, ...group }) => {
    const meta = installed.find((a) => a.id === group.adapter)?.metrics ?? [];
    for (const [metric, sum] of Object.entries(sums)) {
      group.metrics[metric] = {
        measured: sum.measured,
        ...(meta.find((m) => m.key === metric)?.type === "counter" ? { total: sum.total } : {}),
        average: sum.total / sum.measured,
      };
    }
    return group;
  });
}

/** The performance of one cycle at day 7 and at its Observation period, as of `now`. */
export async function cyclePerformance(ctx: QueryCtx, cycle: Doc<"strategicCycles">, now: number): Promise<CyclePerformance> {
  const { observationDays, cycleDurationDays, productionTargets } = cycle.configuration;
  const installed = await installedAnalyticsAdapters(ctx);
  const found = await cyclePublications(ctx, cycle);
  const ages = observationAges(observationDays);
  const ageList = [...(ages.provisional !== undefined ? [ages.provisional] : []), ages.mature];
  const matureObservations = found.map((p) => combineObservations(p.analytics.map((row) => observationAtRow(ages.mature, row, p.snapshots, installed, now))));
  const measurement = cycleMeasurement({ ended: cycle.status === "closed" || isCancelled(cycle), mature: matureObservations });
  const execution = await cycleExecution(ctx, cycle, now);
  const used = new Set(found.flatMap((p) => p.analytics.flatMap((row) => (row.adapter ? [row.adapter] : []))));
  return {
    cycleId: cycle._id,
    number: cycle.number,
    status: cycle.status as string,
    series: seriesOf(cycle),
    mature: measurement.mature,
    coverage: measurement.coverage,
    targets: productionTargets,
    execution,
    publications: found.length,
    normalised: { publishedPerDay: found.length / cycleDurationDays, completionRate: execution.planned === 0 ? null : execution.published / execution.planned },
    ages: ageList.map((ageDays) => ({ ageDays, label: labelOf(ageDays, observationDays), groups: groupsAt(ageDays, found, installed, now) })),
    adapters: installed.filter((a) => used.has(a.id)).map((a) => ({ id: a.id, name: a.name, metrics: a.metrics.map(({ key, label, type, format }) => ({ key, label, type, format })) })),
  };
}

/** The performance of a cycle for its owner; null for a cycle out of reach. */
export const forCycle = query({
  args: { cycleId: v.id("strategicCycles") },
  handler: async (ctx, { cycleId }): Promise<CyclePerformance | null> => {
    const cycle = await ctx.db.get(cycleId);
    if (!cycle || (await ownerIdsFor(ctx, cycle.instanceId)) === null) return null;
    return await cyclePerformance(ctx, cycle, Date.now());
  },
});

const withoutTotals = (age: PerformanceAge): PerformanceAge => ({
  ...age,
  groups: age.groups.map((group) => ({
    ...group,
    metrics: Object.fromEntries(Object.entries(group.metrics).map(([key, { total: _total, ...figure }]) => [key, figure])),
  })),
});

/**
 * The trend of a Configuration series: its mature cycles, oldest first, with their performance at the Observation
 * period; cycles not mature yet are kept apart with their day-7 figures only, and cancelled ones are left out.
 * Without a series, the one of the latest cycle that ran.
 */
export const trends = query({
  args: { instanceId: v.string(), cycleDurationDays: v.optional(v.number()), observationDays: v.optional(v.number()) },
  handler: async (ctx, args) => {
    if ((await ownerIdsFor(ctx, args.instanceId)) === null) return null;
    const all = await ctx.db.query("strategicCycles").withIndex("by_instance_number", (q) => q.eq("instanceId", args.instanceId)).order("desc").take(SCANNED_CYCLES);
    const cancelled = all.filter(isCancelled).length;
    const ran = all.filter(hasRun);
    const counts = new Map<string, { series: Series; cycles: number }>();
    for (const cycle of ran) {
      const entry = counts.get(seriesKey(seriesOf(cycle))) ?? { series: seriesOf(cycle), cycles: 0 };
      entry.cycles += 1;
      counts.set(seriesKey(entry.series), entry);
    }
    const availableSeries = [...counts.values()]
      .map(({ series, cycles }) => ({ ...series, cycles }))
      .sort((a, b) => a.cycleDurationDays - b.cycleDurationDays || a.observationDays - b.observationDays);
    const series: Series | null =
      args.cycleDurationDays !== undefined && args.observationDays !== undefined
        ? { cycleDurationDays: args.cycleDurationDays, observationDays: args.observationDays }
        : ran[0] ? seriesOf(ran[0]) : null;
    const now = Date.now();
    const cycles: CyclePerformance[] = [];
    const provisional: CyclePerformance[] = [];
    const inSeries = series ? ran.filter((cycle) => seriesKey(seriesOf(cycle)) === seriesKey(series)).slice(0, TREND_POINTS).reverse() : [];
    for (const cycle of inSeries) {
      const performance = await cyclePerformance(ctx, cycle, now);
      if (performance.mature) {
        cycles.push({ ...performance, ages: performance.ages.filter((age) => age.label === "mature") });
      } else {
        // Provisional values never enter the mature trend: the day-7 figures, labelled provisional.
        provisional.push({ ...performance, ages: performance.ages.filter((age) => age.ageDays === PROVISIONAL_AGE_DAYS).map((age) => ({ ...age, label: "provisional" as const })) });
      }
    }
    return { series, availableSeries, cycles, provisional, cancelled };
  },
});

/**
 * Selected cycles side by side. Raw volumes only at equal duration, totals only within one series; otherwise day 7 is
 * the common age and only averages per measured Publication are given. Cancelled cycles are excluded.
 */
export const compare = query({
  args: { cycleIds: v.array(v.id("strategicCycles")) },
  handler: async (ctx, { cycleIds }) => {
    const docs: Doc<"strategicCycles">[] = [];
    for (const id of cycleIds.slice(0, MAX_COMPARED)) {
      const cycle = await ctx.db.get(id);
      if (!cycle || (await ownerIdsFor(ctx, cycle.instanceId)) === null) return null;
      if (docs.length > 0 && cycle.instanceId !== docs[0].instanceId) return null;
      docs.push(cycle);
    }
    const excluded = docs.filter(isCancelled).map((cycle) => ({ cycleId: cycle._id, reason: "cancelled" as const }));
    const compared = docs.filter((cycle) => !isCancelled(cycle));
    const now = Date.now();
    const performances = await Promise.all(compared.map((cycle) => cyclePerformance(ctx, cycle, now)));
    const comparison = compareCycles(
      performances.map((p) => ({ id: p.cycleId as string, series: p.series, mature: p.mature, coverage: p.coverage, published: p.publications })),
    );
    const cycles = performances.map((p) => {
      const atAge = p.ages.filter((age) => age.ageDays === comparison.age.ageDays).map((age) => ({ ...age, label: comparison.age.labels[p.cycleId] }));
      return {
        ...p,
        ages: comparison.rawPerformance ? atAge : atAge.map(withoutTotals),
        volumes: comparison.rawVolumes ? { planned: p.execution.planned, created: p.execution.created, published: p.execution.published, publications: p.publications } : null,
      };
    });
    return { comparison, cycles, excluded };
  },
});
