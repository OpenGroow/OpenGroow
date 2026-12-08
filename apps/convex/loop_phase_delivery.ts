import { productionTargetsOf } from "@opengroow/protocol/content-planning-config";
import type { LoopItem, LoopOperation, LoopPhaseView } from "@opengroow/protocol/loop-view";
import { connectionFor, projectAnalyticsConnection } from "./analytics_connections.js";
import { installedAnalyticsAdapters, linkedAdapters } from "./analytics_adapters.js";
import type { Doc } from "./_generated/dataModel.js";
import type { QueryCtx } from "./_generated/server.js";
import { channelLabel } from "./content_plan_review.js";
import { CURRENT_MS, phaseView } from "./loop_phase_facts.js";
import { channelOf, type ProjectPublisher } from "./project_publishers.js";
import { notConfiguredTargets } from "./publication_targets.js";
import { publisherMetaOf } from "./publisher_packages.js";

// The Distribute and Measure phases (ADR-097): publishing is observed, never triggered, and measured by the
// Analytics Adapters of the channels.

const PAGE = 50;

/** The channels the loop publishes to: those of the production targets, else every channel of the Project. */
export function loopChannelsOf(planningConfig: unknown, publishers: readonly ProjectPublisher[]): string[] {
  const targeted = [...new Set(productionTargetsOf(planningConfig).flatMap((target) => target.publishTargets))];
  return targeted.length > 0 ? targeted : publishers.flatMap((publisher) => publisher.targets.map((channel) => channel.target));
}

const labelOf = (publishers: readonly ProjectPublisher[], target: string) => {
  const found = channelOf(publishers, target);
  return found ? channelLabel(found.channel) : target;
};

const publisherNameOf = async (ctx: QueryCtx, publisher: ProjectPublisher) => (await publisherMetaOf(ctx, publisher.adapter))?.name ?? publisher.adapter;

async function missingChannels(ctx: QueryCtx, publishers: readonly ProjectPublisher[], targets: readonly string[]): Promise<LoopItem[]> {
  const item = (message: string): LoopItem => ({ message, path: "publishers" });
  if (publishers.length === 0) return [item("No Publisher is connected.")];
  if (targets.length === 0) return [item("No publication channel is set up.")];
  const missing: LoopItem[] = [];
  for (const publisher of publishers) {
    if (!publisher.apiKey && publisher.targets.some((channel) => targets.includes(channel.target))) {
      missing.push(item(`${await publisherNameOf(ctx, publisher)} has no API key.`));
    }
  }
  for (const target of targets) {
    const found = channelOf(publishers, target);
    if (!found) missing.push(item(`Channel ${target} is no longer on a Publisher.`));
    else if (!found.channel.channelId) missing.push(item(`Channel ${channelLabel(found.channel)} is not configured.`));
  }
  for (const { target, reason } of await notConfiguredTargets(ctx, publishers, targets)) {
    missing.push(item(`Channel ${labelOf(publishers, target)}: ${reason}`));
  }
  return missing;
}

const publicationsIn = (ctx: QueryCtx, instanceId: string, status: Doc<"publications">["status"]) =>
  ctx.db.query("publications").withIndex("by_instance_and_status", (q) => q.eq("instanceId", instanceId).eq("status", status)).order("desc").take(PAGE);

export async function distributePhase(
  ctx: QueryCtx,
  instanceId: string,
  publishers: readonly ProjectPublisher[],
  targets: readonly string[],
  approvedMissions: readonly Doc<"missions">[],
  now: number,
): Promise<LoopPhaseView> {
  const [pending, submitting, uncertain, failed, scheduled, published] = await Promise.all(
    (["pending", "submitting", "uncertain", "failed", "scheduled", "published"] as const).map((status) => publicationsIn(ctx, instanceId, status)),
  );
  const blockers = [...failed!, ...uncertain!]
    .filter((publication) => publication.updatedAt >= now - CURRENT_MS)
    .map((publication) => ({
      message: `Publication to ${labelOf(publishers, publication.target)} ${publication.status === "failed" ? "failed" : "must be checked"}${publication.error ? `: ${publication.error}` : "."}`,
      path: `missions/${publication.missionId}`,
    }));
  const waiting: LoopItem[] = [];
  for (const mission of approvedMissions) {
    if ((await ctx.db.query("publications").withIndex("by_mission", (q) => q.eq("missionId", mission._id)).first()) === null) {
      waiting.push({ message: `"${mission.name ?? "A Mission"}" is approved and not published yet.`, path: `missions/${mission._id}` });
    }
  }
  const dates = (values: Array<number | undefined>) => values.filter((value): value is number => value !== undefined);
  const lastAt = Math.max(...dates(published!.map((publication) => publication.updatedAt)));
  const nextAt = Math.min(...dates(scheduled!.map((publication) => publication.scheduledAt)).filter((at) => at > now));
  const operation: LoopOperation = {
    id: "publishing",
    name: "Publishing",
    kind: "automatic",
    performers: await Promise.all(publishers.map((publisher) => publisherNameOf(ctx, publisher))),
    trigger: { when: "When a deliverable is published from its Mission" },
    lastAt: Number.isFinite(lastAt) ? lastAt : undefined,
    nextAt: Number.isFinite(nextAt) ? nextAt : undefined,
    path: "publishers",
  };
  return phaseView({
    phase: "distribute",
    operations: [operation],
    missing: await missingChannels(ctx, publishers, targets),
    blockers,
    waiting,
    running: pending!.length + submitting!.length > 0,
  });
}

/** Ready as soon as one channel the loop publishes to has a connected Analytics Adapter. */
export async function measurePhase(
  ctx: QueryCtx,
  instanceId: string,
  publishers: readonly ProjectPublisher[],
  targets: readonly string[],
): Promise<LoopPhaseView> {
  const installed = await installedAnalyticsAdapters(ctx);
  const adapters = new Set<string>();
  for (const target of targets) {
    const found = channelOf(publishers, target);
    if (!found) continue;
    for (const { adapter } of linkedAdapters(installed, found.publisher.adapter, found.channel.analyticsAdapter)) {
      const own = await projectAnalyticsConnection(ctx, instanceId, adapter.id);
      const publisher = publishers.find((entry) => entry.adapter === adapter.publisher);
      if (connectionFor(own, publisher)) adapters.add(adapter.name);
    }
  }
  const readings = await ctx.db.query("publicationAnalytics").withIndex("by_instance", (q) => q.eq("instanceId", instanceId)).order("desc").take(200);
  const latest = readings.filter((row) => row.state !== "waiting").sort((a, b) => b.updatedAt - a.updatedAt)[0];
  const next = Math.min(...readings.filter((row) => !row.done).map((row) => row.nextAt));
  const operation: LoopOperation = {
    id: "performance-readings",
    name: "Performance readings",
    kind: "automatic",
    performers: [...adapters],
    trigger: { when: "After each publication" },
    lastAt: latest?.updatedAt,
    nextAt: Number.isFinite(next) ? next : undefined,
    path: "analytics",
  };
  const failing = latest && (latest.state === "failed" || latest.state === "post_unknown");
  return phaseView({
    phase: "measure",
    operations: [operation],
    missing: adapters.size > 0 ? [] : [{ message: "No Analytics Adapter is connected to a channel you publish to.", path: "publishers" }],
    blockers: failing ? [{ message: `The last performance reading failed${latest.reason ? `: ${latest.reason}` : "."}`, path: "analytics" }] : [],
  });
}
