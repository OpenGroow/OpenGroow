import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server.js";
import { publishDeclarationFor } from "@opengroow/agent-templates";
import { countByContentType } from "./content_plan_counts";
import { advanceChecks } from "./feasibility_checks";
import { assertRecipeCompatible } from "./mission_recipe";
import { contentTypeOf } from "./planning_reads";
import { projectProducibilityProblem } from "./producible_content";
import { parseContentPlanEnvelope, type PlannedItem } from "./content_plan_rules";
import { capabilityOfTarget, channelOf, projectPublishers, type ProjectPublisher } from "./project_publishers";
import { getTemplateRegistry } from "./template_registry";
import { openPlanOfCycle } from "./strategic_cycle_records";
import { earlierPlansOf, existingDecisionRefs } from "./strategic_decision_history";
import { checkContinuity } from "./strategic_decision_rules";

// Persistence of Content Plans (ADR-086, issue #176). One atomic mutation context: the result of a Content Planning
// Run is validated as a whole against the Project, its Strategic Cycle and the pins taken at dispatch, then written as one `draft` plan
// with its `proposed` Planned Contents, or not at all. Nothing else is written (no Mission, Publication, Recipe
// or Strategic Memory).

export type PersistPlanResult =
  | {
      ok: true;
      planId: Id<"contentPlans"> | null;
      created: boolean;
      count: number;
      uncertain: Array<{ index: number; target: string; reason: string }>;
      /** The Agent's rationale, given when the result plans nothing (no plan is stored to carry it). */
      rationale?: string;
      /** The plan is stored hidden until the Feasibility Checks of its contents end. */
      checking?: boolean;
    }
  | { ok: false; reason: "invalid_result"; message: string; errors: string[] }
  | { ok: false; reason: "draft_exists" | "superseded"; message: string };

const invalid = (errors: string[]): PersistPlanResult => ({ ok: false, reason: "invalid_result", message: errors.join(" "), errors });

/** Why a plan cannot be revalidated: its Run no longer carries the pins taken at dispatch. */
export const NO_PINS_MESSAGE = "The Run that produced this plan no longer carries its targets: reject the plan and plan again.";

/** The Run that produced a plan and the pins it carries, or null when the Run is gone or no longer carries them. */
export async function pinsOf(ctx: MutationCtx, plan: Doc<"contentPlans">): Promise<{ run: Doc<"runs">; pins: NonNullable<Doc<"runs">["contentPlanning"]> } | null> {
  const run = await ctx.db.get(plan.runId);
  return run?.contentPlanning ? { run, pins: run.contentPlanning } : null;
}

export type Resolved = { contentType: string; publishTargets: string[]; checked: boolean };

type ItemOutcome = { ok: true; value: Resolved; uncertain: Array<{ target: string; reason: string }> } | { ok: false; errors: string[] };
type ItemToResolve = Pick<PlannedItem, "missionType" | "recipeId" | "sourceId">;

/** What a Recipe and its Mission type give every item that names them, or why they are refused (without the item's position). */
type RecipeCheck =
  | { ok: true; contentType: string; platforms: readonly string[] | undefined; publishTargets: readonly string[]; sourceRequired: boolean; checked: boolean }
  | { ok: false; error: string };

/**
 * Checks items against the Project; each returns what the Core fills in, or the reasons it is refused. Within one
 * mutation the Recipe checks, the Sources and the channel capabilities are read once and shared by every item.
 */
export function itemResolver(
  ctx: MutationCtx,
  run: Doc<"runs">,
  pins: NonNullable<Doc<"runs">["contentPlanning"]>,
  publishers: readonly ProjectPublisher[],
): (item: ItemToResolve, at: string) => Promise<ItemOutcome> {
  const memo = <T>(cache: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> => {
    let value = cache.get(key);
    if (!value) cache.set(key, (value = load()));
    return value;
  };
  const recipeChecks = new Map<string, Promise<RecipeCheck>>();
  const sources = new Map<string, Promise<boolean>>();
  const capabilities = new Map<string, Promise<Awaited<ReturnType<typeof capabilityOfTarget>>>>();

  const checkRecipe = (recipeIdText: string, missionType: string): Promise<RecipeCheck> => memo(recipeChecks, `${recipeIdText}\u0000${missionType}`, async () => {
    const recipeId = ctx.db.normalizeId("productionRecipes", recipeIdText);
    const recipe = recipeId ? await ctx.db.get(recipeId) : null;
    if (!recipe || recipe.instanceId !== run.instanceId) return { ok: false, error: "recipeId does not name a Recipe of this Project." };
    if (recipe.missionType !== missionType) return { ok: false, error: `the Recipe is written for Mission type "${recipe.missionType}", not "${missionType}".` };
    const problem = await projectProducibilityProblem(ctx, run.instanceId, recipe.templateId, missionType);
    if (problem) return { ok: false, error: problem.message };
    // The one Recipe Compatibility rule of Mission creation: same Project, Template and Mission type, and the type is creative.
    try {
      await assertRecipeCompatible(ctx, { instanceId: run.instanceId, templateId: recipe.templateId, type: missionType, pinnedVersion: undefined, recipeId: recipe._id });
    } catch (error) {
      return { ok: false, error: `${error instanceof Error ? error.message : "the Recipe is not compatible"}.` };
    }
    const manifest = (await getTemplateRegistry(ctx).resolve(run.instanceId, recipe.templateId))?.manifest;
    const manifestType = manifest?.missionTypes?.find((entry) => entry.type === missionType);
    // Both are declared: the Mission type is producible.
    const declaration = publishDeclarationFor(manifest, missionType)!;
    const pinned = pins.targets.find((entry) => entry.contentType === declaration.kind);
    if (!pinned) return { ok: false, error: `Content Type "${declaration.kind}" has no Production target.` };
    return {
      ok: true, contentType: declaration.kind, platforms: declaration.platforms, publishTargets: pinned.publishTargets,
      sourceRequired: contentTypeOf(manifestType, manifest?.contextProviders).sourceRequired,
      checked: manifestType?.feasibility !== undefined,
    };
  });

  const isProjectSource = (sourceIdText: string) => memo(sources, sourceIdText, async () => {
    const sourceId = ctx.db.normalizeId("sources", sourceIdText);
    const source = sourceId ? await ctx.db.get(sourceId) : null;
    return source !== null && source.instanceId === run.instanceId;
  });

  return async (item, at) => {
    const recipe = await checkRecipe(item.recipeId, item.missionType);
    if (!recipe.ok) return { ok: false, errors: [`${at}: ${recipe.error}`] };

    const errors: string[] = [];
    if (recipe.sourceRequired && item.sourceId === undefined) errors.push(`${at}: Mission type "${item.missionType}" needs a Source (sourceId).`);
    if (item.sourceId !== undefined && !(await isProjectSource(item.sourceId))) errors.push(`${at}: sourceId does not name a Source of this Project.`);

    // The destinations are the user's pinned ones for this Content Type; a channel removed since is left out.
    const publishTargets: string[] = [];
    const uncertain: Array<{ target: string; reason: string }> = [];
    for (const target of recipe.publishTargets) {
      const found = channelOf(publishers, target);
      if (!found) continue;
      publishTargets.push(target);
      const capability = await memo(capabilities, `${target}\u0000${recipe.contentType}\u0000${(recipe.platforms ?? []).join(",")}`,
        () => capabilityOfTarget(ctx, found, recipe.contentType, recipe.platforms));
      if (capability.level === "unsupported") errors.push(`${at}: ${capability.reason} (channel "${target}").`);
      else if (capability.level === "uncertain") uncertain.push({ target, reason: capability.reason ?? "" });
    }
    // A content is never kept without a destination: every pinned channel may have been removed since dispatch.
    if (publishTargets.length === 0) errors.push(`${at}: no Publish target of Content Type "${recipe.contentType}" is available any more.`);
    return errors.length > 0 ? { ok: false, errors } : { ok: true, value: { contentType: recipe.contentType, publishTargets, checked: recipe.checked }, uncertain };
  };
}

/** Writes one `proposed` Planned Content, to check when its Mission type declares a Feasibility Check. */
export async function insertContent(
  ctx: MutationCtx,
  run: Doc<"runs">,
  planId: Id<"contentPlans">,
  item: Omit<PlannedItem, "decision"> & { decisionId: string },
  resolved: Resolved,
  now: number,
): Promise<void> {
  await ctx.db.insert("plannedContents", {
    ownerId: run.ownerId, instanceId: run.instanceId, planId, contentType: resolved.contentType, missionType: item.missionType,
    recipeId: ctx.db.normalizeId("productionRecipes", item.recipeId)!,
    ...(item.sourceId !== undefined ? { sourceId: ctx.db.normalizeId("sources", item.sourceId)! } : {}),
    publishTargets: resolved.publishTargets, title: item.title, brief: item.brief,
    cycleDay: item.cycleDay, plannedTime: item.plannedTime,
    decisionId: item.decisionId, rationale: item.rationale, status: "proposed", createdAt: now,
    ...(resolved.checked ? { feasibility: { status: "pending" as const } } : {}),
  });
}

/**
 * Validates and persists the result of a Content Planning Run. Idempotent: the plan already persisted for the Run is
 * returned, and a Run already completed (an empty result creates no plan) changes nothing. The same mutation
 * checks the cycle is still preparing and has no draft, then inserts, so two concurrent completions cannot produce
 * two drafts of a cycle.
 */
export async function persistContentPlan(ctx: MutationCtx, run: Doc<"runs">, envelope: unknown): Promise<PersistPlanResult> {
  const pins = run.contentPlanning;
  if (!pins) return invalid(["The Run carries no Strategic Cycle."]);
  const existing = await ctx.db.query("contentPlans").withIndex("by_instance_run", (q) => q.eq("instanceId", run.instanceId).eq("runId", run._id)).first();
  if (existing) return { ok: true, planId: existing._id, created: false, count: 0, uncertain: [] };
  if (run.status === "completed") return { ok: true, planId: null, created: false, count: 0, uncertain: [] };

  // A Run of a preparation that ended (approved, cancelled) continues nothing (ADR-108).
  const cycle = await ctx.db.get(pins.strategicCycleId);
  if (cycle?.status !== "preparing") {
    return { ok: false, reason: "superseded", message: `Cycle #${cycle?.number ?? "?"} is no longer being prepared: this result is not kept.` };
  }
  const parsed = parseContentPlanEnvelope(envelope, cycle.configuration);
  if (!parsed.ok) return invalid(parsed.errors);
  const { rationale, decisions, items } = parsed.value;
  // Continuity with the reference plan (issue #419): refused with its reasons, so a retry can fix them.
  const { reference } = await earlierPlansOf(ctx, cycle);
  const known = await existingDecisionRefs(ctx, run.instanceId, decisions.flatMap((d) => d.follows));
  const discontinuities = checkContinuity(decisions, reference && { cycleNumber: reference.cycle.number, decisions: reference.plan.decisions }, (ref) => known.has(ref));
  if (discontinuities.length > 0) return invalid(discontinuities);
  if (items.length === 0) return { ok: true, planId: null, created: false, count: 0, uncertain: [], rationale };

  if (await openPlanOfCycle(ctx, cycle._id)) {
    return { ok: false, reason: "draft_exists", message: `A draft Content Plan of Cycle #${cycle.number} is waiting for review: approve or reject it before a new one is planned.` };
  }

  const publishers = await projectPublishers(ctx, run.instanceId);
  const errors: string[] = [];
  const resolved: Resolved[] = [];
  const uncertain: Array<{ index: number; target: string; reason: string }> = [];
  const resolve = itemResolver(ctx, run, pins, publishers);
  for (const [index, item] of items.entries()) {
    const outcome = await resolve(item, `items[${index}]`);
    if (outcome.ok) {
      resolved.push(outcome.value);
      uncertain.push(...outcome.uncertain.map((entry) => ({ index, ...entry })));
    } else errors.push(...outcome.errors);
  }
  if (errors.length === 0) {
    for (const [contentType, count] of countByContentType(resolved)) {
      const target = pins.targets.find((entry) => entry.contentType === contentType)?.target ?? 0;
      if (count > target) errors.push(`Content Type "${contentType}": ${count} contents proposed but the cycle's target is ${target}.`);
    }
  }
  if (errors.length > 0) return invalid(errors);

  const now = Date.now();
  // Contents to check keep the draft hidden until their checks end (ADR-111).
  const checking = resolved.some((entry) => entry.checked);
  const planId = await ctx.db.insert("contentPlans", {
    ownerId: run.ownerId, instanceId: run.instanceId, runId: run._id, strategicCycleId: cycle._id,
    rationale, decisions, status: checking ? "checking" : "draft", createdAt: now,
  });
  for (const [index, item] of items.entries()) {
    await insertContent(ctx, run, planId, { ...item, decisionId: item.decision }, resolved[index]!, now);
  }
  if (checking) await advanceChecks(ctx, planId);
  return { ok: true, planId, created: true, count: items.length, uncertain, ...(checking ? { checking } : {}) };
}
