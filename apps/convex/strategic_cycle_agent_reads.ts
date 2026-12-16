import type { AnalyticsAdapterMeta } from "@opengroow/publisher-sdk";
import { ageMs, OBSERVATION_TOLERANCE_MS, observationAges, type Observation, type ObservationState } from "@opengroow/protocol/observation";
import type { Doc } from "./_generated/dataModel.js";
import type { QueryCtx } from "./_generated/server.js";
import { postFace } from "./analytics_face.js";
import { installedAnalyticsAdapters } from "./analytics_adapters.js";
import { isMeasured, metricStats, type MetricStats } from "./analytics_metric_stats.js";
import { channelOf, projectPublishers } from "./project_publishers.js";
import { cycleObservationDetails, type PublicationDetail } from "./strategic_cycle_observations.js";

// What the Strategy Agent reads of a Strategic Cycle through the Internal MCP (ADR-108, PRD §11, issue #428):
// `get_analytics_summary` and `list_publications` filtered by `cycleId`, giving observations by age. Always read as of
// the instant the Agent's Run started, so a reading taken or a Publication made later is invisible. Adapters and
// platforms are never combined, a missing figure is absent and never zero, and the provisional day-7 observation is
// labelled as such, apart from the mature one.

type Ctx = Pick<QueryCtx, "db">;
type Metrics = Record<string, number>;
const DAY_MS = 86_400_000;

/** The Agent's call refers to a cycle that is not one of its Project's. */
const NOT_FOUND = "No such Strategic Cycle in this Project.";

/** The cycle `rawId` names in the Project; an error the Agent can read otherwise. */
export async function cycleOfProject(ctx: Ctx, instanceId: string, rawId: unknown): Promise<Doc<"strategicCycles">> {
  const id = typeof rawId === "string" ? ctx.db.normalizeId("strategicCycles", rawId) : null;
  const cycle = id ? await ctx.db.get(id) : null;
  if (!cycle || cycle.instanceId !== instanceId) throw new Error(NOT_FOUND);
  return cycle;
}

const cycleView = (cycle: Doc<"strategicCycles">) => ({
  cycleId: cycle._id,
  number: cycle.number,
  status: cycle.status,
  cycleDurationDays: cycle.configuration.cycleDurationDays,
  observationDays: cycle.configuration.observationDays,
  ...(cycle.startedAt !== undefined ? { startedAt: cycle.startedAt } : {}),
  ...(cycle.endedAt !== undefined ? { endedAt: cycle.endedAt } : {}),
});

type AgeKind = "provisional" | "mature";
const agesOf = (observationDays: number): { kind: AgeKind; ageDays: number }[] => {
  const { provisional, mature } = observationAges(observationDays);
  return [...(provisional !== undefined ? [{ kind: "provisional" as const, ageDays: provisional }] : []), { kind: "mature" as const, ageDays: mature }];
};

/** The first reading of each adapter of the post inside the window of the age: what each adapter observed, never summed. */
function measurementsAt(detail: PublicationDetail, ageDays: number): { adapter: string; takenAt: number; metrics: Metrics }[] {
  const fallback = detail.rows[0]?.adapter;
  return detail.rows.flatMap((row) => {
    if (row.adapter === undefined) return [];
    const opensAt = row.publishedAt + ageMs(ageDays);
    const reading = detail.snapshots
      .filter((s) => (s.adapter ?? fallback) === row.adapter && s.takenAt >= opensAt && s.takenAt <= opensAt + OBSERVATION_TOLERANCE_MS)
      .sort((a, b) => a.takenAt - b.takenAt)[0];
    return reading ? [{ adapter: row.adapter, takenAt: reading.takenAt, metrics: reading.metrics as Metrics }] : [];
  });
}

async function readCycle(ctx: Ctx, instanceId: string, cycle: Doc<"strategicCycles">, asOf: number | undefined) {
  const now = asOf ?? Date.now();
  const read = await cycleObservationDetails(ctx, cycle, now);
  const publishers = await projectPublishers(ctx, instanceId);
  const installed = await installedAnalyticsAdapters(ctx);
  const platformOf = (detail: PublicationDetail) => {
    const found = channelOf(publishers, detail.publication.target);
    return { found, platform: found?.channel.channelService ?? detail.publication.target.split(":")[0] };
  };
  return { now, read, installed, platformOf };
}

function observationOf(detail: PublicationDetail, kind: AgeKind): Observation {
  return kind === "provisional" ? detail.provisional! : detail.mature;
}

/** `get_analytics_summary` with a cycle: its maturity and coverage, then per age the observations and the figures by adapter and platform. */
export async function cycleSummary(ctx: Ctx, instanceId: string, cycle: Doc<"strategicCycles">, options: { asOf?: number; platform?: string }) {
  const { now, read, installed, platformOf } = await readCycle(ctx, instanceId, cycle, options.asOf);
  const details = read.publications.filter((d) => options.platform === undefined || platformOf(d).platform === options.platform);
  const ages = agesOf(read.observationDays).map(({ kind, ageDays }) => {
    const states: Record<ObservationState, number> = { observed: 0, pending: 0, missed: 0, unavailable: 0, unsupported: 0 };
    type Bucket = { publications: number; measured: number; latest: Metrics[] };
    const byAdapter = new Map<string, { meta: AnalyticsAdapterMeta; platforms: Map<string, Bucket> }>();
    for (const detail of details) {
      states[observationOf(detail, kind).state] += 1;
      const measurements = measurementsAt(detail, ageDays);
      const { platform } = platformOf(detail);
      for (const row of detail.rows) {
        const meta = installed.find((a) => a.id === row.adapter);
        if (!meta) continue;
        const entry = byAdapter.get(meta.id) ?? { meta, platforms: new Map<string, Bucket>() };
        byAdapter.set(meta.id, entry);
        const bucket = entry.platforms.get(platform) ?? { publications: 0, measured: 0, latest: [] };
        entry.platforms.set(platform, bucket);
        bucket.publications += 1;
        const own = measurements.find((m) => m.adapter === meta.id);
        if (own && isMeasured(meta.metrics, own.metrics)) {
          bucket.measured += 1;
          bucket.latest.push(own.metrics);
        }
      }
    }
    return {
      kind,
      ageDays,
      observations: states,
      adapters: [...byAdapter.values()]
        .sort((a, b) => a.meta.id.localeCompare(b.meta.id))
        .map(({ meta, platforms }) => ({
          adapter: meta.id,
          name: meta.name,
          primary: meta.primary,
          metrics: meta.metrics,
          platforms: [...platforms.entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([platform, b]): { platform: string; publications: number; measured: number; metrics: Record<string, MetricStats> } => ({
              platform,
              publications: b.publications,
              measured: b.measured,
              metrics: metricStats(meta.metrics, b.latest),
            })),
        })),
    };
  });
  return { cycle: cycleView(cycle), asOf: now, maturity: { mature: read.mature, coverage: read.coverage }, publishedPublications: details.length, ages };
}

/** `list_publications` with a cycle: its published Publications, newest first, each with its observations by age. */
export async function cycleListing(ctx: Ctx, instanceId: string, cycle: Doc<"strategicCycles">, options: { asOf?: number; platform?: string; limit: number }) {
  const { now, read, platformOf } = await readCycle(ctx, instanceId, cycle, options.asOf);
  const matching = read.publications
    .filter((d) => options.platform === undefined || platformOf(d).platform === options.platform)
    .sort((a, b) => b.publishedAt - a.publishedAt);
  const ages = agesOf(read.observationDays);
  const publications = matching.slice(0, options.limit).map((detail) => {
    const { found, platform } = platformOf(detail);
    const face = postFace(detail.mission, platform);
    const snapshot = detail.mission.recipeSnapshot;
    const observations = Object.fromEntries(
      ages.map(({ kind, ageDays }) => {
        const observation = observationOf(detail, kind);
        return [kind, { ageDays, state: observation.state, ...(observation.state === "observed" ? { takenAt: observation.takenAt } : {}), measurements: observation.state === "observed" ? measurementsAt(detail, ageDays) : [] }];
      }),
    );
    return {
      publicationId: detail.publicationId,
      missionId: detail.missionId,
      missionName: detail.mission.name ?? detail.mission.summary ?? (detail.mission.number !== undefined ? `Mission #${detail.mission.number}` : "Mission"),
      missionType: detail.mission.type,
      platform,
      ...(found?.channel.channelName ? { channelName: found.channel.channelName } : {}),
      ...(face.kind ? { format: face.kind } : {}),
      ...(face.title ? { title: face.title } : {}),
      ...(detail.publication.externalUrl ? { externalUrl: detail.publication.externalUrl } : {}),
      publishedAt: detail.publishedAt,
      // As of the read: the Agent sees the Publication at the age it had when its Run started.
      ageDays: Math.max(0, Math.floor((now - detail.publishedAt) / DAY_MS)),
      attribution: snapshot ? { status: "attributed" as const, recipeId: snapshot.recipeId, recipeName: snapshot.recipeName, version: snapshot.version } : { status: "unattributed" as const },
      observations,
    };
  });
  return { cycle: cycleView(cycle), asOf: now, maturity: { mature: read.mature, coverage: read.coverage }, publications, truncated: matching.length > options.limit };
}
