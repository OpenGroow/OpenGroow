import { analyticsDeclarationFor } from "@opengroow/agent-templates";
import type { AnalyticsAdapterMeta } from "@opengroow/publisher-sdk";
import type { ProductionTarget } from "@opengroow/protocol/content-planning-config";
import type { CoverageState, LoopCoverage, LoopPhaseView } from "@opengroow/protocol/loop-view";
import type { Doc } from "./_generated/dataModel.js";
import type { QueryCtx } from "./_generated/server.js";
import { isMeasured } from "./analytics_metric_stats.js";
import type { publishingMissionTypesOf } from "./content_planning_jobs.js";
import { channelLabel } from "./content_plan_review.js";
import type { Feedback, FeedbackPublication } from "./loop_feedback_reads.js";
import { channelOf, type ProjectPublisher } from "./project_publishers.js";
import { getTemplateRegistry } from "./template_registry.js";

export { readFeedback, type Feedback } from "./loop_feedback_reads.js";

// Feedback coverage and the closed loop (ADR-097, PRD marketing-loop-v1 §7, issue #362): derived on read, never stored.

const NO_DATA_GRACE_MS = 24 * 3_600_000;

type Coverage = { state: CoverageState; lastMeasuredAt?: number; reason?: string };

/** The adapters of a channel, from the one that decides the pair to the one that does not. */
const ADAPTER_ORDER: readonly CoverageState[] = ["measured", "failing", "awaiting_data", "not_measurable"];
/** The Mission types of a target, from the best to the worst. */
const TYPE_ORDER: readonly CoverageState[] = ["measured", "awaiting_data", "failing", "not_measurable"];

const latest = (values: Array<number | undefined>) => {
  const dated = values.filter((value): value is number => value !== undefined);
  return dated.length > 0 ? Math.max(...dated) : undefined;
};

/** The entries in the first state of `order` that any of them has, as one. */
function pick(entries: readonly Coverage[], order: readonly CoverageState[]): Coverage {
  const state = order.find((candidate) => entries.some((entry) => entry.state === candidate)) ?? "not_measurable";
  const kept = entries.filter((entry) => entry.state === state);
  return { state, lastMeasuredAt: latest(kept.map((entry) => entry.lastMeasuredAt)), reason: kept.find((entry) => entry.reason)?.reason };
}

/** The last try of a schedule that brought nothing. Rows from before `lastMiss` are dated by their last change. */
function missOf(row: Doc<"publicationAnalytics">, now: number) {
  // A row with no delay was never tried: a post published before it was measured, older than every delay.
  const stored = row.state === "failed" || (row.state === "no_data" && row.delays.length > 0);
  const miss = row.lastMiss ?? (stored ? { at: row.updatedAt, kind: row.state } : undefined);
  // A post the service no longer knows was deleted there: it is gone, not a reading that fails.
  if (!miss || miss.kind === "post_unknown") return undefined;
  const dueAt = row.publishedAt + (row.delays[row.taken] ?? row.delays.at(-1) ?? 0);
  const failing = miss.kind !== "no_data" || now > dueAt + NO_DATA_GRACE_MS;
  return { at: miss.at, failing, reason: miss.kind === row.state ? row.reason : undefined };
}

function adapterCoverage(feedback: Feedback, publications: readonly FeedbackPublication[], adapter: AnalyticsAdapterMeta, firstLink?: string): Coverage {
  const reads = (made: { adapter?: string }) => (made.adapter ?? firstLink) === adapter.id;
  const good = latest(publications.flatMap((publication) =>
    publication.snapshots.filter((snapshot) => reads(snapshot) && isMeasured(adapter.metrics, snapshot.metrics)).map((snapshot) => snapshot.takenAt),
  ));
  // The most recently tried reading; at the same instant, a failing one counts.
  const miss = publications
    .flatMap((publication) => publication.rows.filter(reads).flatMap((row) => missOf(row, feedback.now) ?? []))
    .sort((a, b) => b.at - a.at || Number(b.failing) - Number(a.failing))[0];
  if (miss?.failing && (good === undefined || miss.at >= good)) return { state: "failing", lastMeasuredAt: good, reason: miss.reason };
  return { state: good !== undefined && good >= feedback.from ? "measured" : "awaiting_data", lastMeasuredAt: good };
}

/** The coverage of a channel, over the Publications given (all of the channel's by default). */
export function channelCoverage(feedback: Feedback, target: string, publications = feedback.publications.filter((publication) => publication.target === target)): Coverage {
  const { connected, firstLink } = feedback.readersOf(target);
  return pick(connected.map((adapter) => adapterCoverage(feedback, publications, adapter, firstLink)), ADAPTER_ORDER);
}

type MissionTypeFacts = { format?: string; declares: boolean };

/** What a Mission type publishes and whether it is measured: its pinned Template version, then the current one (as `analytics.scheduleReadings`). */
function missionTypeReader(ctx: QueryCtx, instanceId: string) {
  const registry = getTemplateRegistry(ctx);
  const manifests = new Map<string, ReturnType<typeof registry.resolve>>();
  const resolve = (templateId: string, version?: string) => {
    const key = `${templateId}@${version ?? ""}`;
    if (!manifests.has(key)) manifests.set(key, registry.resolve(instanceId, templateId, version));
    return manifests.get(key)!;
  };
  return async (templateId: string, missionType: string, version?: string): Promise<MissionTypeFacts> => {
    const [pinned, current] = await Promise.all([resolve(templateId, version), resolve(templateId)]);
    const declared = (pinned ?? current)?.manifest.missionTypes?.find((entry) => entry.type === missionType);
    return {
      format: declared?.publish?.kind,
      declares: [pinned, current].some((template) => analyticsDeclarationFor(template?.manifest, missionType) !== undefined),
    };
  };
}

const typeKey = (templateId: string, missionType: string) => JSON.stringify([templateId, missionType]);

/** The coverage of every Production target and destination. */
export async function loopCoverage(
  ctx: QueryCtx,
  { instanceId, targets, types, publishers, feedback }: {
    instanceId: string;
    targets: readonly ProductionTarget[];
    types: Awaited<ReturnType<typeof publishingMissionTypesOf>>;
    publishers: readonly ProjectPublisher[];
    feedback: Feedback;
  },
): Promise<LoopCoverage[]> {
  const factsOf = missionTypeReader(ctx, instanceId);
  const publications = await Promise.all(feedback.publications.map(async (publication) => {
    const { templateId, type, templateVersion } = publication.mission;
    return { ...publication, key: typeKey(templateId, type), ...(await factsOf(templateId, type, templateVersion)) };
  }));

  const coverage: LoopCoverage[] = [];
  for (const { contentType, publishTargets } of targets) {
    for (const target of publishTargets) {
      const ofDestination = publications.filter((publication) => publication.target === target && publication.format === contentType);
      const ofType = async (key: string, declares: boolean): Promise<Coverage> => {
        const ofKey = ofDestination.filter((publication) => publication.key === key);
        return declares || ofKey.some((publication) => publication.declares) ? channelCoverage(feedback, target, ofKey) : { state: "not_measurable" };
      };
      const publishedKeys = new Map(
        ofDestination.filter((publication) => publication.publishedAt >= feedback.from).map((publication) => [publication.key, publication.declares]),
      );
      let combined: Coverage;
      if (publishedKeys.size > 0) {
        // The worst of the Mission types published in the period.
        combined = pick(await Promise.all([...publishedKeys].map(([key, declares]) => ofType(key, declares))), [...TYPE_ORDER].reverse());
      } else {
        // Else the best of the producible ones.
        const producible = types.filter((type) => type.problem === null && type.format === contentType);
        combined = pick(await Promise.all(producible.map(async (type) =>
          ofType(typeKey(type.templateId, type.missionType), (await factsOf(type.templateId, type.missionType)).declares),
        )), TYPE_ORDER);
      }
      const found = channelOf(publishers, target);
      coverage.push({
        format: contentType,
        target,
        destination: found ? channelLabel(found.channel) : target,
        state: combined.state,
        ...(combined.lastMeasuredAt !== undefined ? { lastMeasuredAt: combined.lastMeasuredAt } : {}),
      });
    }
  }
  return coverage;
}

/** Closed: configured, nothing blocked, and every Production target and destination measured. */
export function isClosed(required: readonly LoopPhaseView[], targets: readonly ProductionTarget[], coverage: readonly LoopCoverage[], feedback: Feedback): boolean {
  return (
    required.every((phase) => phase.readiness === "ready" && phase.activity !== "blocked") &&
    targets.length > 0 &&
    targets.every((target) => target.publishTargets.length > 0) &&
    coverage.every((entry) => entry.state === "measured") &&
    // A partial read may hide a failing reading.
    !feedback.partial
  );
}
