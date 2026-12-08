import { productionTargetsOf, type PlanningOptions } from "@opengroow/protocol/content-planning-config";
import { utcDateOf } from "@opengroow/protocol/content-planning-pins";
import { START_FIXES } from "@opengroow/protocol/marketing-loop";
import type { LoopItem, LoopOperation, LoopPhaseView } from "@opengroow/protocol/loop-view";
import type { Doc } from "./_generated/dataModel.js";
import type { QueryCtx } from "./_generated/server.js";
import type { publishingMissionTypesOf } from "./content_planning_jobs.js";
import { CURRENT_MS, phaseView } from "./loop_phase_facts.js";
import { loopSettingsOf, publicationAtOf } from "./marketing_loop_jobs.js";
import { getTemplateRegistry } from "./template_registry.js";

// The Produce phase (ADR-100): Production Start, the creative Missions and the approval of their deliverables.

type MissionTypes = Awaited<ReturnType<typeof publishingMissionTypesOf>>;
type Status = Doc<"missions">["status"];

const PAGE = 50;
const SHOWN_CONTENTS = 20;
const HOUR_MS = 3_600_000;

/** A format of the production targets (any producible one when none is set) needs a Mission type and its Recipe. */
async function missingToProduce(ctx: QueryCtx, instanceId: string, planningConfig: unknown, options: PlanningOptions, types: MissionTypes): Promise<LoopItem[]> {
  const producible = types.filter((type) => type.problem === null);
  const targeted = productionTargetsOf(planningConfig).map((target) => target.contentType);
  const formats = targeted.length > 0 ? targeted : options.formats;
  if (formats.length === 0) return [{ message: "No active Agent can produce content to publish.", path: "agents" }];

  const missing: LoopItem[] = [];
  for (const format of formats) {
    const ofFormat = producible.filter((type) => type.format === format);
    if (ofFormat.length === 0) {
      missing.push({ message: `No active Agent can produce ${format}.`, path: "agents" });
      continue;
    }
    const recipes = await Promise.all(ofFormat.map((type) =>
      ctx.db.query("productionRecipes").withIndex("by_instance_target", (q) => q.eq("instanceId", instanceId).eq("templateId", type.templateId).eq("missionType", type.missionType)).take(PAGE),
    ));
    if (!recipes.flat().some((recipe) => recipe.withdrawnAt === undefined)) missing.push({ message: `No Production Recipe for ${format}.`, path: "recipes" });
  }
  return missing;
}

/** The creative Missions the loop is doing now: older failures and approvals are history. */
async function currentMissions(ctx: QueryCtx, instanceId: string, now: number) {
  const registry = getTemplateRegistry(ctx);
  const templates = new Map<string, ReturnType<typeof registry.resolve>>();
  const creative = async (mission: Doc<"missions">) => {
    if (!templates.has(mission.templateId)) templates.set(mission.templateId, registry.resolve(instanceId, mission.templateId));
    const template = await templates.get(mission.templateId);
    return template?.manifest.missionTypes?.find((type) => type.type === mission.type)?.kind === "creative";
  };
  const read = async (status: Status, since = 0) => {
    const rows = await ctx.db
      .query("missions")
      .withIndex("by_instance_status_updated", (q) => q.eq("instanceId", instanceId).eq("status", status).gte("updatedAt", since))
      .order("desc")
      .take(PAGE);
    const kept = await Promise.all(rows.map(creative));
    return rows.filter((_, index) => kept[index]);
  };
  const since = now - CURRENT_MS;
  const [todo, doing, toValidate, blocked, failed, approved, done] = await Promise.all([
    read("todo"), read("doing"), read("to_validate"), read("blocked", since), read("failed", since), read("approved", since), read("done", since),
  ]);
  const all = [todo, doing, toValidate, blocked, failed, approved, done].flat();
  return { running: [...todo, ...doing], toValidate, stuck: [...blocked, ...failed], approved, lastAt: all.length > 0 ? Math.max(...all.map((m) => m.updatedAt)) : undefined };
}

/** The approved contents of the last 30 days and to come that are not produced: refused, missed, then upcoming. */
async function contentsToProduce(ctx: QueryCtx, instanceId: string, now: number) {
  const rows = await ctx.db
    .query("plannedContents")
    .withIndex("by_instance_status_plannedAt", (q) => q.eq("instanceId", instanceId).eq("status", "approved").gte("plannedAt", utcDateOf(now - CURRENT_MS)))
    .take(500);
  return { waiting: rows.filter((content) => !content.production), produced: rows.filter((content) => content.production) };
}

export async function producePhase(
  ctx: QueryCtx,
  { instanceId, record, planningConfig, options, types, now }: {
    instanceId: string;
    record: Doc<"marketingLoops"> | null;
    planningConfig: unknown;
    options: PlanningOptions;
    types: MissionTypes;
    now: number;
  },
): Promise<{ view: LoopPhaseView; contents: Doc<"plannedContents">[]; approvedMissions: Doc<"missions">[] }> {
  const [missing, missions, { waiting: toProduce, produced }] = await Promise.all([
    missingToProduce(ctx, instanceId, planningConfig, options, types),
    currentMissions(ctx, instanceId, now),
    contentsToProduce(ctx, instanceId, now),
  ]);
  const settings = loopSettingsOf(record);
  const missed = (content: Doc<"plannedContents">) => publicationAtOf(content, settings) <= now;
  // Nothing retries a Missed content (ADR-100): its refused start is no longer an error to act on.
  const refused = toProduce.filter((content) => content.startError && !missed(content));
  const blockers: LoopItem[] = [
    ...refused.map((content) => ({
      message: `"${content.title}" could not start: ${content.startError!.message}`,
      path: content.startError!.fix ? START_FIXES[content.startError!.fix].path : "content-plans",
    })),
    ...missions.stuck.map((mission) => ({
      message: `"${mission.name ?? "A Mission"}" ${mission.status === "failed" ? "failed" : "is blocked"}.`,
      path: `missions/${mission._id}`,
    })),
  ];
  const approvals = missions.toValidate.length;
  const waiting = approvals > 0
    ? [{ message: `${approvals} ${approvals === 1 ? "deliverable is" : "deliverables are"} waiting for your approval.`, path: approvals === 1 ? `missions/${missions.toValidate[0]!._id}` : "missions" }]
    : [];

  const nextStarts = toProduce
    .filter((content) => !content.autoStartExcluded)
    .map((content) => publicationAtOf(content, settings) - settings.leadTimeHours * HOUR_MS)
    .filter((at) => at > now);
  const startedAt = produced.map((content) => content.production!.startedAt);
  const producers = [...new Set(types.filter((type) => type.problem === null).map((type) => type.agentName))];
  const operations: LoopOperation[] = [
    {
      id: "production-start",
      name: "Production Start",
      kind: settings.automation ? "automatic" : "manual",
      performers: [],
      trigger: { when: settings.automation ? `${settings.leadTimeHours} hours before each publication date` : "When you start it" },
      lastAt: startedAt.length > 0 ? Math.max(...startedAt) : undefined,
      nextAt: settings.automation && nextStarts.length > 0 ? Math.min(...nextStarts) : undefined,
      path: "content-plans",
    },
    { id: "creative-missions", name: "Creative Missions", kind: "mission", performers: producers, trigger: { when: "At Production Start" }, lastAt: missions.lastAt, path: "missions" },
    { id: "deliverable-approval", name: "Deliverable approval", kind: "manual", performers: [], trigger: { when: "When a Mission delivers" }, path: "missions" },
  ];

  const rank = (content: Doc<"plannedContents">) => (missed(content) ? 1 : content.startError ? 0 : 2);
  const contents = [...toProduce].sort((a, b) => rank(a) - rank(b) || a.plannedAt.localeCompare(b.plannedAt)).slice(0, SHOWN_CONTENTS);
  return {
    view: phaseView({ phase: "produce", operations, missing, blockers, waiting, running: missions.running.length > 0 }),
    contents,
    approvedMissions: missions.approved,
  };
}
