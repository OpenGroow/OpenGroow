import type { Doc, Id } from "./_generated/dataModel.js";
import type { QueryCtx } from "./_generated/server.js";
import { boundedLimit } from "./planning_reads.js";
import { MAX_GENERATION_SOURCES, isReadableSource, runningGenerationRun, standaloneSourceIds } from "./recipe_generation_shared.js";
import { latestVersion } from "./production_recipe_reads.js";
import { originOf } from "./production_recipes.js";

// The Internal MCP's reads for a Standalone Run (ADR-087, ticket #190; ADR-103): a Recipe Generation or a Family
// Suggestion. Read-only. The pinned Sources come from the Agent's running Standalone Run, never from arguments.

type Scope = { instanceId: string; templateId: string };

const GENERATION_SOURCES_DEFAULT_LIMIT = 10;

const NOT_RUNNING = "This tool is only available while a Standalone Run (a Recipe Generation or a Family Suggestion) is running for this Agent.";
const OUTSIDE_PIN = "That Source is not readable: it is not a ready, non-excluded Source given to this generation or suggestion.";

type Pin = { sourceIds: Id<"sources">[]; ownerId: string };

/** The Agent's running Standalone Run (one at a time, ADR-087); throws when `required` and there is none. */
export async function pinnedGeneration(ctx: Pick<QueryCtx, "db">, scope: Scope, options: { required: true }): Promise<Pin>;
export async function pinnedGeneration(ctx: Pick<QueryCtx, "db">, scope: Scope, options: { required: false }): Promise<Pin | undefined>;
export async function pinnedGeneration(ctx: Pick<QueryCtx, "db">, scope: Scope, options: { required: boolean }): Promise<Pin | undefined> {
  const run = await runningGenerationRun(ctx, scope.instanceId, scope.templateId);
  if (run) return { sourceIds: standaloneSourceIds(run), ownerId: run.ownerId };
  if (options.required) throw new Error(NOT_RUNNING);
  return undefined;
}

/** The Sources given to the generation that are still readable (a Source may have been excluded since). */
async function readableGivenSources(ctx: Pick<QueryCtx, "db">, scope: Scope, pin: Pin) {
  const rows = await Promise.all(pin.sourceIds.map((id) => ctx.db.get(id)));
  return rows.filter((s): s is Doc<"sources"> => s !== null && s.instanceId === scope.instanceId && isReadableSource(s));
}

export async function listGenerationSources(ctx: Pick<QueryCtx, "db">, scope: Scope, args: Record<string, unknown>) {
  const pin = await pinnedGeneration(ctx, scope, { required: true });
  const limit = boundedLimit(args.limit, GENERATION_SOURCES_DEFAULT_LIMIT, MAX_GENERATION_SOURCES);
  const offset = args.cursor === undefined ? 0 : Number(args.cursor);
  if (!Number.isInteger(offset) || offset < 0) throw new Error("cursor is not valid: pass the nextCursor of a previous page.");

  // Newest first: the owner chose these Sources, none is preferred for a score (ADR-101).
  const kept = (await readableGivenSources(ctx, scope, pin)).sort((a, b) => b.capturedAt - a.capturedAt);

  const page = kept.slice(offset, offset + limit);
  const next = offset + page.length;
  return {
    sources: page.map((s) => ({
      sourceId: s._id as string,
      label: s.label,
      origin: s.origin,
      capturedAt: s.capturedAt,
      ...(s.marketing?.summary ? { summary: s.marketing.summary } : {}),
      // The mechanic, so a Family Suggestion classifies a batch without one get_source per Source (ADR-103).
      ...(s.marketing?.contentPatterns?.length ? { contentPatterns: s.marketing.contentPatterns } : {}),
      ...(s.marketing?.reproducibleElements?.length ? { reproducibleElements: s.marketing.reproducibleElements } : {}),
      ...(s.performance ? { performance: s.performance } : {}),
    })),
    total: kept.length,
    ...(next < kept.length ? { nextCursor: String(next) } : {}),
  };
}

export async function getSource(ctx: Pick<QueryCtx, "db">, scope: Scope, args: Record<string, unknown>) {
  const pin = await pinnedGeneration(ctx, scope, { required: true });
  const id = typeof args.sourceId === "string" ? ctx.db.normalizeId("sources", args.sourceId) : null;
  const source = id ? await ctx.db.get(id) : null;
  if (!source || !id || source.instanceId !== scope.instanceId || !pin.sourceIds.includes(id) || !isReadableSource(source)) throw new Error(OUTSIDE_PIN);
  return {
    sourceId: source._id as string,
    label: source.label,
    origin: source.origin,
    status: source.status,
    capturedAt: source.capturedAt,
    analysis: source.analysis,
    marketing: source.marketing,
  };
}

/**
 * A recipe and one of its versions. During a Recipe Generation, its Starting Recipe is returned at the version pinned
 * at the start (ADR-104), under `startingVersion`, even when a newer version was saved since; any other recipe at its
 * latest version.
 */
export async function getProductionRecipe(ctx: QueryCtx, scope: Scope, args: Record<string, unknown>) {
  const id = typeof args.recipeId === "string" ? ctx.db.normalizeId("productionRecipes", args.recipeId) : null;
  const recipe = id ? await ctx.db.get(id) : null;
  if (!recipe || recipe.instanceId !== scope.instanceId) throw new Error("Production Recipe not found.");
  const identity = {
    recipeId: recipe._id as string,
    name: recipe.name,
    description: recipe.description,
    templateId: recipe.templateId,
    missionType: recipe.missionType,
    ...originOf(recipe),
  };
  const view = (version: Doc<"productionRecipeVersions">) => ({
    version: version.version, prompt: version.prompt, technicalRecipe: version.technicalRecipe, instructions: version.instructions, constraints: version.constraints, createdAt: version.createdAt,
  });
  const run = await runningGenerationRun(ctx, scope.instanceId, scope.templateId);
  const starting = run && "recipeGeneration" in run ? run.recipeGeneration?.startingRecipe : undefined;
  if (starting && starting.recipeId === recipe._id) {
    const pinned = await ctx.db.get(starting.versionId);
    if (!pinned) throw new Error("The Starting Recipe's version was deleted: this generation cannot continue.");
    return { ...identity, startingVersion: view(pinned) };
  }
  const version = await latestVersion(ctx, recipe._id);
  return { ...identity, latestVersion: version ? view(version) : null };
}
