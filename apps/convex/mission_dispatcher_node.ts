"use node";

import { technicalRecipeKeyProblem } from "@opengroow/agent-templates/technical-recipe-keys";
import { productionVersionRefusal } from "./mission_dispatcher/production";
import { renderPublishableSection } from "./publishable";
import { composeAgentsMd } from "./mission_dispatcher/compose_agents_md";
import { flattenRequirementFields, openClawAgentSlug, publishDeclarationFor, renderRunContext, SOURCE_PROVIDER, type AgentTemplate } from "@opengroow/agent-templates";
import { productionServerNames } from "./project_agents/mcp_servers";
import { internalAction } from "./_generated/server.js";
import type { ActionCtx } from "./_generated/server.js";
import type { FunctionReturnType } from "convex/server";
import { internal } from "./_generated/api.js";
import type { Id } from "./_generated/dataModel";
import {
  RUNTIME_OPENCLAW_EXEC,
  RUNTIME_WORKSPACE_FILE_READ,
} from "@opengroow/protocol";
import { buildMissionContext } from "./mission_dispatcher/mission_context";
import { decideReconciliation, type ReconcileDecision } from "./mission_dispatcher/reconciliation";
import {
  appendContextProviders,
  CONTEXT_PROVIDER_RENDERERS,
  CONTEXT_PROVIDERS_REQUIRING_CONFIG,
  LEGACY_RECIPE_PROVIDER,
  renderMissionBriefSection,
  renderProductionRecipeSection,
  VALID_CONTEXT_PROVIDER_NAMES,
} from "./mission_dispatcher/context_providers";
import { renderStrategicContextSection } from "./mission_dispatcher/strategic_context";
import { getTemplateRegistry, resolveMissionTemplate, runTemplateVersion } from "./template_registry";
import {
  computeRunMaxMs,
  computeSessionBudgetMs,
  runMaxMsFromSessionBudget,
} from "./mission_dispatcher/session_budget";
import { errorMessage } from "./mission_dispatcher/error_message";
import { sharedTypesOf, writableSourcesOf } from "./source_enrichment";
import { jobRunFilePath, standaloneRunFilePath } from "./source_jobs/job_files";
import { buildSourceJobRunFile } from "./source_jobs/source_job_context";
import { pollEnrichmentJobRun, pollSourceEnrichmentRun } from "./source_jobs/enrichment_poll_node";
import { buildStrategicReviewRunFile } from "./strategic_review_jobs";
import { buildContentPlanningRunFile } from "./content_planning_dispatch";
import { parentMissionId, type RunParent } from "./run_parent";
import { runOutputsFilePath } from "./mission_dispatcher/reconciliation";
import {
  resolveMissionTypeBlockerCodes,
  resolveMissionTypeProduction,
  resolveMissionTypePublish,
} from "./mission_dispatcher/blocker_codes";
import { dispatchProductionContext, submitProduction } from "./mission_dispatcher/native_production_node";
import { enqueueCommandMutation } from "./mission_dispatcher/enqueue_command";
import { runtimeMcpServerKey } from "./internal_mcp/isolation";
import {
  pollExternalJobRun,
  normalizeExternalJobPollPayload,
} from "./mission_dispatcher/external_job_poll_node";
import {
  type ReconcileRun,
} from "./mission_dispatcher/reconcile_apply_node";

export { computeRunMaxMs, normalizeExternalJobPollPayload, errorMessage };

export const MISSION_DISPATCHER_MAX_PER_TICK = 5;

// Extra grace period, on top of a Run's own `maxMs` watchdog, given to a
// salvage read of the workspace outputs file when the openclaw exec's own
// completion signal never arrives (its OS process can hang after finishing
// its work instead of exiting — a known upstream openclaw issue). The
// workspace read is a separate, lightweight operation decoupled from the
// stuck exec, so it should resolve quickly if the runtime is still healthy;
// this only bounds the pathological case where it also never comes back.
// Widened from 120s (incident k97ejvep5pvrthwygzk6tde3b98az5bb: the Agent's
// output file landed only ~6s before the old boundary) to shrink how often
// the final-read retry in decideReconciliation gets exercised at all — the
// retry itself is the real fix, this only reduces its frequency.
const SALVAGE_READ_GRACE_MS = 180_000;

function buildOpenClawExecCommandText(args: {
  agentName: string;
  sessionKey: string;
  runFilePath: string;
  outputsFilePath: string;
  timeoutMs: number;
}): string {
  const message = `Read ${args.runFilePath}. Follow the instructions there. On completion, write the RunResult to ${args.outputsFilePath}.`;
  const timeoutSec = Math.ceil(args.timeoutMs / 1000);
  return `openclaw agent --agent ${args.agentName} --session-id ${args.sessionKey} --message "${message}" --json --timeout ${timeoutSec}`;
}

/**
 * The MCP servers a Template's sessions use. The Runtime Worker probes them
 * from the Gateway before starting the session and fails the Run with the
 * real cause when one does not answer, instead of letting the Agent work for
 * minutes and only then notice a tool is missing.
 */
function requiredMcpServers(template: AgentTemplate | null | undefined, agentName: string): string[] {
  if (!template) return [];
  // A production server is not in the Agent's runtime (ADR-094): it cannot be probed from the Gateway.
  const production = productionServerNames(template);
  return template.manifest.mcpServers
    .filter((server) => !production.has(server.name))
    .map((server) => runtimeMcpServerKey(server, agentName));
}

export const tick = internalAction({
  args: {},
  handler: async (ctx) => {
    // External Job polling loop and Agent dispatch loop are kept separate
    // (ADR-020): launching a Run in OpenClaw and polling a job handed off by
    // the Agent are distinct responsibilities. Both share the scheduler
    // infrastructure but run as independent actions so neither can block the other.
    await ctx.runAction(internal.mission_dispatcher_node.pollExternalJobs, {});
    await ctx.runAction(internal.mission_dispatcher_node.reconcileRuns, {});
    await ctx.runAction(internal.mission_dispatcher_node.dispatchPendingRuns, {});
  },
});

/**
 * External Job polling loop (ADR-020, issue #145).
 * Separate from the Agent dispatch loop: this action ONLY polls `awaiting_job`
 * runs using the Template's declared `externalJob` REST polling contract.
 * It never dispatches new Runs or reconciles `running` Runs.
 */
export const pollExternalJobs = internalAction({
  args: {},
  handler: async (ctx) => {
    const registry = getTemplateRegistry(ctx);
    const runs = await ctx.runQuery(internal.mission_dispatcher.listRunsToReconcile, {});
    const now = Date.now();
    const isTimedOut = (dispatchedAt: number | undefined, maxMs: number) =>
      dispatchedAt !== undefined && now - dispatchedAt > maxMs;

    for (const r of runs) {
      if (r.status !== "awaiting_job") continue;
      const maxMs = await computeRunMaxMs(registry, r.instanceId, r.templateId, r.missionType, r.missionPayload);
      const opts = { timedOut: isTimedOut(r.dispatchedAt, maxMs), maxMs };
      // A Standalone Run hands off no external job.
      if (r.parent.kind === "standalone") continue;
      const isSourceIngestion = r.parent.kind === "job"
        && await ctx.runQuery(internal.source_jobs.isSourceIngestionRun, { runId: r._id });
      if (isSourceIngestion) await pollSourceEnrichmentRun(ctx, r, opts);
      else if (r.parent.kind === "job"
        && await ctx.runQuery(internal.source_enrichment_jobs.isSourceEnrichmentRun, { runId: r._id })) await pollEnrichmentJobRun(ctx, r, opts);
      else if (r.parent.kind === "job"
        && (await ctx.runQuery(internal.strategic_review_jobs.isStrategicReviewRun, { runId: r._id })
          || await ctx.runQuery(internal.content_planning_dispatch.isContentPlanningRun, { runId: r._id }))) continue;
      else await pollExternalJobRun(ctx, r, opts, registry);
    }
  },
});

export const reconcileRuns = internalAction({
  args: {},
  handler: async (ctx) => {
    const runs = await ctx.runQuery(internal.mission_dispatcher.listRunsToReconcile, {});
    const now = Date.now();
    for (const r of runs) {
      try {
        await reconcileRun(ctx, r, now);
      } catch (error) {
        // One Run's reconciliation failing (e.g. a transient Convex/runtime
        // error) must not stop the rest of the tick from being processed.
        console.error(`reconcileRuns: failed to reconcile run ${r._id}: ${errorMessage(error)}`);
      }
    }
  },
});

/** What enters the decision log: Sources are data, never logged (only their count, or a handoff's position). */
function loggedDecision(decision: ReconcileDecision) {
  if (decision.type === "ingestSources") {
    return { type: "ingestSources" as const, result: decision.result, sourceCount: decision.sources.length };
  }
  if (decision.type === "persistStrategicReview") return { type: "persistStrategicReview" as const };
  if (decision.type === "persistContentPlan") return { type: "persistContentPlan" as const };
  if (decision.type === "persistRecipeProposal") return { type: "persistRecipeProposal" as const };
  if (decision.type === "persistClassificationProposal") return { type: "persistClassificationProposal" as const };
  if (decision.type === "markAwaitingJob") return { type: "markAwaitingJob" as const, job: decision.job };
  if (decision.type === "submitProduction") return { type: "submitProduction" as const, production: decision.production };
  return decision;
}

type ReconcileState = NonNullable<FunctionReturnType<typeof internal.mission_dispatcher.loadReconcileState>>;

/** Ticks a Run's decision may fail to apply (a transient error) before the Run fails. */
const MAX_APPLY_FAILURES = 3;

/**
 * Own the complete observe → decide → log → apply cycle for one Run.
 * `reconcileRuns` deliberately remains a scheduler: it only supplies the
 * current time and iterates eligible Runs. Keeping the Run locality here
 * prevents a future decision branch from being added without its persistence
 * and mutation effects.
 */
async function reconcileRun(ctx: ActionCtx, run: ReconcileRun, now: number): Promise<void> {
  const registry = getTemplateRegistry(ctx);
  const maxMs = await computeRunMaxMs(registry, run.instanceId, run.templateId, run.missionType, run.missionPayload);
  const isTimedOut = (limit: number) =>
    run.dispatchedAt !== undefined && now - run.dispatchedAt > limit;

  if (run.status === "dispatching") {
    if (isTimedOut(maxMs)) {
      await ctx.runMutation(internal.runs.markFailed, {
        runId: run._id,
        code: "timeout",
        message: `Run exceeded ${maxMs} ms`,
      });
    }
    return;
  }

  // External Job polling remains a separate loop (ADR-020).
  if (run.status === "awaiting_job") return;

  const state = await ctx.runQuery(internal.mission_dispatcher.loadReconcileState, {
    runId: run._id,
  });
  if (!state) return;

  const salvageTimedOut = isTimedOut(maxMs + SALVAGE_READ_GRACE_MS);
  const decision = decideReconciliation(
    {
      execResult: state.execResult,
      resultReadCommandId: state.resultReadCommandId as Id<"commands"> | null,
      readResult: state.readResult,
      workspaceKey: state.workspaceKey,
      timedOut: isTimedOut(maxMs),
      salvageTimedOut,
      finalReadCommandId: state.finalReadCommandId as Id<"commands"> | null,
      finalReadResult: state.finalReadResult,
      maxMs,
    },
    {
      parent: state.parent,
      sourceIngestion: state.sourceIngestion === true,
      strategicReview: state.strategicReview === true,
      contentPlanning: state.contentPlanning === true,
      recipeGeneration: state.recipeGeneration === true,
      familySuggestion: state.familySuggestion === true,
      sourceEnrichment: state.sourceEnrichment === true,
      runId: state.runId,
      missionType: state.missionType,
      skipReasons: (await registry.resolve(run.instanceId, run.templateId, runTemplateVersion(run)))
        ?.manifest.missionTypes?.find(entry => entry.type === state.missionType)?.skipReasons?.map(reason => reason.code),
      blockerCodes: await resolveMissionTypeBlockerCodes(
        registry,
        run.instanceId,
        run.templateId,
        state.missionType,
        runTemplateVersion(run),
      ),
      publish: await resolveMissionTypePublish(
        registry,
        run.instanceId,
        run.templateId,
        state.missionType,
        runTemplateVersion(run),
      ),
      production: await resolveMissionTypeProduction(
        registry,
        run.instanceId,
        run.templateId,
        state.missionType,
        runTemplateVersion(run),
      ),
      retryableFailureCount: state.retryableFailureCount,
    },
  );

  await ctx.runMutation(internal.mission_dispatcher.recordReconcileDecision, {
    runId: state.runId,
    missionId: parentMissionId(state.parent),
    decision: loggedDecision(decision),
  });

  try {
    await applyDecision(ctx, run, state, decision);
  } catch (error) {
    // A mutation applying the decision threw (a Convex limit exceeded, a bug, a transient error). Left `running`, the
    // Run would be reconciled again at every tick and fail the same way forever, with nothing shown to the user. A
    // result the Core refuses (an unknown Source, a quota exceeded) is not an exception: the mutation fails the Run
    // itself, with feedback to the Agent.
    const failures = await ctx.runMutation(internal.runs.recordApplyFailure, { runId: state.runId });
    console.error(`reconcileRuns: run ${state.runId}, ${decision.type} failed (${failures}/${MAX_APPLY_FAILURES}): ${errorMessage(error)}`);
    if (failures >= MAX_APPLY_FAILURES) {
      await ctx.runMutation(internal.runs.markFailed, {
        runId: state.runId,
        code: "result_not_persisted",
        message: `The result could not be saved: ${errorMessage(error)}`,
      });
    }
  }
}

async function applyDecision(
  ctx: ActionCtx,
  run: ReconcileRun,
  state: ReconcileState,
  decision: ReconcileDecision,
): Promise<void> {
  switch (decision.type) {
    case "wait":
      return;
    case "ingestSources":
      await ctx.runMutation(internal.runs.markCompleted, {
        runId: state.runId,
        result: decision.result,
        sources: decision.sources,
      });
      return;
    case "persistStrategicReview":
      await ctx.runMutation(internal.runs.markCompleted, {
        runId: state.runId,
        result: { status: "success", summary: "Strategic Review result received" },
        strategicReviewEnvelope: decision.envelope,
      });
      return;
    case "persistContentPlan":
      await ctx.runMutation(internal.runs.markCompleted, {
        runId: state.runId,
        result: { status: "success", summary: "Content Plan result received" },
        contentPlanEnvelope: decision.envelope,
      });
      return;
    case "persistRecipeProposal":
      // Validate the proposal's Technical Recipe (its changes applied to the Starting Recipe, ADR-104) against the
      // effective tool schema in a Node action. A key Convex cannot store (a pointer, or a key inside a new value) would
      // be refused by the transport of this very call: it is reported first, and the changes leave the envelope (MVP
      // limitation of the storage, ADR-094).
      const envelope = decision.envelope as Record<string, unknown> | undefined;
      const keyProblem = technicalRecipeKeyProblem(envelope?.technicalRecipeChanges, "technicalRecipeChanges");
      await ctx.runAction(internal.recipe_generation_node.persistProposal, {
        runId: state.runId,
        result: { status: "success", summary: "Recipe Generation result received" },
        envelope: keyProblem ? { ...envelope, technicalRecipeChanges: undefined } : decision.envelope,
        ...(keyProblem ? { keyProblem } : {}),
      });
      return;
    case "persistClassificationProposal":
      await ctx.runMutation(internal.runs.markCompleted, {
        runId: state.runId,
        result: { status: "success", summary: "Family Suggestion result received" },
        classificationProposalEnvelope: decision.envelope,
      });
      return;
    case "markFailed": {
      // A late decision racing an operator-initiated Stop (issue #482) is a
      // no-op inside `markFailed` (the Run is already `cancelled`).
      await ctx.runMutation(internal.runs.markFailed, {
        runId: state.runId,
        code: decision.code,
        message: decision.message,
        ...(decision.retryWithFeedback ? { retryWithFeedback: true } : {}),
      });
      return;
    }
    case "markFailedRetryable": {
      // The Agent's outputs.json failed the RunResult contract but the
      // invalid-output retry budget isn't exhausted (decideReconciliation):
      // resume the Mission with the error surfaced via context.md, mirroring
      // the External Job `onFail: "resume_mission"` path in
      // pollExternalJobRun/applyDecision above. Not terminal.
      await ctx.runMutation(internal.runs.markResumed, { runId: state.runId, intermediateResult: undefined });
      if (state.parent.kind === "mission") {
        await ctx.runMutation(internal.missions.resumeMissionAfterRetryableFailure, {
          missionId: state.parent.missionId,
          jobType: decision.jobType,
          error: decision.error,
          details: decision.details,
        });
      }
      return;
    }
    case "enqueueRead": {
      const enq = await ctx.runMutation(enqueueCommandMutation, {
        instanceId: state.instanceId,
        type: RUNTIME_WORKSPACE_FILE_READ,
        payload: { workspaceKey: state.workspaceKey, filePath: decision.filePath },
      });
      await ctx.runMutation(
        decision.role === "final"
          ? internal.mission_dispatcher.setFinalReadCommandId
          : internal.mission_dispatcher.setResultReadCommandId,
        { runId: state.runId, commandId: enq.commandId },
      );
      return;
    }
    case "markAwaitingJob": {
      await ctx.runMutation(internal.runs.markAwaitingJob, {
        runId: state.runId,
        job: decision.job,
        ...(decision.sources ? { sources: decision.sources } : {}),
      });
      return;
    }
    case "submitProduction":
      await submitProduction(ctx, run, state.runId, decision, state);
      return;
    case "markCompleted": {
      const { applied } = await ctx.runMutation(internal.runs.markCompleted, {
        runId: state.runId,
        result: decision.result,
      });
      // A late exec result racing an operator-initiated Stop (issue #482):
      // markCompleted no-op'd against an already-`cancelled` Run, so the
      // RunResult-derived follow-ups below must not run.
      if (!applied) return;
      return;
    }
  }
}

export const dispatchPendingRuns = internalAction({
  args: {},
  handler: async (ctx) => {
    const registry = getTemplateRegistry(ctx);
    for (let i = 0; i < MISSION_DISPATCHER_MAX_PER_TICK; i++) {
      const claimed = await ctx.runMutation(internal.runs.claimNextPending, {});
      if (!claimed) return;

      if (claimed.parent.kind === "standalone") {
        if (await ctx.runQuery(internal.family_suggestion.isFamilySuggestionRun, { runId: claimed.runId })) await dispatchFamilySuggestionRun(ctx, claimed.runId, claimed.parent);
        else await dispatchRecipeGenerationRun(ctx, claimed.runId, claimed.parent);
        continue;
      }

      if (claimed.parent.kind === "job"
        && await ctx.runQuery(internal.source_jobs.isSourceIngestionRun, { runId: claimed.runId })) {
        if (await dispatchSourceJobRun(ctx, claimed.runId, claimed.parent)) continue;
      }

      if (claimed.parent.kind === "job"
        && await ctx.runQuery(internal.source_enrichment_jobs.isSourceEnrichmentRun, { runId: claimed.runId })) {
        const inputs = await ctx.runQuery(internal.source_enrichment_jobs.loadDispatchInputs, { runId: claimed.runId });
        if (!(await dispatchJobRun(ctx, claimed.runId, claimed.parent, inputs, (loaded) => loaded.runFile))) {
          await ctx.runMutation(internal.runs.markFailed, { runId: claimed.runId, code: "dispatch_inputs_missing", message: "The Enrichment Agent or the Source is no longer available." });
        }
        continue;
      }

      if (claimed.parent.kind === "job"
        && await ctx.runQuery(internal.strategic_review_jobs.isStrategicReviewRun, { runId: claimed.runId })) {
        if (await dispatchStrategicReviewRun(ctx, claimed.runId, claimed.parent)) continue;
      }

      if (claimed.parent.kind === "job"
        && await ctx.runQuery(internal.content_planning_dispatch.isContentPlanningRun, { runId: claimed.runId })) {
        if (await dispatchContentPlanningRun(ctx, claimed.runId, claimed.parent)) continue;
      }

      const inputs = await ctx.runQuery(
        internal.mission_dispatcher.loadDispatchInputs,
        { runId: claimed.runId },
      );
      if (!inputs) {
        await ctx.runMutation(internal.runs.markFailed, {
          runId: claimed.runId,
          code: "dispatch_inputs_missing",
          message: "could not load mission/run/projectAgent",
        });
        continue;
      }

      const { mission, run, workspaceKey, config, mcpServerKeys, isolationError } = inputs;

      try {
        // Every Run of a Mission (first, retry, revision) runs on the Template
        // version the Mission was pinned to. A pinned version that is gone
        // fails the Run: running on other instructions silently is worse.
        const template = await resolveMissionTemplate(registry, mission);
        if (!template && mission.templateVersion !== undefined) {
          await ctx.runMutation(internal.runs.markFailed, {
            runId: claimed.runId,
            code: "template_version_missing",
            message: `template ${mission.templateId} version ${mission.templateVersion} is no longer installed; this Mission is pinned to it`,
          });
          continue;
        }
        const runContext = template?.manifest.runContext;

        // A `production` Run never starts while the Agent still holds the
        // production server in its runtime configuration (ADR-094): the Agent
        // could call the MCP itself with the credential.
        const declaredProduction = template?.manifest.missionTypes?.find((mt) => mt.type === mission.type)?.production;
        const versionRefusal = declaredProduction && template && productionVersionRefusal(template.manifest);
        if (versionRefusal) {
          await ctx.runMutation(internal.runs.markFailed, { runId: claimed.runId, ...versionRefusal });
          continue;
        }
        const productionServer = declaredProduction?.server;
        if (productionServer !== undefined && mcpServerKeys.includes(productionServer)) {
          await ctx.runMutation(internal.runs.markFailed, {
            runId: claimed.runId,
            code: "isolation_pending",
            message: `the Agent still holds the production server "${productionServer}" in its runtime configuration${isolationError ? `: ${isolationError}` : "; it is being removed"}. Retry once it is removed.`,
          });
          continue;
        }

        // Declarative context providers (issue #429): for each provider name
        // the Mission type declares, fetch the required data and let the pure
        // renderer append its section. The dispatcher never branches on a
        // specific templateId — only on provider name.
        //
        // A Mission type's own `contextProviders` (issue #454) takes
        // precedence over the Template-level list — a Template whose Mission
        // types have different information needs declares providers per
        // Mission type, so a Run never pays for a fetch (or fails a check) its
        // own Mission type doesn't use. The Template-level list remains the
        // fallback for a Template whose every Mission type genuinely needs the
        // same providers (Strategy's single Mission type).
        const missionTypeManifest = template?.manifest.missionTypes?.find(
          (mt) => mt.type === mission.type,
        );
        const publishDeclaration = publishDeclarationFor(template?.manifest, mission.type);
        const contextProviders =
          missionTypeManifest?.contextProviders ?? template?.manifest.contextProviders;
        // A declarative run context needs no config by itself: only a Template
        // whose Agent cannot exist without config (a required requirement)
        // refuses to dispatch on an absent one. A provider reading the Agent's
        // config (platform-account) cannot run without it either.
        const requiresConfig =
          (contextProviders ?? []).some((name) => CONTEXT_PROVIDERS_REQUIRING_CONFIG.has(name))
          || (runContext !== undefined
            && flattenRequirementFields(template?.manifest.requirements).some((field) => field.required));
        if (requiresConfig) {
          if (!config || Object.keys(config).length === 0) {
            await ctx.runMutation(internal.runs.markFailed, {
              runId: claimed.runId,
              code: "dispatch_inputs_missing",
              message: `template ${mission.templateId} requires config but projectAgent.config is absent or empty`,
            });
            continue;
          }
        }
        const { contextMd: baseMd, runMd } = buildMissionContext(mission, run);
        let contextMd = baseMd;
        if (publishDeclaration) {
          contextMd += renderPublishableSection(publishDeclaration.kind, {
            require: publishDeclaration.require,
            nativeProduction: !!declaredProduction,
          });
        }
        if (runContext) {
          contextMd += renderRunContext(runContext, {
            runId: run._id,
            config: config ?? {},
            secretConfigKeys: new Set(
              flattenRequirementFields(template?.manifest.requirements)
                .filter((field) => field.type === "password")
                .map((field) => field.key),
            ),
            payload: mission.payload as Record<string, unknown> | undefined,
            now: Date.now(),
          });
        }

        if (contextProviders && contextProviders.length > 0) {
          for (const name of contextProviders) {
            if (name !== LEGACY_RECIPE_PROVIDER && !VALID_CONTEXT_PROVIDER_NAMES.has(name)) {
              throw new Error(
                `Unknown context provider "${name}" in template "${template?.manifest.id}". ` +
                `Valid providers: ${[...VALID_CONTEXT_PROVIDER_NAMES].join(", ")}`,
              );
            }
          }
          const providerData: Record<string, unknown> = {};
          for (const name of contextProviders) {
            if (!(name in CONTEXT_PROVIDER_RENDERERS)) continue;
            if (name === "active-agents") {
              const activeAgents = await ctx.runQuery(
                internal.project_agents.listActiveByInstance,
                { instanceId: mission.instanceId },
              );
              providerData[name] = await Promise.all(activeAgents.map(async (pa) => {
                const tmpl = await registry.resolve(mission.instanceId, pa.templateId);
                const missionCapabilities = (tmpl?.manifest.missionTypes ?? []).map(
                  (mt) => mt.label ?? mt.type,
                );
                return {
                  templateId: pa.templateId,
                  name: pa.openclawAgentName ?? openClawAgentSlug(pa.templateId),
                  templateName: tmpl?.manifest.name ?? pa.templateId,
                  description: tmpl?.manifest.description ?? "",
                  capabilities: missionCapabilities,
                };
              }));
            }
            if (name === "platform-account") {
              providerData[name] = {
                runId: run._id,
                config: config ?? {},
                payload: mission.payload as Record<string, unknown> | undefined,
              };
            }
            if (name === SOURCE_PROVIDER) {
              providerData[name] = mission.sourceObservationId
                ? await ctx.runQuery(internal.observations_carousel_delegation.getCarouselPlanningContext, {
                    observationId: mission.sourceObservationId,
                    instanceId: mission.instanceId,
                  })
                : null;
            }
          }
          contextMd = appendContextProviders(contextMd, contextProviders, providerData);
        }

        // The Recipe Snapshot of a creative Mission is always rendered, separate from the Mission Brief (ADR-091).
        const recipeSection = renderProductionRecipeSection(mission.recipeSnapshot ?? null);
        if (recipeSection) contextMd += "\n" + recipeSection;
        const briefSection = renderMissionBriefSection(mission.brief);
        if (briefSection) contextMd += "\n" + briefSection;
        // Why a cycle Mission's content exists (ADR-108, issue #420): the brief says what, this section says why.
        const strategicSection = renderStrategicContextSection(mission.strategicContext ?? null);
        if (strategicSection) contextMd += "\n" + strategicSection;

        if (declaredProduction) {
          const dispatch = await dispatchProductionContext(ctx, claimed.runId, mission, declaredProduction);
          if (dispatch.type === "failed") continue;
          contextMd += "\n" + dispatch.section;
        }

        const contextPath = `missions/${mission._id}/context.md`;
        const runPath = `missions/${mission._id}/runs/${run._id}.md`;

        // These files are not enqueued as their own commands: the
        // Runtime Worker starts every command handler it receives without
        // awaiting the previous one (`void handleCommand(...)` in
        // openclaw-runtime-worker/src/index.ts), so separate write commands
        // would race the exec. Carried on the exec itself, they are written in
        // order immediately before the agent starts, and a failed write aborts
        // the exec into a failed Run instead of passing unnoticed.
        // Always restore AGENTS.md at dispatch time so a base-only Mission
        // cannot inherit the composed instructions of the previous Mission.
        const missionInstructions = template?.missionAgentsMd?.[mission.type];
        const missionInstructionsPath = template?.manifest.missionTypes?.find(
          (missionType) => missionType.type === mission.type,
        )?.agentsMd;
        const agentsMdContent = template
          ? composeAgentsMd(template.agentsMd, missionInstructions, missionInstructionsPath)
          : undefined;
        const filesToWrite = [
          { filePath: contextPath, content: contextMd },
          { filePath: runPath, content: runMd },
          ...(agentsMdContent === undefined
            ? []
            : [{ filePath: "AGENTS.md", content: agentsMdContent }]),
        ];

        // The run's `.session` state used to be pre-seeded here from this
        // budget. It never reached the Android plugin: that CLI runs on the
        // paired Mac node (the device is plugged into it) with its own working
        // directory, while the write landed in the runtime worker's workspace —
        // two different filesystems, so the CLI never read the file and fell
        // back to its own random ~600-630s budget (verified live 2026-08-18:
        // 300000ms written here vs. 622514ms in the file the CLI actually used,
        // whose Run was then killed by its hard watchdog mid-work with no
        // RunResult). The Agent now passes the real budget down itself via
        // `observe --session-duration-ms`. The budget still sizes the exec
        // timeout below.
        const sessionBudgetMs = await computeSessionBudgetMs(
          registry,
          mission.instanceId,
          mission.templateId,
          mission.type,
          mission.payload,
        );

        const outputsPath = `missions/${mission._id}/outputs/${run._id}.json`;
        const execTimeoutMs = runMaxMsFromSessionBudget(sessionBudgetMs);
        const commandText = buildOpenClawExecCommandText({
          agentName: run.agentName,
          sessionKey: run.sessionKey,
          runFilePath: runPath,
          outputsFilePath: outputsPath,
          timeoutMs: execTimeoutMs,
        });
        const execResult = await ctx.runMutation(enqueueCommandMutation, {
          instanceId: mission.instanceId,
          type: RUNTIME_OPENCLAW_EXEC,
          payload: {
            commandText,
            timeoutMs: execTimeoutMs,
            workspaceKey,
            filesToWrite,
            runFilePath: runPath,
            outputsFilePath: outputsPath,
            requiredMcpServers: requiredMcpServers(template, run.agentName),
          },
        });

        await ctx.runMutation(internal.runs.markRunning, {
          runId: run._id,
          dispatchCommandId: execResult.commandId,
          agentsMdSnapshot: agentsMdContent,
          contextMdSnapshot: contextMd,
        });
      } catch (err) {
        await ctx.runMutation(internal.runs.markFailed, {
          runId: run._id,
          code: "dispatch_failed",
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
  },
});

/**
 * Dispatch a SourceJob execution (a Run whose RunParent is a SourceJob, issue
 * #531): the context lists the merged schema of each of the Agent's Sources
 * and the batch. Returns false when the job is no longer dispatchable, so the
 * caller falls through to the Mission path (which fails it cleanly).
 */
async function dispatchSourceJobRun(
  ctx: ActionCtx,
  runId: Id<"runs">,
  parent: Extract<RunParent, { kind: "job" }>,
): Promise<boolean> {
  const inputs = await ctx.runQuery(internal.source_jobs.loadDispatchInputs, { runId });
  if (!inputs) return false;
  try {
    const template = await getTemplateRegistry(ctx).resolve(inputs.instanceId, inputs.templateId);
    const declarations = await writableSourcesOf(ctx, inputs.instanceId, template);
    const runMd = buildSourceJobRunFile({
      templateId: inputs.templateId,
      declarations,
      sharedTypes: [...(await sharedTypesOf(ctx, inputs.instanceId))],
      batchRunIds: inputs.batch.runIds,
      batchRunMissionIds: inputs.batch.runMissionIds,
      retrySources: inputs.batch.retrySources,
      cursorAt: inputs.batch.cursorAt,
      boundAt: inputs.batch.boundAt,
      resumed: inputs.resumed,
      enrichment: inputs.enrichment,
      feedbackErrors: inputs.feedbackErrors,
      awaitingEnrichment: inputs.awaitingEnrichment,
    });
    const runPath = jobRunFilePath(parent.jobId);
    const outputsPath = runOutputsFilePath(parent, runId);
    const execTimeoutMs = runMaxMsFromSessionBudget(undefined);
    const filesToWrite = [
      { filePath: runPath, content: runMd },
      ...(template ? [{ filePath: "AGENTS.md", content: template.agentsMd }] : []),
    ];
    const execResult = await ctx.runMutation(enqueueCommandMutation, {
      instanceId: inputs.instanceId,
      type: RUNTIME_OPENCLAW_EXEC,
      payload: {
        commandText: buildOpenClawExecCommandText({
          agentName: inputs.run.agentName,
          sessionKey: inputs.run.sessionKey,
          runFilePath: runPath,
          outputsFilePath: outputsPath,
          timeoutMs: execTimeoutMs,
        }),
        timeoutMs: execTimeoutMs,
        workspaceKey: inputs.workspaceKey,
        filesToWrite,
        runFilePath: runPath,
        outputsFilePath: outputsPath,
        requiredMcpServers: requiredMcpServers(template, inputs.run.agentName),
      },
    });
    await ctx.runMutation(internal.runs.markRunning, {
      runId,
      dispatchCommandId: execResult.commandId,
      agentsMdSnapshot: template?.agentsMd,
      contextMdSnapshot: runMd,
    });
  } catch (err) {
    await ctx.runMutation(internal.runs.markFailed, {
      runId,
      code: "dispatch_failed",
      message: errorMessage(err),
    });
  }
  return true;
}

type JobRunInputs = { instanceId: string; templateId: string; workspaceKey: string; run: { agentName: string; sessionKey: string } };

/**
 * Dispatch the Run of a Job whose inputs were pinned on the Run when it started (Strategic Review, Content Planning):
 * the run file, the Agent's AGENTS.md and the Job's own instructions are written, then the exec command is enqueued.
 * Returns false when there are no inputs, so the caller falls through to the other kinds of Run.
 */
async function dispatchJobRun<I extends JobRunInputs>(
  ctx: ActionCtx,
  runId: Id<"runs">,
  parent: Exclude<RunParent, { kind: "mission" }>,
  inputs: I | null,
  buildRunFile: (inputs: I) => string,
  instructions?: { type: "strategic_review" | "content_planning"; filePath: string },
): Promise<boolean> {
  if (!inputs) return false;
  try {
    const template = await getTemplateRegistry(ctx).resolve(inputs.instanceId, inputs.templateId);
    const runMd = buildRunFile(inputs);
    const runPath = parent.kind === "standalone" ? standaloneRunFilePath(parent.runId) : jobRunFilePath(parent.jobId);
    const outputsPath = runOutputsFilePath(parent, runId);
    const execTimeoutMs = runMaxMsFromSessionBudget(undefined);
    const jobInstructions = instructions ? template?.jobInstructions?.[instructions.type] : undefined;
    const execResult = await ctx.runMutation(enqueueCommandMutation, {
      instanceId: inputs.instanceId,
      type: RUNTIME_OPENCLAW_EXEC,
      payload: {
        commandText: buildOpenClawExecCommandText({
          agentName: inputs.run.agentName,
          sessionKey: inputs.run.sessionKey,
          runFilePath: runPath,
          outputsFilePath: outputsPath,
          timeoutMs: execTimeoutMs,
        }),
        timeoutMs: execTimeoutMs,
        workspaceKey: inputs.workspaceKey,
        filesToWrite: [
          { filePath: runPath, content: runMd },
          ...(template ? [{ filePath: "AGENTS.md", content: template.agentsMd }] : []),
          ...(jobInstructions && instructions ? [{ filePath: instructions.filePath, content: jobInstructions }] : []),
        ],
        runFilePath: runPath,
        outputsFilePath: outputsPath,
        requiredMcpServers: requiredMcpServers(template, inputs.run.agentName),
      },
    });
    await ctx.runMutation(internal.runs.markRunning, {
      runId,
      dispatchCommandId: execResult.commandId,
      agentsMdSnapshot: template?.agentsMd,
      contextMdSnapshot: runMd,
    });
  } catch (err) {
    await ctx.runMutation(internal.runs.markFailed, { runId, code: "dispatch_failed", message: errorMessage(err) });
  }
  return true;
}

/** Dispatch a Strategic Review Run: its period and base were pinned on the Run when it started. */
async function dispatchStrategicReviewRun(ctx: ActionCtx, runId: Id<"runs">, parent: Extract<RunParent, { kind: "job" }>): Promise<boolean> {
  const inputs = await ctx.runQuery(internal.strategic_review_jobs.loadDispatchInputs, { runId });
  return dispatchJobRun(ctx, runId, parent, inputs, (loaded) => buildStrategicReviewRunFile({ ...loaded.pins, timezone: loaded.timezone }), { type: "strategic_review", filePath: "jobs/strategic-review.md" });
}

/** Dispatch a Content Planning Run: its period and targets were pinned on the Run when it started. */
async function dispatchContentPlanningRun(ctx: ActionCtx, runId: Id<"runs">, parent: Extract<RunParent, { kind: "job" }>): Promise<boolean> {
  const inputs = await ctx.runQuery(internal.content_planning_dispatch.loadDispatchInputs, { runId });
  return dispatchJobRun(ctx, runId, parent, inputs, (loaded) => buildContentPlanningRunFile(loaded.cycle, loaded.feedback, loaded.replacement), { type: "content_planning", filePath: "jobs/content-planning.md" });
}

/** Dispatch a Family Suggestion Run (ADR-103): its instructions and the active families are written by OpenGroow in the run file. */
async function dispatchFamilySuggestionRun(ctx: ActionCtx, runId: Id<"runs">, parent: Extract<RunParent, { kind: "standalone" }>): Promise<void> {
  const inputs = await ctx.runQuery(internal.family_suggestion.loadDispatchInputs, { runId });
  if (!(await dispatchJobRun(ctx, runId, parent, inputs, (loaded) => loaded.runFile))) {
    await ctx.runMutation(internal.runs.markFailed, { runId, code: "dispatch_inputs_missing", message: "the Agent that runs this Family Suggestion is not set up in the Project" });
  }
}

/** Dispatch a Recipe Generation Run (ADR-087): its instructions are written by OpenGroow in the run file, not by the Template. */
async function dispatchRecipeGenerationRun(ctx: ActionCtx, runId: Id<"runs">, parent: Extract<RunParent, { kind: "standalone" }>): Promise<void> {
  const inputs = await ctx.runQuery(internal.recipe_generation.loadDispatchInputs, { runId });
  if (!(await dispatchJobRun(ctx, runId, parent, inputs, (loaded) => loaded.runFile))) {
    await ctx.runMutation(internal.runs.markFailed, { runId, code: "dispatch_inputs_missing", message: "the Agent that runs this Recipe Generation is not set up in the Project" });
  }
}
