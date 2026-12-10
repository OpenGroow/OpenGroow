import { renameStoredRecipeParameters } from "@opengroow/agent-templates/recipe-file-migration";
import { computePackageDigest } from "./template_registry_store";
import { imageDocsOf } from "./template_image_store.js";
import {
  Migrations,
  runToCompletion,
  type MigrationFunctionReference,
} from "@convex-dev/migrations";
import { v } from "convex/values";
import { components, internal } from "./_generated/api";
import { internalAction, internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { cancelQueuedCommand, enqueueCommand } from "./commands";
import { RUNTIME_OPENCLAW_EXEC, RUNTIME_OPENCLAW_EXEC_CANCEL, RUNTIME_WORKSPACE_FILE_DELETE_BATCH } from "@opengroow/protocol";
import schema from "./schema";
import { isSingleJobType } from "@opengroow/protocol/marketing-loop";
import { adoptSingleType } from "./marketing_loop_jobs.js";
import { MAX_GENERATION_SOURCES, isReadableSource } from "./recipe_generation_shared.js";
import { describe as describeHubPackage } from "./hub_package_kinds";
import { pauseUntilRecipeValidated } from "./schedule_recipes.js";
import { latestValidation } from "./recipe_validation_reads.js";
import { latestVersion } from "./production_recipe_reads.js";
import { RECIPE_WITHDRAWN } from "./schedule_reasons.js";
import { provisionCurrentTemplate } from "./bundled_recipes";
import { isTemplateVersionRunnable } from "@opengroow/agent-templates/schema-version";
import { sourcePerformanceOf } from "./source_performance.js";

export const migrations = new Migrations(components.migrations, { schema });

/**
 * Issue #537: the `enrich_observations` Mission type no longer exists. Deletes
 * those Missions together with everything the schema hangs off them: their
 * Runs (`runs.by_mission`) and those Runs' reconcile events
 * (`runReconcileEvents.by_run_created`). Other Missions, and Runs without a
 * Mission (SourceJob executions), are untouched. Idempotent.
 */
export const deleteEnrichObservationsMissions = migrations.define({
  table: "missions",
  migrateOne: async (ctx, mission) => {
    if (mission.type !== "enrich_observations") return;
    const runs = await ctx.db
      .query("runs")
      .withIndex("by_mission", (q) => q.eq("missionId", mission._id))
      .collect();
    for (const run of runs) {
      const events = await ctx.db
        .query("runReconcileEvents")
        .withIndex("by_run_created", (q) => q.eq("runId", run._id))
        .collect();
      for (const event of events) await ctx.db.delete(event._id);
      await ctx.db.delete(run._id);
    }
    await ctx.db.delete(mission._id);
  },
});

/**
 * Issue #537: the sibling of `deleteEnrichObservationsMissions`, for the
 * `schedules` table. A Schedule of type `enrich_observations` would keep
 * creating Missions of a type that left the manifest, so it is deleted (the
 * schema hangs nothing else off a Schedule). On every remaining Schedule, a
 * `lastMissionId` pointing to a Mission that no longer exists (the deleted
 * `enrich_observations` Missions) is reset to undefined. Reads the Mission
 * rather than assuming the deletion ran, so it is order-independent, and it
 * is idempotent. Registered after the Missions migration.
 */
export const cleanEnrichObservationsSchedules = migrations.define({
  table: "schedules",
  migrateOne: async (ctx, schedule) => {
    if (schedule.type === "enrich_observations") {
      await ctx.db.delete(schedule._id);
      return;
    }
    if (schedule.lastMissionId && !(await ctx.db.get(schedule.lastMissionId))) {
      await ctx.db.patch(schedule._id, { lastMissionId: undefined });
    }
  },
});

/** Deletes Runs, `take` at a time as `nextRuns` hands them over, with their reconcile events. */
async function deleteRunsWithEvents(ctx: MutationCtx, nextRuns: (take: number) => Promise<Doc<"runs">[]>): Promise<void> {
  for (;;) {
    const runs = await nextRuns(100);
    if (runs.length === 0) return;
    for (const run of runs) {
      for (;;) {
        const events = await ctx.db.query("runReconcileEvents").withIndex("by_run_created", (q) => q.eq("runId", run._id)).take(100);
        if (events.length === 0) break;
        for (const event of events) await ctx.db.delete(event._id);
      }
      await ctx.db.delete(run._id);
    }
  }
}

const RETIRED_SOURCE_MISSION_TYPES = new Set([
  "score",
  "routing",
  "score_observation",
  "plan_observation_production",
]);

/**
 * Issue #601: Sources can carry both the old technical routing Mission and the
 * real producing Mission. Keep the producing Mission as the single active
 * pointer, and clear the two obsolete claim fields. A technical pointer with
 * no surviving producing Mission is discarded.
 */
export const migrateLegacySourceMissionReferences = migrations.define({
  table: "sources",
  migrateOne: async (ctx, source) => {
    const delegate = source.delegateMissionId ? await ctx.db.get(source.delegateMissionId) : null;
    const production = source.productionMissionId ? await ctx.db.get(source.productionMissionId) : null;
    const productionIsRetired = production ? RETIRED_SOURCE_MISSION_TYPES.has(production.type) : false;
    const nextProduction = delegate ?? (productionIsRetired ? null : production);
    await ctx.db.patch(source._id, {
      productionMissionId: nextProduction?._id,
      scoreMissionId: undefined,
      delegateMissionId: undefined,
    });
  },
});

/** Issue #601: delete technical Source Missions and all dependent Run records. */
export const deleteLegacySourceMissions = migrations.define({
  table: "missions",
  migrateOne: async (ctx, mission) => {
    if (!RETIRED_SOURCE_MISSION_TYPES.has(mission.type)) return;
    await deleteRunsWithEvents(ctx, (take) => ctx.db.query("runs").withIndex("by_mission", (q) => q.eq("missionId", mission._id)).take(take));
    await ctx.db.delete(mission._id);
  },
});

const LEGACY_WORKSPACE_FILES = [
  "score.md",
  "routing.md",
  "score_observation.md",
  "plan_observation_production.md",
  "enrich_observations.md",
];

export const listLegacyWorkspaceCleanupBatch = internalQuery({
  args: { cursor: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const page = await ctx.db.query("projectAgents").paginate({ numItems: 100, cursor: args.cursor ?? null });
    return {
      ids: page.page.filter((agent) => agent.workspaceKey && agent.legacyWorkspaceCleanupAt === undefined).map((agent) => agent._id),
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
  },
});

export const queueLegacyWorkspaceCleanupBatch = internalMutation({
  args: { id: v.id("projectAgents") },
  handler: async (ctx, args) => {
    const agent = await ctx.db.get(args.id);
    if (!agent?.workspaceKey || agent.legacyWorkspaceCleanupAt !== undefined) return true;
    const page = await ctx.db.query("runs").withIndex("by_instance_template_created", (q) =>
      q.eq("instanceId", agent.instanceId).eq("templateId", agent.templateId),
    ).paginate({ numItems: 100, cursor: agent.legacyWorkspaceCleanupCursor ?? null });
    const filePaths = [
      ...(agent.legacyWorkspaceCleanupCursor === undefined ? LEGACY_WORKSPACE_FILES : []),
      ...page.page.flatMap((run) => [`runs/${run._id}.md`, `runs/${run._id}.json`]),
    ];
    await enqueueCommand(ctx, {
      instanceId: agent.instanceId,
      type: RUNTIME_WORKSPACE_FILE_DELETE_BATCH,
      payload: { workspaceKey: agent.workspaceKey, filePaths },
    });
    if (page.isDone) {
      await ctx.db.patch(args.id, { legacyWorkspaceCleanupAt: Date.now(), legacyWorkspaceCleanupCursor: undefined });
      return true;
    }
    await ctx.db.patch(args.id, { legacyWorkspaceCleanupCursor: page.continueCursor });
    return false;
  },
});

export const cleanupLegacyWorkspaceArtifacts = internalAction({
  args: {},
  handler: async (ctx) => {
    let cursor: string | undefined;
    for (;;) {
      const batch = await ctx.runQuery(internal.migrations.listLegacyWorkspaceCleanupBatch, { cursor });
      if (batch.ids.length > 0) {
        for (const id of batch.ids) {
          let done = false;
          while (!done) {
            done = await ctx.runMutation(internal.migrations.queueLegacyWorkspaceCleanupBatch, { id });
          }
        }
      }
      if (batch.isDone) break;
      cursor = batch.continueCursor;
    }
  },
});

// Append each breaking schema change's migration here. The bootstrap
// sequence (apps/convex/docker/bootstrap/entrypoint.sh) calls `runAll`
// after every `npx convex deploy`, so self-hosters never run a migration
// command themselves — the next `docker compose up` picks up whatever a
// OpenGroow developer added to this list.
// Retiring the `insights` table (issue #485) is deliberately absent from this
// list. `migrations.define` types its `table` against `schema`, so a table can
// only be drained while it is still declared — once it leaves `schema.ts` its
// documents are simply orphaned: unreachable from every query, unvalidated,
// costing only storage. Draining first would have meant shipping the deletion
// across two releases for no correctness gain. If those rows ever need to
// actually go, re-declare `insights` in `schema.ts`, append a delete-all
// migration here, then remove the table again in the following release.
//
/**
 * Two Agent Templates were renamed: `video` -> `video-demo` and
 * `moneyprinterturbo-agent` -> `moneyprinterturbo`. Every row that stores the
 * old Template id (`templateId`) is rewritten. Idempotent: rows already on a
 * new id are untouched.
 * `openclawAgentName` (and `runs.agentName`, copied from it) is deliberately
 * NOT rewritten: it names the agent registered in the OpenClaw gateway, which
 * keeps the old name until the Agent is re-activated (activation registers the
 * new one and sets `openclawAgentName` itself). Rewriting it earlier would make
 * Missions of already-active Agents dispatch to an agent the gateway does not
 * know.
 */
const RENAMED_TEMPLATE_IDS: Record<string, string> = {
  video: "video-demo",
  "moneyprinterturbo-agent": "moneyprinterturbo",
};

const RENAMED_CAROUSEL_TEMPLATE_IDS: Record<string, string> = {
  "carousel-mcp": "visual-social",
};

const renamedTemplateId = (
  id: string,
  renames: Record<string, string> = RENAMED_TEMPLATE_IDS,
): string => renames[id] ?? id;

export const renameTemplateIdsInProjectAgents = migrations.define({
  table: "projectAgents",
  migrateOne: async (ctx, row) => {
    const templateId = renamedTemplateId(row.templateId);
    if (templateId !== row.templateId) await ctx.db.patch(row._id, { templateId });
  },
});

export const renameTemplateIdsInMissions = migrations.define({
  table: "missions",
  migrateOne: async (ctx, row) => {
    const templateId = renamedTemplateId(row.templateId);
    if (templateId !== row.templateId) await ctx.db.patch(row._id, { templateId });
  },
});

export const renameTemplateIdsInJobs = migrations.define({
  table: "jobs",
  migrateOne: async (ctx, row) => {
    const templateId = renamedTemplateId(row.templateId);
    if (templateId !== row.templateId) await ctx.db.patch(row._id, { templateId });
  },
});

export const renameTemplateIdsInSchedules = migrations.define({
  table: "schedules",
  migrateOne: async (ctx, row) => {
    const templateId = renamedTemplateId(row.templateId);
    if (templateId !== row.templateId) await ctx.db.patch(row._id, { templateId });
  },
});

export const renameTemplateIdsInSources = migrations.define({
  table: "sources",
  migrateOne: async (ctx, row) => {
    const templateId = renamedTemplateId(row.templateId);
    if (templateId !== row.templateId) await ctx.db.patch(row._id, { templateId });
  },
});

export const renameTemplateIdsInRuns = migrations.define({
  table: "runs",
  migrateOne: async (ctx, row) => {
    const templateId = renamedTemplateId(row.templateId);
    if (templateId !== row.templateId) await ctx.db.patch(row._id, { templateId });
  },
});

/**
 * The `carousel-mcp` Template became `visual-social` (the MCP server it talks
 * to is still called `carousel-mcp`). Same rewrite as the migrations above, as
 * separate migrations because those have already run and are tracked by name.
 * As above, `openclawAgentName` / `runs.agentName` keep the gateway's old
 * `carousel-mcp` agent name until the Agent is re-activated.
 */
export const renameCarouselTemplateIdInProjectAgents = migrations.define({
  table: "projectAgents",
  migrateOne: async (ctx, row) => {
    const templateId = renamedTemplateId(row.templateId, RENAMED_CAROUSEL_TEMPLATE_IDS);
    if (templateId !== row.templateId) await ctx.db.patch(row._id, { templateId });
  },
});

export const renameCarouselTemplateIdInMissions = migrations.define({
  table: "missions",
  migrateOne: async (ctx, row) => {
    const templateId = renamedTemplateId(row.templateId, RENAMED_CAROUSEL_TEMPLATE_IDS);
    if (templateId !== row.templateId) await ctx.db.patch(row._id, { templateId });
  },
});

export const renameCarouselTemplateIdInJobs = migrations.define({
  table: "jobs",
  migrateOne: async (ctx, row) => {
    const templateId = renamedTemplateId(row.templateId, RENAMED_CAROUSEL_TEMPLATE_IDS);
    if (templateId !== row.templateId) await ctx.db.patch(row._id, { templateId });
  },
});

export const renameCarouselTemplateIdInSchedules = migrations.define({
  table: "schedules",
  migrateOne: async (ctx, row) => {
    const templateId = renamedTemplateId(row.templateId, RENAMED_CAROUSEL_TEMPLATE_IDS);
    if (templateId !== row.templateId) await ctx.db.patch(row._id, { templateId });
  },
});

export const renameCarouselTemplateIdInSources = migrations.define({
  table: "sources",
  migrateOne: async (ctx, row) => {
    const templateId = renamedTemplateId(row.templateId, RENAMED_CAROUSEL_TEMPLATE_IDS);
    if (templateId !== row.templateId) await ctx.db.patch(row._id, { templateId });
  },
});

export const renameCarouselTemplateIdInRuns = migrations.define({
  table: "runs",
  migrateOne: async (ctx, row) => {
    const templateId = renamedTemplateId(row.templateId, RENAMED_CAROUSEL_TEMPLATE_IDS);
    if (templateId !== row.templateId) await ctx.db.patch(row._id, { templateId });
  },
});

/**
 * ADR-091: existing Projects get the Bundled Recipes of their current Template versions. Idempotent (the one
 * provisioning function): a Project already provisioned, or on a version below schemaVersion 2 (which ships none,
 * and is provisioned when it applies the update), is left as it is.
 */
export const provisionBundledRecipes = migrations.define({
  table: "installedTemplates",
  // Each runnable row parses a whole package: keep the batches small.
  batchSize: 10,
  migrateOne: async (ctx, installed) => {
    // An outdated version ships no recipes: decided from the stored manifest, before any package file is read.
    if (!installed.current || !isTemplateVersionRunnable(installed.manifest)) return;
    await provisionCurrentTemplate(ctx, installed.projectId, installed.templateId);
  },
});

/** Keep former catalogue Recipes as editable Custom Recipes, with their original identities and history. */
export const retireRecipeCatalogue = migrations.define({
  table: "productionRecipes",
  migrateOne: async (ctx, row) => {
    if (row.provided !== undefined || row.withdrawnAt !== undefined || row.isDefault !== undefined) {
      await ctx.db.patch(row._id, { provided: undefined, withdrawnAt: undefined, isDefault: undefined });
    }
  },
});

/** Native Recipe Versions carry their contract identity on the validation record. */
export const retireRecipeVersionTag = migrations.define({
  table: "productionRecipeVersions",
  migrateOne: async (ctx, row) => {
    const parent = row.instructions === "" ? await ctx.db.get(row.recipeId) : null;
    const fallback = parent?.provided && parent.description;
    if (row.schemaVersion !== undefined || fallback) {
      await ctx.db.patch(row._id, { schemaVersion: undefined, ...(fallback ? { instructions: fallback } : {}) });
    }
  },
});

/** A proprietary acceptance cannot authorize a production with a native tool. Preserve the historical verdict date and issues. */
export const retireRecipeValidationTag = migrations.define({
  table: "recipeVersionValidations",
  migrateOne: async (ctx, row) => {
    if (row.schemaVersion !== undefined || (row.status === "accepted" && row.fingerprint === undefined)) {
      await ctx.db.patch(row._id, {
        schemaVersion: undefined,
        status: row.status === "accepted" && row.fingerprint === undefined ? "stale" : row.status,
      });
    }
  },
});

/** Keep manually resumed Schedules paused. Wait for native revalidation when the current version lost its old acceptance. */
export const retireRecipeScheduleState = migrations.define({
  table: "schedules",
  migrateOne: async (ctx, schedule) => {
    if (schedule.pausedReason === RECIPE_WITHDRAWN) {
      await ctx.db.patch(schedule._id, { pausedReason: undefined });
      return;
    }
    if (schedule.status !== "active" || !schedule.recipeId) return;
    const version = await latestVersion(ctx, schedule.recipeId);
    if (!version) return;
    const record = await latestValidation(ctx, schedule.recipeId, version.version);
    if (record?.status === "stale" && record.fingerprint === undefined) await pauseUntilRecipeValidated(ctx, schedule);
  },
});

/** The retired server cache has no readers. Native discovery has its own cache and fingerprints. */
export const clearRetiredRecipeSchemaCache = migrations.define({
  table: "recipeSchemaCache",
  migrateOne: (ctx, row) => ctx.db.delete(row._id),
});

const RUN_SETTLED =new Set(["completed", "failed", "cancelled"]);

/**
 * ADR-088: a Recipe Generation Run is pinned to its input (an idea and Sources), not to a Creative Family. A Run
 * still in flight (or about to be retried from) keeps working: the family it was pinned to is resolved into its
 * readable Sources, newest first, at most 25. A settled Run keeps its result and gets no Sources: the inspiration of
 * past generations is not rebuilt. Idempotent: a pin without `familyId` that already has `sourceIds` is left alone.
 */
export const stripRecipeGenerationFamily = migrations.define({
  table: "runs",
  migrateOne: async (ctx, run) => {
    if (!("recipeGeneration" in run) || !run.recipeGeneration) return;
    const { familyId, sourceIds, ...rest } = run.recipeGeneration;
    if (familyId === undefined && sourceIds !== undefined) return;
    let pinned = sourceIds ?? [];
    if (familyId !== undefined && !RUN_SETTLED.has(run.status)) {
      const rows = await ctx.db
        .query("sources")
        .withIndex("by_instance_owner_creativeFamily_createdAt", (q) => q.eq("instanceId", run.instanceId).eq("ownerId", run.ownerId).eq("creativeFamilyId", familyId))
        .order("desc")
        .take(500);
      pinned = rows.filter(isReadableSource).slice(0, MAX_GENERATION_SOURCES).map((source) => source._id);
    }
    await ctx.db.patch(run._id, { recipeGeneration: { ...rest, sourceIds: pinned } });
  },
});

/**
 * ADR-089: Source routing is gone, and with it everything a Source carried to be produced: the day's pick, its
 * routing decision, the producer chosen by hand and the production pointers. Clears them from every Source; the
 * Missions that were created stay as they are. Idempotent. The fields leave the schema once this has run.
 */
export const dropSourceProduction = migrations.define({
  table: "sources",
  migrateOne: async (ctx, source) => {
    if (
      source.selectedAt === undefined && source.producedAt === undefined && source.publishedAt === undefined &&
      source.productionMissionId === undefined && source.routing === undefined && source.routeTo === undefined
    ) return;
    await ctx.db.patch(source._id, {
      selectedAt: undefined, producedAt: undefined, publishedAt: undefined, productionMissionId: undefined, routing: undefined, routeTo: undefined,
    });
  },
});

/**
 * ADR-089: deletes the `source_routing` Jobs (one per Source Agent) with their Runs and those Runs' reconcile
 * events, since no code runs or reads them any more. Missions are untouched. Idempotent.
 */
export const deleteSourceRoutingJobs = migrations.define({
  table: "jobs",
  migrateOne: async (ctx, job) => {
    if (job.type !== "source_routing") return;
    await deleteRunsWithEvents(ctx, (take) => ctx.db.query("runs").withIndex("by_job", (q) => q.eq("jobId", job._id)).take(take));
    await ctx.db.delete(job._id);
  },
});

/**
 * ADR-072: a Publisher package is looked up by `provides` (its adapter id),
 * from its `meta`. Packages installed before either field existed have
 * neither, and would read as not installed: both are derived again from the
 * package's stored files, as the install derives them. A package whose files
 * cannot be described is left as it is (reinstalling it fixes it). Idempotent.
 */
export const describeHubPackages = migrations.define({
  table: "hubPackages",
  migrateOne: async (ctx, row) => {
    if (row.kind !== "publisher" || (row.meta && row.provides)) return;
    const files = await ctx.db.query("hubPackageFiles").withIndex("by_package", (q) => q.eq("hubPackageId", row._id)).collect();
    let described;
    try {
      described = describeHubPackage("publisher", files.map(({ path, content }) => ({ path, content })));
    } catch {
      return;
    }
    await ctx.db.patch(row._id, described);
  },
});

/** Rename stored package files before the strict reader rebuilds installed Templates. */
export const renameInstalledRecipeParameters = migrations.define({
  table: "installedTemplates",
  migrateOne: async (ctx, template) => {
    const files = await ctx.db.query("templateFiles").withIndex("by_installed_template", (q) => q.eq("installedTemplateId", template._id)).collect();
    let changed = false;
    const updated = [];
    for (const file of files) {
      const content = file.path.startsWith("recipes/") && file.path.endsWith(".yml") ? renameStoredRecipeParameters(file.content) : file.content;
      if (content !== file.content) {
        await ctx.db.patch(file._id, { content });
        changed = true;
      }
      updated.push({ path: file.path, content });
    }
    if (changed) await ctx.db.patch(template._id, { digest: await computePackageDigest(updated, await imageDocsOf(ctx, template._id)) });
  },
});

/** Apply only the Recipe file rename to an already-running development deployment. */
export const migrateInstalledRecipeParameters = internalAction({
  args: {},
  handler: async (ctx): Promise<null> => {
    await runToCompletion(ctx, components.migrations, internal.migrations.renameInstalledRecipeParameters);
    return null;
  },
});

/**
 * ADR-097: a Project runs one Job per single type. Stores which one (the oldest active, else the oldest), pauses the
 * other active ones and records them for the Marketing Loop page. Schedules and histories are untouched. Idempotent.
 */
export const chooseLoopJobs = migrations.define({
  table: "jobs",
  migrateOne: async (ctx, job) => {
    if (isSingleJobType(job.type)) await adoptSingleType(ctx, job.instanceId, job.type);
  },
});

/** ADR-101: Source Scoring is removed. Clears the stored scores and the retired score Mission claim of every Source. Idempotent. */
export const clearSourceScores = migrations.define({
  table: "sources",
  migrateOne: async (ctx, source) => {
    if (source.scoring === undefined && source.scoreMissionId === undefined) return;
    await ctx.db.patch(source._id, { scoring: undefined, scoreMissionId: undefined });
  },
});

/**
 * ADR-101: retire one scoring Run and its events in bounded transactions. Runtime cancellations are
 * queued durably because self-hosted bootstrap completes before the Broker starts.
 */
export const purgeSourceScoringBatch = internalMutation({
  args: {},
  handler: async (ctx): Promise<{ done: boolean }> => {
    const job = await ctx.db.query("jobs")
      .withIndex("by_type_state_nextRun", (q) => q.eq("type", "source_scoring"))
      .first();
    if (!job) return { done: true };

    const run = await ctx.db.query("runs").withIndex("by_job", (q) => q.eq("jobId", job._id)).first();
    if (!run) {
      await ctx.db.delete(job._id);
      return { done: false };
    }

    if (run.status === "pending" || run.status === "dispatching" || run.status === "running" || run.status === "awaiting_job") {
      const command = run.dispatchCommandId ? await ctx.db.get(run.dispatchCommandId) : null;
      const neverSent = command?.type === RUNTIME_OPENCLAW_EXEC ? await cancelQueuedCommand(ctx, command) : false;
      if (!neverSent && (command || run.status !== "pending")) {
        await enqueueCommand(ctx, {
          instanceId: run.instanceId,
          type: RUNTIME_OPENCLAW_EXEC_CANCEL,
          payload: { sessionId: run.sessionKey, preventStart: true },
        });
      }
      await ctx.db.patch(run._id, { status: "cancelled", updatedAt: Date.now() });
      // Keep cancellation and Run cleanup in separate transactions. A large
      // command and its Run can each use up to 1 MiB of the read budget.
      return { done: false };
    }

    const events = await ctx.db.query("runReconcileEvents").withIndex("by_run_created", (q) => q.eq("runId", run._id)).take(8);
    for (const event of events) await ctx.db.delete(event._id);
    if (events.length < 8) await ctx.db.delete(run._id);
    return { done: false };
  },
});

/** ADR-101: removes the scoring choice from every Marketing Loop; the other choices stay. Idempotent. */
export const dropLoopScoringChoice = migrations.define({
  table: "marketingLoops",
  migrateOne: async (ctx, loop) => {
    if (loop.chosenJobs.source_scoring === undefined) return;
    const { source_scoring: _retired, ...chosenJobs } = loop.chosenJobs;
    await ctx.db.patch(loop._id, { chosenJobs });
  },
});

/**
 * ADR-102: writes the Source Performance of every Source, derived from its analysis as every write of `analysis` now
 * does. A Source whose stored performance is already the derived one is left as it is. Idempotent.
 */
export const backfillSourcePerformance = migrations.define({
  table: "sources",
  migrateOne: async (ctx, source) => {
    const performance = sourcePerformanceOf(source.analysis);
    const canonical = (value: object | undefined) => (value === undefined ? undefined : JSON.stringify(Object.entries(value).sort()));
    if (canonical(source.performance) === canonical(performance)) return;
    await ctx.db.patch(source._id, { performance });
  },
});

const PENDING_MIGRATIONS: MigrationFunctionReference[] = [
  internal.migrations.deleteEnrichObservationsMissions,
  internal.migrations.cleanEnrichObservationsSchedules,
  internal.migrations.migrateLegacySourceMissionReferences,
  internal.migrations.deleteLegacySourceMissions,
  internal.migrations.renameTemplateIdsInProjectAgents,
  internal.migrations.renameTemplateIdsInMissions,
  internal.migrations.renameTemplateIdsInJobs,
  internal.migrations.renameTemplateIdsInSchedules,
  internal.migrations.renameTemplateIdsInSources,
  internal.migrations.renameTemplateIdsInRuns,
  internal.migrations.renameCarouselTemplateIdInProjectAgents,
  internal.migrations.renameCarouselTemplateIdInMissions,
  internal.migrations.renameCarouselTemplateIdInJobs,
  internal.migrations.renameCarouselTemplateIdInSchedules,
  internal.migrations.renameCarouselTemplateIdInSources,
  internal.migrations.renameCarouselTemplateIdInRuns,
  internal.migrations.describeHubPackages,
  internal.migrations.stripRecipeGenerationFamily,
  internal.migrations.dropSourceProduction,
  internal.migrations.deleteSourceRoutingJobs,
  internal.migrations.renameInstalledRecipeParameters,
  internal.migrations.provisionBundledRecipes,
  internal.migrations.retireRecipeVersionTag,
  internal.migrations.retireRecipeCatalogue,
  internal.migrations.retireRecipeValidationTag,
  internal.migrations.retireRecipeScheduleState,
  internal.migrations.clearRetiredRecipeSchemaCache,
  internal.migrations.chooseLoopJobs,
  internal.migrations.clearSourceScores,
  internal.migrations.dropLoopScoringChoice,
  internal.migrations.backfillSourcePerformance,
];

// `migrations.runSerially` (mutation-only) just schedules batches to run
// asynchronously via the Convex scheduler — it returns as soon as the first
// batch is enqueued, not once every migration has finished. The bootstrap
// script needs `npx convex run migrations:runAll` to only exit once
// migrations are actually done, so the rest of the stack never starts
// against a partially migrated schema. `runToCompletion` (action-only) polls
// each migration's own batches to a terminal state before returning, so we
// run the pending list sequentially through it instead.
export const runAll = internalAction({
  args: {},
  handler: async (ctx) => {
    // Drain in separate transactions and wait before advancing bootstrap.
    while (!(await ctx.runMutation(internal.migrations.purgeSourceScoringBatch, {})).done) {
      // The next transaction continues from the first remaining Job/Run.
    }
    for (const migration of PENDING_MIGRATIONS) {
      await runToCompletion(ctx, components.migrations, migration);
    }
    await ctx.runAction(internal.migrations.cleanupLegacyWorkspaceArtifacts, {});
    return null;
  },
});

// Never add this to PENDING_MIGRATIONS — it exists solely so
// test/migrations.test.ts can prove the developer-authored-migration path
// (issue #267's acceptance criteria) actually runs to completion end to end,
// the same way a real migration appended to the list above would.
export const exampleMigrationForTests = migrations.define({
  table: "missions",
  migrateOne: async (ctx, mission) => {
    if (mission.name === undefined) {
      await ctx.db.patch(mission._id, { name: "untitled" });
    }
  },
});
