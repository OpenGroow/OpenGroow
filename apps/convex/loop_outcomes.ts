import type { ProductionTarget } from "@opengroow/protocol/strategic-configuration";
import type { LoopBreakdown, LoopMetric, LoopOutcomes, LoopProvider } from "@opengroow/protocol/loop-view";
import { localDateOf } from "@opengroow/protocol/strategic-cycle";
import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { query, type QueryCtx } from "./_generated/server.js";
import { aggregateMetrics, summarizeProject, type AnalyticsSummary } from "./analytics_summary";
import { publicationsInWindow, SCAN_LIMIT } from "./analytics_window";
import { channelLabel } from "./content_plan_review";
import { ownerIdsFor } from "./instance_ownership";
import { publicationsIn } from "./loop_phase_delivery";
import { creativeMissionReader, creativeMissionsOf, missionTypesOf } from "./loop_phase_facts";
import { contentsToCreate, missedBy } from "./loop_phase_create";
import { chosenJobOf, loopRecordOf, strategicConfigurationFor } from "./marketing_loop_jobs";
import { projectTimezoneOf } from "./project_timezone";
import { latestOf } from "./strategic_reviews";

// What each Loop phase accomplished, for the Marketing Loop page (ADR-097). Counted on read from existing rows, each
// read bounded; nothing is aggregated or stored.
//
// One rolling window for every operational indicator: the last 30 days, labelled as such (ADR-109). Its volumes are never
// compared with the per-cycle Production targets; the progress of the current cycle is specific to the cycle. What is
// true right now (queues, approvals, what is scheduled) is counted apart, whatever its age.

const DAY_MS = 24 * 3_600_000;
/** The rolling reporting window: a fixed one, no parameter. */
const REPORTING_DAYS = 30;
const CAP = 1000;
const LEARNINGS = 3;
const LEARNING_LENGTH = 180;
const BREAKDOWN = 4;
const PROVIDER_FIGURES = 3;
/** The latest Reviews looked at for a scheduled one: more manual Reviews in a row than this fall back. */
const REVIEWS_SCANNED = 50;

type Count = { value: number; capped: boolean };

const counted = (rows: readonly unknown[]): Count => ({ value: Math.min(rows.length, CAP), capped: rows.length > CAP });
const metric = (label: string, short: LoopMetric["short"], { value, capped }: Count): LoopMetric => ({
  label,
  short,
  value,
  ...(capped ? { capped } : {}),
});

/** How many of `labels` there are of each, the most frequent first. Case does not make two of them. */
function breakdown(labels: readonly string[], { atLeast = 1, limit = BREAKDOWN } = {}): LoopBreakdown {
  const counts = new Map<string, { label: string; value: number }>();
  for (const label of labels) {
    const key = label.trim().toLowerCase();
    const entry = counts.get(key) ?? { label: label.trim(), value: 0 };
    counts.set(key, { ...entry, value: entry.value + 1 });
  }
  return [...counts.values()].filter((entry) => entry.value >= atLeast).sort((a, b) => b.value - a.value).slice(0, limit);
}

async function sourceOutcomes(ctx: QueryCtx, instanceId: string, from: number) {
  const since = async (status: Doc<"sources">["status"], at: number) =>
    ctx.db
      .query("sources")
      .withIndex("by_instance_status_capturedAt", (q) => q.eq("instanceId", instanceId).eq("status", status).gte("capturedAt", at))
      // Newest first: past the cap, what is left out is the oldest.
      .order("desc")
      .take(CAP + 1);
  const [processing, ready, failed, unavailable, feeds, analyzedRows, failedRows] = await Promise.all([
    since("processing", 0),
    since("ready", from),
    since("failed", from),
    since("unavailable", from),
    ctx.db.query("jobs").withIndex("by_instance_type_template", (q) => q.eq("instanceId", instanceId).eq("type", "source_ingestion")).take(100),
    ctx.db
      .query("sources")
      .withIndex("by_instance_status_analyzedAt", (q) => q.eq("instanceId", instanceId).eq("status", "ready").gte("analyzedAt", from))
      .take(CAP + 1),
    // By when it failed: a Source collected before the window can fail inside it.
    ctx.db
      .query("sources")
      .withIndex("by_instance_status_analysisFailedAt", (q) => q.eq("instanceId", instanceId).eq("status", "failed").gte("analysisFailedAt", from))
      .take(CAP + 1),
  ]);
  const inWindow = (source: Doc<"sources">) => source.capturedAt >= from;
  const captured = [...processing.filter(inWindow), ...ready, ...failed, ...unavailable];
  // Proven incomplete only: an undated analysis of a Source collected in the window happened in it.
  const partial = (rows: Doc<"sources">[], date: "analyzedAt" | "analysisFailedAt") =>
    rows.some((source) => inWindow(source) && source[date] === undefined) ? { partial: true } : {};
  const analyzed = counted(analyzedRows);
  const failures = counted(failedRows);
  return {
    metrics: {
      discover: [
        metric("New sources", "new", counted(captured)),
        metric("Active source feeds", "feeds", counted(feeds.filter((job) => job.state === "active"))),
        { ...metric("Sources analyzed", "ready", analyzed), ...partial(ready, "analyzedAt") },
        metric("Awaiting analysis", "to analyse", counted(processing)),
        { ...metric("Failed analyses", "failed", failures), ...partial(failed, "analysisFailedAt") },
      ],
    },
    discover: {
      byKind: breakdown(captured.map((source) => source.family.replace(/[_-]+/g, " "))),
      // One occurrence is not a pattern.
      patterns: breakdown(analyzedRows.flatMap((source) => source.marketing.contentPatterns ?? []), { atLeast: 2 }),
    },
  };
}

/** A line that only dates the Review, such as `covering 2030-01-01 → 2030-01-31`, teaches nothing. */
const PERIOD_LINE = /\d{4}-\d{2}-\d{2}\s*(→|->|–|to)\s*\d{4}-\d{2}-\d{2}/;

/** Where a statement's first sentence ends: before the capital or quote that opens the next one. */
const NEXT_SENTENCE = /(?<=[.!?])\s+(?=["“(]?[A-Z])/;

/** The headline of the first statements of the Strategic Memory, in its own words: nothing is summarised or generated. */
function learningsOf(memory: string): string[] {
  return memory
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !/^(#|\||```|---|\*\*\*)/.test(line) && !line.endsWith(":") && !PERIOD_LINE.test(line))
    .map((line) => line.replace(/^([-*>]|\d+\.)\s+/, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`]/g, ""))
    .map((line) => line.split(NEXT_SENTENCE)[0]!)
    .slice(0, LEARNINGS)
    .map((line) => (line.length > LEARNING_LENGTH ? `${line.slice(0, LEARNING_LENGTH).trimEnd()}…` : line));
}

/**
 * The Review that opened the current cycle: the latest persisted one (a failed Run persists none) that ran for a
 * Strategic Cycle's preparation, not a standalone one.
 */
async function cycleReviewOf(ctx: QueryCtx, instanceId: string): Promise<Doc<"strategicReviews"> | null> {
  const recent = await ctx.db
    .query("strategicReviews")
    .withIndex("by_instance_created", (q) => q.eq("instanceId", instanceId))
    .order("desc")
    .take(REVIEWS_SCANNED);
  return recent.find((review) => review.strategicCycleId !== undefined) ?? null;
}

/** What the Review opening the cycle learned; without a cycle, the latest Review. */
async function learnOutcomes(ctx: QueryCtx, instanceId: string, opening: Doc<"strategicReviews"> | null): Promise<LoopOutcomes["learn"]> {
  const review = opening ?? (await latestOf(ctx, instanceId));
  return review ? { reviewedAt: review.createdAt, learnings: learningsOf(review.consolidatedMemory) } : null;
}

/** The cycle of the draft, or of the latest approved plan while that cycle has not ended (ADR-108). */
async function planPeriodOf(ctx: QueryCtx, plan: Doc<"contentPlans"> | null, now: number): Promise<LoopOutcomes["plan"]["period"]> {
  const cycle = plan ? await ctx.db.get(plan.strategicCycleId) : null;
  if (!plan || !cycle) return undefined;
  if (plan.status === "draft") return { cycleNumber: cycle.number, status: "draft" };
  if (cycle.startedAt === undefined || cycle.expectedEndAt === undefined || cycle.expectedEndAt <= now) return undefined;
  const { timezone } = cycle.configuration;
  return { cycleNumber: cycle.number, status: "approved", start: localDateOf(cycle.startedAt, timezone), end: localDateOf(cycle.expectedEndAt - 1, timezone) };
}

async function planOutcomes(ctx: QueryCtx, instanceId: string, targets: readonly ProductionTarget[], from: number, now: number) {
  const contents = (status: "proposed" | "approved", since: number) =>
    ctx.db
      .query("plannedContents")
      .withIndex("by_instance_status_publishAt", (q) => (status === "approved" ? q.eq("instanceId", instanceId).eq("status", status).gte("publishAt", since) : q.eq("instanceId", instanceId).eq("status", status)))
      .take(CAP + 1);
  const plan = (status: "draft" | "approved") =>
    ctx.db.query("contentPlans").withIndex("by_instance_status", (q) => q.eq("instanceId", instanceId).eq("status", status)).order("desc").first();
  // A content is planned for after its creation: older planned publication times hold nothing planned in the window.
  const [proposed, approved, draft, lastApproved] = await Promise.all([contents("proposed", 0), contents("approved", from), plan("draft"), plan("approved")]);
  const period = await planPeriodOf(ctx, draft ?? lastApproved, now);
  // The contents of a plan still being checked await nobody yet (ADR-111).
  const checking = await ctx.db.query("contentPlans").withIndex("by_instance_status", (q) => q.eq("instanceId", instanceId).eq("status", "checking")).first();
  const waiting = checking ? proposed.filter((content) => content.planId !== checking._id) : proposed;
  const latestCycle = await ctx.db.query("strategicCycles").withIndex("by_instance_number", (q) => q.eq("instanceId", instanceId)).order("desc").first();
  const planned = (rows: Doc<"plannedContents">[]) => ({ value: rows.filter((content) => content.createdAt >= from).length, capped: rows.length > CAP });
  const pending = planned(waiting);
  const accepted = planned(approved);
  return {
    metrics: [
      metric("Awaiting approval", "to approve", counted(waiting)),
      metric("Planned", "planned", { value: pending.value + accepted.value, capped: pending.capped || accepted.capped }),
      metric("Approved", "approved", accepted),
      metric("Not approved yet", "pending", pending),
    ],
    plan: {
      period,
      ...(latestCycle ? { latestCycleNumber: latestCycle.number } : {}),
      targets: targets.map(({ contentType, quantity }) => ({ format: contentType, quantity })),
    },
  };
}

/** Whether the user approved the Mission's output in the window: the `ReviewApproved` event, written once. */
async function approvedSince(ctx: QueryCtx, mission: Doc<"missions">, from: number): Promise<boolean> {
  const approval = await ctx.db
    .query("events")
    .withIndex("by_instance_event", (q) => q.eq("instanceId", mission.instanceId).eq("eventId", `ReviewApproved:${mission._id}`))
    .first();
  return approval !== null && approval.ts >= from;
}

async function createOutcomes(ctx: QueryCtx, instanceId: string, from: number, now: number) {
  const typeOf = missionTypesOf(ctx, instanceId);
  const read = creativeMissionReader(ctx, instanceId, CAP, creativeMissionsOf(ctx, instanceId, typeOf));
  const [toValidate, todo, doing, approved, done, { waiting }, record] = await Promise.all([
    read("to_validate"),
    read("todo"),
    read("doing"),
    // An approval precedes the Mission's last update, so these hold every approval of the window.
    read("approved", from),
    read("done", from),
    contentsToCreate(ctx, instanceId, now),
    loopRecordOf(ctx, instanceId),
  ]);
  const timezone = await projectTimezoneOf(ctx, instanceId);
  // Create is apart from Publish: an approved output counts, published or not.
  const candidates = [...approved.missions, ...done.missions];
  const inWindow = await Promise.all(candidates.map((mission) => approvedSince(ctx, mission, from)));
  const outputs = candidates.filter((_, index) => inWindow[index]);
  const formats = await Promise.all(outputs.map(async (mission) => (await typeOf(mission))?.publish?.kind ?? mission.type));
  return {
    metrics: [
      metric("To validate", "to validate", { value: toValidate.missions.length, capped: toValidate.capped }),
      metric("In production", "in production", { value: todo.missions.length + doing.missions.length, capped: todo.capped || doing.capped }),
      metric("Approved", "approved", { value: outputs.length, capped: approved.capped || done.capped }),
    ],
    create: {
      byFormat: breakdown(formats, { limit: formats.length }),
      missed: waiting.filter(missedBy(now)).length,
    },
  };
}

/** What each Analytics Adapter reports: its primary figure, its rates, then its other counters. */
function providersOf(summary: AnalyticsSummary, installed: ReadonlyArray<{ id: string; icon?: string }>): LoopProvider[] {
  return summary.adapters.map(({ adapter, name, primary, metrics, groups }) => {
    // A level that is not derived cannot be added up across Publications.
    const rank = (entry: (typeof metrics)[number]) => (entry.key === primary ? 0 : entry.derive ? 1 : 2);
    const shown = metrics.filter((entry) => entry.type === "counter" || entry.derive).sort((a, b) => rank(a) - rank(b)).slice(0, PROVIDER_FIGURES);
    const totals = aggregateMetrics(metrics, groups.map((group) => group.metrics));
    const icon = installed.find((entry) => entry.id === adapter)?.icon;
    return { name, ...(icon ? { icon } : {}), metrics: shown.map(({ key, label, format }) => ({ label, format, value: totals[key] ?? null })) };
  });
}

async function deliveryOutcomes(ctx: QueryCtx, instanceId: string, from: number, now: number) {
  const window = { from, to: now };
  const [published, scheduled, failed, snapshots] = await Promise.all([
    publicationsInWindow(ctx, instanceId, window, SCAN_LIMIT),
    publicationsIn(ctx, instanceId, "scheduled", CAP + 1),
    publicationsIn(ctx, instanceId, "failed", CAP + 1),
    ctx.db.query("performanceSnapshots").withIndex("by_instance_and_takenAt", (q) => q.eq("instanceId", instanceId).gte("takenAt", from)).order("desc").take(SCAN_LIMIT),
  ]);
  const summary = await summarizeProject(ctx, instanceId, window, { scanned: published });
  const upcoming = scheduled.filter((publication) => (publication.scheduledAt ?? 0) > now);
  const measured = new Set(snapshots.filter((snapshot) => Object.keys(snapshot.metrics as object).length > 0).map((snapshot) => snapshot.publicationId));
  return {
    metrics: {
      publish: [
        metric("Published", "published", { value: published.inWindow.length, capped: published.scanLimited }),
        metric("Scheduled", "scheduled", counted(upcoming)),
        metric("Failed", "failed", counted(failed.filter((publication) => publication.updatedAt >= from))),
      ],
      measure: [metric("Publications measured", "measured", { value: measured.size, capped: snapshots.length >= SCAN_LIMIT })],
    },
    publish: {
      byChannel: breakdown(published.inWindow.map(({ found, platform }) => (found ? channelLabel(found.channel) : platform)), { limit: published.inWindow.length }),
      nextAt: upcoming.length > 0 ? Math.min(...upcoming.map((publication) => publication.scheduledAt!)) : undefined,
    },
    measure: { providers: providersOf(summary, published.installed) },
  };
}

/** What the six phases produced; null for a Project the caller does not own. */
export const get = query({
  args: { instanceId: v.string() },
  handler: async (ctx, { instanceId }): Promise<LoopOutcomes | null> => {
    if ((await ownerIdsFor(ctx, instanceId)) === null) return null;
    const now = Date.now();
    const configuration = await strategicConfigurationFor(ctx, instanceId);
    const opening = await cycleReviewOf(ctx, instanceId);
    const days = REPORTING_DAYS;
    const from = now - days * DAY_MS;
    const [sources, learn, plan, create, delivery] = await Promise.all([
      sourceOutcomes(ctx, instanceId, from),
      learnOutcomes(ctx, instanceId, opening),
      planOutcomes(ctx, instanceId, configuration.productionTargets, from, now),
      createOutcomes(ctx, instanceId, from, now),
      deliveryOutcomes(ctx, instanceId, from, now),
    ]);
    return {
      window: { from, days },
      metrics: { ...sources.metrics, plan: plan.metrics, create: create.metrics, ...delivery.metrics, learn: [] },
      discover: sources.discover,
      plan: plan.plan,
      create: create.create,
      publish: delivery.publish,
      measure: delivery.measure,
      learn,
    };
  },
});
