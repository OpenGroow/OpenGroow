import { v } from "convex/values";
import type { capabilityFor } from "@opengroow/publisher-sdk";
import { publishDeclarationFor } from "@opengroow/agent-templates";
import type { Doc, Id } from "./_generated/dataModel";
import { query, type MutationCtx, type QueryCtx } from "./_generated/server.js";
import { readOwnerId } from "./instance_ownership";
import { decisionRef, localDateOf } from "@opengroow/protocol/strategic-cycle";
import { plannedClockOf } from "./marketing_loop_jobs";
import { projectTimezoneOf } from "./project_timezone";
import { countByContentType } from "./content_plan_counts";
import { capabilityOfTarget, channelOf, projectPublishers, type ProjectPublisher, type PublisherChannelEntry } from "./project_publishers";
import { getTemplateRegistry } from "./template_registry";
import { draftStaleReasonOf } from "./strategic_decision_history";
import { isUnderCheck } from "./feasibility_rules";
import { publicationsOfMission } from "./cycle_cancellation";
import { contentOutcome } from "./late_publication";
import type { UnmetTarget } from "./unmet_targets";

// Dashboard reads of Content Plans (ADR-086, issue #179): the current draft with its Planned Contents, then the
// history. Owner-scoped and read-only; the mutations of review (edit, approve, reject) are added next to these.
// Nothing derived is stored: Publisher compatibility and the references of the plan's decisions are computed here.

const HISTORY_LIMIT = 50;

/**
 * A plan with its Strategic Cycle (ADR-108): the cycle's number and duration, and once approved its first and last
 * local days (`periodStart`, `periodEnd`). A draft has no dates: its cycle starts at approval. Its Strategic decisions
 * carry the reference later plans follow them by (`C4-d2`, issue #419).
 */
export async function planView(ctx: QueryCtx, plan: Doc<"contentPlans">) {
  const { _id, rationale, status, createdAt, approvedAt, rejectedAt } = plan;
  const cycle = await ctx.db.get(plan.strategicCycleId);
  const dated = cycle?.startedAt !== undefined && cycle.expectedEndAt !== undefined && (status === "approved" || status === "cancelled");
  return {
    _id, rationale, status, createdAt, approvedAt, rejectedAt, cancelledAt: plan.cancelledAt,
    decisions: plan.decisions.map((d) => ({ ...d, ref: cycle ? decisionRef(cycle.number, d.id) : d.id })),
    cycle: cycle ? { id: cycle._id, number: cycle.number, status: cycle.status, durationDays: cycle.configuration.cycleDurationDays } : null,
    ...(dated ? { periodStart: localDateOf(cycle.startedAt!, cycle.configuration.timezone), periodEnd: localDateOf(cycle.expectedEndAt! - 1, cycle.configuration.timezone) } : {}),
  };
}

/** Every Planned Content of a plan, whatever its status. */
export const contentsOf = (ctx: QueryCtx | MutationCtx, planId: Id<"contentPlans">) => ctx.db.query("plannedContents").withIndex("by_plan", (q) => q.eq("planId", planId)).collect();

/** A channel's display label: `@handle` (stored profile, else the key's part after the service), the bare name when it is not a handle (e.g. a repository). */
export function channelLabel(channel: PublisherChannelEntry): string {
  const colon = channel.target.indexOf(":");
  const handle = channel.channelProfile ?? (colon >= 0 ? channel.target.slice(colon + 1) : undefined);
  if (!handle) return channel.channelName ?? channel.target;
  return handle.includes("/") ? handle : `@${handle}`;
}

/** Memoizes an async lookup by key for the lifetime of one read, so a plan of many items reads each document once. */
function memoized<K, V>(load: (key: K) => Promise<V>): (key: K) => Promise<V> {
  const cache = new Map<K, Promise<V>>();
  return (key) => {
    let found = cache.get(key);
    if (!found) {
      found = load(key);
      cache.set(key, found);
    }
    return found;
  };
}

const byPlannedDate = (a: Doc<"plannedContents">, b: Doc<"plannedContents">) =>
  a.cycleDay - b.cycleDay || a.plannedTime.localeCompare(b.plannedTime) || a.createdAt - b.createdAt;

/** The Planned Contents of a plan as the dashboard shows them (by date): what they reference is read once per distinct document. */
export async function contentViews(ctx: QueryCtx, rows: readonly Doc<"plannedContents">[], publishers: readonly ProjectPublisher[]) {
  const instanceOf = <T extends { instanceId: string }>(instanceId: string, doc: T | null) => (doc && doc.instanceId === instanceId ? doc : null);
  const recipeOf = memoized((recipeId: Id<"productionRecipes">) => ctx.db.get(recipeId));
  const sourceOf = memoized((sourceId: Id<"sources">) => ctx.db.get(sourceId));
  const missionOf = (missionId: Id<"missions">) => ctx.db.get(missionId);
  const timezoneOf = memoized((instanceId: string) => projectTimezoneOf(ctx, instanceId));
  const registry = getTemplateRegistry(ctx);
  const templateOf = memoized((key: string) => {
    const [instanceId, templateId] = JSON.parse(key) as [string, string];
    return registry.resolve(instanceId, templateId);
  });
  const capabilityOf = memoized((key: string) => {
    const [target, contentType, platforms] = JSON.parse(key) as [string, string, string[] | null];
    const found = channelOf(publishers, target)!;
    return capabilityOfTarget(ctx, found, contentType, platforms ?? undefined);
  });
  return await Promise.all(rows.map((content) => contentView(content, publishers, { instanceOf, recipeOf, sourceOf, missionOf, timezoneOf, templateOf, capabilityOf })));
}

type ViewLookups = {
  instanceOf: <T extends { instanceId: string }>(instanceId: string, doc: T | null) => T | null;
  recipeOf: (id: Id<"productionRecipes">) => Promise<Doc<"productionRecipes"> | null>;
  sourceOf: (id: Id<"sources">) => Promise<Doc<"sources"> | null>;
  missionOf: (id: Id<"missions">) => Promise<Doc<"missions"> | null>;
  timezoneOf: (instanceId: string) => Promise<string>;
  templateOf: (key: string) => Promise<Awaited<ReturnType<ReturnType<typeof getTemplateRegistry>["resolve"]>>>;
  capabilityOf: (key: string) => Promise<ReturnType<typeof capabilityFor>>;
};

/** What a Planned Content shows: its references resolved by name, and its destinations re-checked against the Publishers. */
async function contentView(content: Doc<"plannedContents">, publishers: readonly ProjectPublisher[], lookups: ViewLookups) {
  const { instanceOf, recipeOf, sourceOf, missionOf, timezoneOf, templateOf, capabilityOf } = lookups;
  const recipe = instanceOf(content.instanceId, await recipeOf(content.recipeId));
  const [source, template] = await Promise.all([
    content.sourceId ? sourceOf(content.sourceId).then((doc) => instanceOf(content.instanceId, doc)) : null,
    recipe ? templateOf(JSON.stringify([content.instanceId, recipe.templateId])) : null,
  ]);
  const declaration = publishDeclarationFor(template?.manifest, content.missionType);

  const publishTargets = [];
  for (const target of content.publishTargets) {
    const found = channelOf(publishers, target);
    if (!found) {
      publishTargets.push({ target, uncertain: false, unavailable: true });
      continue;
    }
    const { channel, publisher } = found;
    const identity = { service: channel.channelService, adapter: publisher.adapter, label: channelLabel(channel) };
    const capability = await capabilityOf(JSON.stringify([target, content.contentType, declaration?.platforms ?? null]));
    publishTargets.push(
      capability.level === "uncertain" ? { target, uncertain: true, reason: capability.reason ?? "", ...identity }
      : capability.level === "unsupported" ? { target, uncertain: false, unsupported: true, reason: capability.reason ?? "", ...identity }
      : { target, uncertain: false, ...identity },
    );
  }
  const { _id, instanceId, missionType, title, brief, decisionId, rationale, status, production, startError, feasibility, editRefusal } = content;
  return {
    // What production reuses (the payload) stays on the server.
    ...(feasibility ? { feasibility: { status: feasibility.status, ...(feasibility.summary ? { summary: feasibility.summary } : {}), ...(feasibility.reason ? { reason: feasibility.reason } : {}) } } : {}),
    editRefusal,
    // A started content whose Mission is gone can be started again by hand (ADR-100).
    missionDeleted: production !== undefined && (await missionOf(production.missionId)) === null,
    instanceId, startError,
    // An approved content not started by then is "Missed" (ADR-100).
    publicationAt: content.publishAt,
    cycleDay: content.cycleDay,
    ...plannedClockOf(content, await timezoneOf(instanceId)),
    timezone: await timezoneOf(instanceId),
    _id, contentType: content.contentType, missionType, title, brief, decisionId, rationale, status, production, publishTargets,
    recipe: recipe ? { id: recipe._id, name: recipe.name } : null,
    source: source ? { id: source._id, label: source.label } : null,
  };
}

/** The Project's draft Content Plan with its decisions, its contents (by date) and quantities by Content Type, or null. */
export const current = query({
  args: { instanceId: v.string() },
  handler: async (ctx, args) => {
    if ((await readOwnerId(ctx, args.instanceId)) === null) return null;
    const draft = await ctx.db.query("contentPlans").withIndex("by_instance_status", (q) => q.eq("instanceId", args.instanceId).eq("status", "draft")).first();
    if (!draft) return null;
    const publishers = await projectPublishers(ctx, args.instanceId);
    const rows = (await contentsOf(ctx, draft._id)).sort(byPlannedDate);
    const contents = await contentViews(ctx, rows, publishers);
    // A removed proposal is kept (shown struck) but counts toward nothing.
    const live = rows.filter((row) => row.status !== "rejected");
    const byContentType = countByContentType(live);
    const cycle = await ctx.db.get(draft.strategicCycleId);
    return {
      ...(await planView(ctx, draft)),
      // Why the draft cannot be approved until it is regenerated (issue #418), or null.
      stale: cycle ? await draftStaleReasonOf(ctx, cycle, draft) : null,
      contents,
      quantities: [...byContentType].map(([contentType, count]) => ({ contentType, count })),
    };
  },
});

/** The Project's approved and rejected plans, newest first (the draft is shown by `current`). */
export const history = query({
  args: { instanceId: v.string() },
  handler: async (ctx, args) => {
    if ((await readOwnerId(ctx, args.instanceId)) === null) return [];
    const plans: Doc<"contentPlans">[] = [];
    for (const status of ["approved", "cancelled", "rejected", "superseded"] as const) {
      plans.push(...(await ctx.db.query("contentPlans").withIndex("by_instance_status", (q) => q.eq("instanceId", args.instanceId).eq("status", status)).order("desc").take(HISTORY_LIMIT)));
    }
    plans.sort((a, b) => b.createdAt - a.createdAt);
    return await Promise.all(
      plans.slice(0, HISTORY_LIMIT).map(async (plan) => {
        const contents = await contentsOf(ctx, plan._id);
        const count = (status: string) => contents.filter((content) => content.status === status).length;
        return { ...(await planView(ctx, plan)), counts: { total: contents.length, approved: count("approved"), rejected: count("rejected") } };
      }),
    );
  },
});

/**
 * The Planned Contents of one plan (by date, removed and rejected ones included) for the read-only history view, or
 * null. Each Unmet target says why (issue #421).
 */
export const planDetail = query({
  args: { planId: v.id("contentPlans") },
  handler: async (ctx, args) => {
    const plan = await ctx.db.get(args.planId);
    if (!plan || (await readOwnerId(ctx, plan.instanceId)) === null) return null;
    const publishers = await projectPublishers(ctx, plan.instanceId);
    const rows = (await contentsOf(ctx, plan._id)).sort(byPlannedDate);
    const views = await contentViews(ctx, rows, publishers);
    const cycle = await ctx.db.get(plan.strategicCycleId);
    return await Promise.all(
      views.map(async (view, index) => {
        const production = rows[index]!.production;
        const mission = production ? await ctx.db.get(production.missionId) : null;
        // The one Unmet rule (a published content is never one, even when its Mission was stopped afterwards).
        const unmet = plan.status === "approved" && cycle
          ? contentOutcome(rows[index]!, mission ? await publicationsOfMission(ctx, mission._id) : [], cycle, mission, Date.now()).unmet
          : undefined;
        // A check still running when the plan was decided never ends: it is not shown.
        const { feasibility: _underCheck, ...shown } = view;
        const kept = plan.status !== "draft" && isUnderCheck(rows[index]!) ? shown : view;
        return { ...kept, ...(unmet ? { unmet } : {}) } as typeof view & { unmet?: UnmetTarget };
      }),
    );
  },
});
