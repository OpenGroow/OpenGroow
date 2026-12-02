"use node";

import { callMcpTool, callMcpToolDetailed, type McpToolResult } from "../mcp_node.js";
import { McpToolError, v1ContractMessage } from "../mcp_errors.js";
import type { ProductionManifest } from "./production.js";

// MCP calls of the Production Manifest pipeline (ADR-092). Always from a Convex action, never from a mutation.

const MCP_PRODUCTION_TIMEOUT_MS = 30_000;

export type Endpoint = { mcpUrl: string; headers: Record<string, string> };

async function callProductionTool(endpoint: Endpoint, tool: string, args: Record<string, unknown>): Promise<unknown> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), MCP_PRODUCTION_TIMEOUT_MS);
  try {
    return await callMcpTool(endpoint.mcpUrl, tool, args, { headers: endpoint.headers, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

/** A native tool call (ADR-094): the whole answer, `structuredContent` included, with the same timeout. */
export async function callNativeProductionTool(endpoint: Endpoint, tool: string, args: Record<string, unknown>): Promise<McpToolResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), MCP_PRODUCTION_TIMEOUT_MS);
  try {
    return await callMcpToolDetailed(endpoint.mcpUrl, tool, args, { headers: endpoint.headers, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

/** The Content Schema the MCP derives from a Technical Recipe. */
export async function fetchContentSchema(endpoint: Endpoint, recipe: Record<string, unknown>): Promise<unknown> {
  const answer = (await callProductionTool(endpoint, "get_content_schema", { recipe })) as { schema?: unknown };
  if (answer?.schema === undefined) throw new Error("get_content_schema answered without a schema");
  return answer.schema;
}

/** Raised when a production server answers with the v1 vocabulary (`runId`, `get_run_status`): never driven (contract v2). */
export class ProductionContractV1Error extends Error {
  constructor(detail: string) {
    super(v1ContractMessage(detail));
    this.name = "ProductionContractV1Error";
  }
}

const V1_KEYS = ["runId", "runSuccessStatus"] as const;

function v1Key(answer: unknown): string | undefined {
  if (typeof answer !== "object" || answer === null) return undefined;
  return V1_KEYS.find((key) => key in answer);
}

/** Validates the stored manifest, then starts the production keyed by the Run id. Returns the job id. */
export async function submitProductionManifest(
  endpoint: Endpoint,
  produceTool: string,
  manifest: ProductionManifest,
  runId: string,
): Promise<string> {
  await callProductionTool(endpoint, "validate_manifest", { manifest });
  const answer = (await callProductionTool(endpoint, produceTool, { manifest, idempotencyKey: runId })) as {
    jobId?: unknown;
  };
  if (typeof answer?.jobId !== "string" || answer.jobId.length === 0) {
    const legacy = v1Key(answer);
    if (legacy) throw new ProductionContractV1Error(`${produceTool} answered with "${legacy}" instead of "jobId"`);
    throw new Error(`${produceTool} answered without a jobId`);
  }
  return answer.jobId;
}

/** The answer of `get_video`: `videoUrl` is the only one OpenGroow needs; the rest is passed to the Publishable merge. */
export type ProductionVideo = Record<string, unknown> & { videoUrl: string };

export const JOB_STATUSES = ["pending", "running", "completed", "failed"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

/** The `error` of a failed Job (contract v2): stage, errorCode, hint, issues, and the envelope's retry fields. */
export type JobError = {
  message?: string;
  errorCode?: string;
  errorCategory?: string;
  hint?: string;
  isRetryable?: boolean;
  retry?: { afterSeconds?: number };
  issues?: unknown[];
};

export type JobStatusAnswer = { status: JobStatus; nextPollAfterSeconds?: number; error?: JobError };

/** `get_job_status`. A v1 answer, or a status outside the four of the contract, is refused explicitly. */
export async function fetchJobStatus(endpoint: Endpoint, jobId: string): Promise<JobStatusAnswer> {
  let answer: unknown;
  try {
    answer = await callProductionTool(endpoint, "get_job_status", { jobId });
  } catch (err) {
    // A JSON-RPC refusal without an error envelope: the server does not know the tool at all.
    if (err instanceof McpToolError && !err.envelope && err.status === undefined && /unknown tool|not found|method not found|no such tool/i.test(err.message)) {
      throw new ProductionContractV1Error("get_job_status is not exposed");
    }
    throw err;
  }
  const body = (answer ?? {}) as Record<string, unknown>;
  const status = body.status;
  if (typeof status !== "string" || !(JOB_STATUSES as readonly string[]).includes(status)) {
    const legacy = v1Key(body);
    if (legacy) throw new ProductionContractV1Error(`get_job_status answered with "${legacy}"`);
    throw new Error(`get_job_status answered with an unknown status ${JSON.stringify(status)}: expected pending, running, completed or failed`);
  }
  const next = body.nextPollAfterSeconds;
  const error = body.error && typeof body.error === "object" ? (body.error as JobError) : undefined;
  return { status: status as JobStatus, ...(typeof next === "number" ? { nextPollAfterSeconds: next } : {}), ...(error ? { error } : {}) };
}

/** `get_video`: the only source of `videoUrl`. */
export async function fetchVideo(endpoint: Endpoint, jobId: string): Promise<ProductionVideo> {
  const answer = (await callProductionTool(endpoint, "get_video", { jobId })) as Record<string, unknown> | undefined;
  if (typeof answer?.videoUrl !== "string" || answer.videoUrl === "") {
    throw new Error("get_video answered without a videoUrl");
  }
  return answer as ProductionVideo;
}
