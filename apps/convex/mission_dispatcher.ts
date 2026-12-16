import { v } from "convex/values";
import { internalMutation, internalQuery, type QueryCtx } from "./_generated/server.js";
import { buildRuntimeResultEventId } from "@opengroow/protocol";
import { getRunMission } from "./runs.js";
import { runParent, type RunParent } from "./run_parent.js";
import { SOURCE_ENRICHMENT_JOB_TYPE } from "./enrichment_agent.js";
import { reconcileDecisionLogV } from "./mission_dispatcher/decision_log.js";
import type { Id } from "./_generated/dataModel.js";
import { strategicContextOf } from "./mission_strategic_context.js";

export const loadDispatchInputs = internalQuery({
  args: { runId: v.id("runs") },
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run) return null;
    // Dispatch builds a Mission context; a SourceJob's Run has none to load
    // (its own dispatch path is a separate concern), so it fails cleanly as
    // `dispatch_inputs_missing` instead of throwing.
    const mission = await getRunMission(ctx, run);
    if (!mission) return null;
    const projectAgent = await ctx.db
      .query("projectAgents")
      .withIndex("by_instance_template", (q) =>
        q.eq("instanceId", run.instanceId).eq("templateId", run.templateId),
      )
      .unique();
    if (!projectAgent || !projectAgent.workspaceKey) return null;

    const brandCore = await ctx.db
      .query("brandCores")
      .withIndex("by_instance", (q) => q.eq("instanceId", run.instanceId))
      .unique();
    const strategic = await strategicContextOf(ctx, mission);

    return {
      mission: {
        _id: mission._id,
        ownerId: mission.ownerId,
        instanceId: mission.instanceId,
        templateId: mission.templateId,
        ...(mission.templateVersion !== undefined ? { templateVersion: mission.templateVersion } : {}),
        ...(mission.recipeSnapshot !== undefined ? { recipeSnapshot: mission.recipeSnapshot } : {}),
        ...(mission.brief !== undefined ? { brief: mission.brief } : {}),
        ...(mission.sourceObservationId !== undefined ? { sourceObservationId: mission.sourceObservationId } : {}),
        // The Strategic context of a cycle Mission (issue #420), rendered by the dispatcher.
        ...(strategic
          ? { strategicContext: { cycleNumber: strategic.cycle.number, decision: { ref: strategic.decision.ref, kind: strategic.decision.kind, statement: strategic.decision.statement, rationale: strategic.decision.rationale }, contentRationale: strategic.content.rationale } }
          : {}),
        type: mission.type,
        payload: mission.payload,
        ...(mission.lastResult !== undefined ? { lastResult: mission.lastResult } : {}),
        ...(mission.lastArtifact !== undefined ? { lastArtifact: mission.lastArtifact } : {}),
        ...(mission.lastIntermediateResult !== undefined
          ? { lastIntermediateResult: mission.lastIntermediateResult }
          : {}),
        ...(mission.lastRetryableFailure !== undefined
          ? { lastRetryableFailure: mission.lastRetryableFailure }
          : {}),
        ...(mission.retryableFailureCount !== undefined
          ? { retryableFailureCount: mission.retryableFailureCount }
          : {}),
        ...(brandCore
          ? {
              brandCore: {
                audience: brandCore.audience,
                tone: brandCore.tone,
                offer: brandCore.offer,
                positioning: brandCore.positioning,
                editorialRules: brandCore.editorialRules,
                constraints: brandCore.constraints,
                avoid: brandCore.avoid,
                notes: brandCore.notes,
              },
            }
          : {}),
      },
      run: {
        _id: run._id,
        missionId: mission._id,
        agentName: run.agentName,
        sessionKey: run.sessionKey,
        ...(run.humanFeedback !== undefined ? { humanFeedback: run.humanFeedback } : {}),
        ...(run.previousError !== undefined ? { previousError: run.previousError } : {}),
      },
      workspaceKey: projectAgent.workspaceKey,
      mcpServerKeys: projectAgent.mcpServerKeys,
      ...(projectAgent.isolationError !== undefined ? { isolationError: projectAgent.isolationError } : {}),
      config: projectAgent.config ?? null,
    };
  },
});

/** The type of the Job a Run is an execution of: what decides how its result is read. */
async function jobTypeOf(ctx: QueryCtx, parent: RunParent): Promise<string | undefined> {
  return parent.kind === "job" ? (await ctx.db.get(parent.jobId))?.type : undefined;
}

export const listRunsToReconcile = internalQuery({
  args: {},
  handler: async (ctx) => {
    const running = await ctx.db
      .query("runs")
      .withIndex("by_status_created", (q) => q.eq("status", "running"))
      .collect();
    const dispatching = await ctx.db
      .query("runs")
      .withIndex("by_status_created", (q) => q.eq("status", "dispatching"))
      .collect();
    const awaitingJob = await ctx.db
      .query("runs")
      .withIndex("by_status_created", (q) => q.eq("status", "awaiting_job"))
      .collect();
    return await Promise.all(
      [...running, ...dispatching, ...awaitingJob].map(async (r) => {
        // Mission type belongs to the Mission, not to the optional external
        // job pointer. The dispatcher needs it for per-Mission-type watchdogs.
        const mission = await getRunMission(ctx, r);
        const jobType = await jobTypeOf(ctx, runParent(r));
        return {
          _id: r._id,
          status: r.status,
          instanceId: r.instanceId,
          templateId: r.templateId,
          parent: runParent(r),
          sourceIngestion: jobType === "source_ingestion",
          strategicReview: r.strategicReview !== undefined,
          contentPlanning: r.contentPlanning !== undefined,
          recipeGeneration: "recipeGeneration" in r && r.recipeGeneration !== undefined,
          familySuggestion: "familySuggestion" in r && r.familySuggestion !== undefined,
          sourceEnrichment: jobType === SOURCE_ENRICHMENT_JOB_TYPE,
          ownerId: r.ownerId,
          dispatchedAt: r.dispatchedAt,
          dispatchCommandId: r.dispatchCommandId,
          resultReadCommandId: r.resultReadCommandId,
          mcpJob: r.mcpJob,
          ...(r.mcpPeer === undefined ? {} : { mcpPeer: r.mcpPeer }),
          ...(r.lastPollError === undefined ? {} : { lastPollError: r.lastPollError }),
          ...(r.production ? { productionFingerprint: r.production.fingerprint ?? null } : {}),
          missionType: mission?.type ?? r.mcpJob?.missionType ?? "",
          missionPayload: mission?.payload,
          templateVersion: mission?.templateVersion,
          retryableFailureCount: mission?.retryableFailureCount ?? 0,
        };
      }),
    );
  },
});

export const loadReconcileState = internalQuery({
  args: { runId: v.id("runs") },
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run) return null;

    const mission = await getRunMission(ctx, run);

    const projectAgent = await ctx.db
      .query("projectAgents")
      .withIndex("by_instance_template", (q) =>
        q.eq("instanceId", run.instanceId).eq("templateId", run.templateId),
      )
      .unique();
    const workspaceKey = projectAgent?.workspaceKey ?? null;

    let execResult: { ok: boolean; error?: string; errorCode?: string } | null = null;
    if (run.dispatchCommandId) {
      const evt = await ctx.db
        .query("events")
        .withIndex("by_instance_event", (q) =>
          q.eq("instanceId", run.instanceId).eq("eventId", buildRuntimeResultEventId(run.dispatchCommandId!)),
        )
        .unique();
      if (evt) {
        const p = (evt.payload ?? {}) as { ok?: boolean; error?: string; errorCode?: string };
        execResult = {
          ok: p.ok === true,
          error: p.error,
          ...(typeof p.errorCode === "string" ? { errorCode: p.errorCode } : {}),
        };
      }
    }

    let readResult: {
      ok: boolean;
      error?: string;
      data?: { content?: string; found?: boolean };
    } | null = null;
    if (run.resultReadCommandId) {
      const evt = await ctx.db
        .query("events")
        .withIndex("by_instance_event", (q) =>
          q.eq("instanceId", run.instanceId).eq("eventId", buildRuntimeResultEventId(run.resultReadCommandId!)),
        )
        .unique();
      if (evt) {
        const p = (evt.payload ?? {}) as {
          ok?: boolean;
          error?: string;
          data?: { content?: string; found?: boolean };
        };
        readResult = { ok: p.ok === true, error: p.error, data: p.data };
      }
    }

    let finalReadResult: {
      ok: boolean;
      error?: string;
      data?: { content?: string; found?: boolean };
    } | null = null;
    if (run.finalReadCommandId) {
      const evt = await ctx.db
        .query("events")
        .withIndex("by_instance_event", (q) =>
          q.eq("instanceId", run.instanceId).eq("eventId", buildRuntimeResultEventId(run.finalReadCommandId!)),
        )
        .unique();
      if (evt) {
        const p = (evt.payload ?? {}) as {
          ok?: boolean;
          error?: string;
          data?: { content?: string; found?: boolean };
        };
        finalReadResult = { ok: p.ok === true, error: p.error, data: p.data };
      }
    }

    const jobType = await jobTypeOf(ctx, runParent(run));
    return {
      runId: run._id,
      parent: runParent(run),
      sourceIngestion: jobType === "source_ingestion",
      strategicReview: run.strategicReview !== undefined,
      contentPlanning: run.contentPlanning !== undefined,
      recipeGeneration: "recipeGeneration" in run && run.recipeGeneration !== undefined,
      familySuggestion: "familySuggestion" in run && run.familySuggestion !== undefined,
      sourceEnrichment: jobType === SOURCE_ENRICHMENT_JOB_TYPE,
      instanceId: run.instanceId,
      missionType: mission?.type ?? "",
      workspaceKey,
      resultReadCommandId: run.resultReadCommandId ?? null,
      execResult,
      readResult,
      finalReadCommandId: run.finalReadCommandId ?? null,
      finalReadResult,
      retryableFailureCount: mission?.retryableFailureCount ?? 0,
    };
  },
});

/** What submitting a Production Run's manifest needs: the Recipe Snapshot of its Mission. */
export const loadProductionInputs = internalQuery({
  args: { runId: v.id("runs") },
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run) return null;
    const mission = await getRunMission(ctx, run);
    return { recipeSnapshot: mission?.recipeSnapshot ?? null };
  },
});

export const setResultReadCommandId = internalMutation({
  args: { runId: v.id("runs"), commandId: v.id("commands") },
  handler: async (ctx, args) => {
    await ctx.db.patch(args.runId, {
      resultReadCommandId: args.commandId,
      updatedAt: Date.now(),
    });
  },
});

export const setFinalReadCommandId = internalMutation({
  args: { runId: v.id("runs"), commandId: v.id("commands") },
  handler: async (ctx, args) => {
    await ctx.db.patch(args.runId, {
      finalReadCommandId: args.commandId,
      updatedAt: Date.now(),
    });
  },
});

/**
 * Append one reconciliation decision to the Run's decision log (issue #237).
 * Called by `reconcileRuns`/`pollExternalJobRun` right after `decideReconciliation`/
 * `decideExternalJobPoll` produced a decision and before (or after) it's applied
 * — this is additive logging only, it never changes Run/Mission state.
 *
 * `wait` decisions are deduped: if the most recently logged decision for this
 * Run was also `wait`, this call is a no-op. A Run can sit in `running` for a
 * long time between real transitions (e.g. waiting on the exec or the file
 * read to land), and logging a `wait` every tick would flood the log with
 * rows that carry no new information. Any other decision type is always
 * logged, since each one reflects new information arriving.
 */
export const recordReconcileDecision = internalMutation({
  args: { runId: v.id("runs"), missionId: v.optional(v.id("missions")), decision: reconcileDecisionLogV },
  handler: async (ctx, args) => {
    // Reconciliation can finish after a maintenance migration deletes its Run.
    if (!(await ctx.db.get(args.runId))) return null;
    if (args.decision.type === "wait") {
      const last = await ctx.db
        .query("runReconcileEvents")
        .withIndex("by_run_created", (q) => q.eq("runId", args.runId))
        .order("desc")
        .first();
      if (last?.decision.type === "wait") {
        return null;
      }
    }
    return await ctx.db.insert("runReconcileEvents", {
      runId: args.runId,
      missionId: args.missionId,
      decision: args.decision,
      createdAt: Date.now(),
    });
  },
});

/**
 * Read a Run's reconciliation decision log in the order it was applied
 * (issue #237). Internal-only for now — a UI view is a separate follow-up.
 */
export const listReconcileDecisions = internalQuery({
  args: { runId: v.id("runs"), limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("runReconcileEvents")
      .withIndex("by_run_created", (q) => q.eq("runId", args.runId))
      .order("asc")
      .take(args.limit ?? 200);
  },
});
