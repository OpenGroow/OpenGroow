import type { ActionCtx } from "../_generated/server.js";
import { internal } from "../_generated/api.js";
import type { Id } from "../_generated/dataModel.js";
import type { RunParent } from "../run_parent.js";

// What the polling of an `awaiting_job` Run shares between the declared External Job contract and the production
// pipeline: the Run's shape and the Project's key for the Template's MCP.

export type AwaitingJobRun = {
  _id: Id<"runs">;
  parent: RunParent;
  instanceId: string;
  templateId: string;
  missionType: string;
  dispatchedAt?: number;
  missionPayload: unknown;
  // Absent for an ordinary External Job, null for a job started by a retired production contract.
  productionFingerprint?: string | null;
  // What the MCP client negotiated with the job's server, given back so a tick does not negotiate again.
  mcpPeer?: string;
  // The last error of a poll that is to be tried again.
  lastPollError?: string;
  // The Template version the parent Mission is pinned to (#651); absent on
  // Missions created before pinning (built-in Template) and on Job Runs.
  templateVersion?: string;
  // How many times this Mission has already been resumed after a retryable
  // External Job failure (`onFail: "resume_mission"`); feeds
  // decideExternalJobPoll's MAX_RETRYABLE_JOB_FAILURES cap.
  retryableFailureCount: number;
  mcpJob?: {
    serverName: string;
    jobId: string;
    summary: string;
    reviewQuestions: string[];
    // Optional to accommodate legacy Runs written before this field existed
    // (pre-#243); see the same note on `schema.ts`'s `runs.mcpJob.jobType`.
    jobType?: string;
    missionType?: string;
    // SourceJob execution only (issue #533): the Source this job enriches.
    sourceRef?: string;
    // Text part of the Publishable the Agent wrote (`publish.resource`).
    publishableDraft?: unknown;
  };
};

/** An `awaiting_job` Run whose Job pointer is known. */
export type JobRun = AwaitingJobRun & { mcpJob: NonNullable<AwaitingJobRun["mcpJob"]> };

export async function loadProjectAgentApiKey(
  ctx: ActionCtx,
  instanceId: string,
  templateId: string,
): Promise<string | undefined> {
  const projectAgent = await ctx.runQuery(
    internal.project_agents.getByInstanceAndTemplate,
    { instanceId, templateId },
  );
  const apiKey = projectAgent?.config?.apiKey;
  return typeof apiKey === "string" && apiKey.length > 0 ? apiKey : undefined;
}

/** Ends one tick's use of a connection: what it negotiated is kept for the next poll. */
export async function keepPeerAndClose(ctx: ActionCtx, run: AwaitingJobRun, connection: { peer(): string | undefined; close(): Promise<void> }): Promise<void> {
  const peer = connection.peer();
  if (peer !== run.mcpPeer) await ctx.runMutation(internal.runs.setMcpPeer, { runId: run._id, peer });
  await connection.close();
}
