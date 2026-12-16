import { analyticsDeclarationFor } from "@opengroow/agent-templates";
import type { AnalyticsAdapterMeta } from "@opengroow/publisher-sdk";
import type { ProductionTarget } from "@opengroow/protocol/strategic-configuration";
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

type Coverage = { state: CoverageState; lastAttemptAt?: number; reason?: string };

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
  return { state, lastAttemptAt: latest(kept.map((entry) => entry.lastAttemptAt)), reason: kept.find((entry) => entry.reason)?.reason };
}

/** The last try of a schedule that brought nothing. Rows from before `lastMiss` are dated by their last change. */
function missOf(row: Doc<"publicationAnalytics">) {
  // A row with no delay was never tried: a post published before it was measured, older than every delay.
  const stored = row.state === "failed" || (row.state === "no_data" && row.delays.length > 0);
  const miss = row.lastMiss ?? (stored ? { at: row.updatedAt, kind: row.state } : undefined);
  // A post the service no longer knows was deleted there: it is gone, not a reading that fails.
  if (!miss || miss.kind === "post_unknown") return undefined;
  // An empty answer is the service answering: a page Google never showed in its results has no rows, however late.
  return { at: miss.at, failing: miss.kind === "failed", reason: miss.kind === row.state ? row.reason : undefined };
}

/** A reading tried: one that held a Metric, one that failed, or an answer without a Metric. */
type Attempt = { at: number; state: "measured" | "failing" | "awaiting_data"; reason?: string };
/** At the same instant, a failing reading counts, then a measure. */
const TIE_ORDER: readonly Attempt["state"][] = ["failing", "measured", "awaiting_data"];

/** The state of the latest reading the adapter tried on these Publications (no time window, PRD strategic-cycles §8). */
function adapterCoverage(publications: readonly FeedbackPublication[], adapter: AnalyticsAdapterMeta, firstLink?: string): Coverage {
  const reads = (made: { adapter?: string }) => (made.adapter ?? firstLink) === adapter.id;
  const attempts: Attempt[] = publications.flatMap((publication) => [
    ...publication.snapshots.filter(reads).map((snapshot): Attempt => ({
      at: snapshot.takenAt,
      state: isMeasured(adapter.metrics, snapshot.metrics) ? "measured" : "awaiting_data",
    })),
    ...publication.rows.filter(reads).flatMap((row) => missOf(row) ?? []).map((miss): Attempt => ({
      at: miss.at,
      state: miss.failing ? "failing" : "awaiting_data",
      reason: miss.reason,
    })),
  ]);
  const last = attempts.sort((a, b) => b.at - a.at || TIE_ORDER.indexOf(a.state) - TIE_ORDER.indexOf(b.state))[0];
  if (!last) return { state: "awaiting_data" };
  return { state: last.state, lastAttemptAt: last.at, ...(last.state === "failing" && last.reason ? { reason: last.reason } : {}) };
}

/** The coverage of a channel, over the Publications given (all of the channel's by default). */
export function channelCoverage(feedback: Feedback, target: string, publications = feedback.publications.filter((publication) => publication.target === target)): Coverage {
  const { connected, firstLink } = feedback.readersOf(target);
  return pick(connected.map((adapter) => adapterCoverage(publications, adapter, firstLink)), ADAPTER_ORDER);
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
      const publishedKeys = new Map(ofDestination.map((publication) => [publication.key, publication.declares]));
      let combined: Coverage;
      if (publishedKeys.size > 0) {
        // The worst of the Mission types published, over the bounded scan.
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
        ...(combined.lastAttemptAt !== undefined ? { lastAttemptAt: combined.lastAttemptAt } : {}),
      });
    }
  }
  return coverage;
}

/** Closed: configured, nothing blocked, and every Production target and destination measured. */
export function isClosed(required: readonly LoopPhaseView[], targets: readonly ProductionTarget[], coverage: readonly LoopCoverage[]): boolean {
  return (
    required.every((phase) => phase.readiness === "ready" && phase.activity !== "blocked") &&
    targets.length > 0 &&
    targets.every((target) => target.publishTargets.length > 0) &&
    // The scan is bounded and newest first, and the state is the latest reading tried: an older reading beyond the
    // bound cannot change it, so a partial scan does not stop the loop from reading as closed (PRD strategic-cycles §8).
    coverage.every((entry) => entry.state === "measured")
  );
}
