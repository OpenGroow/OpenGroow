// Typed failures of an MCP tool call and their classification. Not a "use node" module so
// queries, mutations and tests can import it; `callMcpTool` (mcp_node.ts) throws these.

/** Parsed MCP error contract v1 envelope. Every field is optional: the answer is not trusted. */
export type McpErrorEnvelope = {
  isError?: boolean;
  errorCategory?: string;
  errorCode?: string;
  isRetryable?: boolean;
  message?: string;
  hint?: string;
  retry?: { when?: string; sameArguments?: boolean; afterSeconds?: number; maxAttempts?: number };
  issues?: Array<{ path?: string; problem?: string; expected?: string; allowedValues?: unknown[] }>;
  relatedTools?: string[];
  details?: Record<string, unknown>;
  [key: string]: unknown;
};

/**
 * A failing MCP tool call. `message` keeps the historical text so callers matching on it keep
 * working. `envelope` is set when the tool answered with a parseable error envelope; `status`
 * when the HTTP call itself failed. Neither set means the answer could not be read.
 */
export class McpToolError extends Error {
  readonly envelope?: McpErrorEnvelope;
  readonly status?: number;
  constructor(message: string, info: { envelope?: McpErrorEnvelope; status?: number } = {}) {
    super(message);
    this.name = "McpToolError";
    this.envelope = info.envelope;
    this.status = info.status;
  }
}

export type McpFailureClass =
  | "recipe_invalid"
  | "content_invalid"
  | "schema_version_mismatch"
  | "idempotency_conflict"
  | "transient"
  | "other";

function isNetworkFailure(err: Error): boolean {
  if (err.name === "AbortError") return true;
  if (err instanceof TypeError && /fetch failed/i.test(err.message)) return true;
  return /ECONN|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|aborted/i.test(err.message);
}

/** Rank any failure of an MCP call into exactly one class. Unreadable or unknown is `other`. */
export function classifyMcpFailure(err: unknown): McpFailureClass {
  if (!(err instanceof Error)) return "other";
  if (err instanceof McpToolError) {
    if (err.status !== undefined) return err.status >= 500 ? "transient" : "other";
    const env = err.envelope;
    if (!env) return "other";
    if (env.errorCategory === "validation" && env.errorCode === "recipe_invalid") return "recipe_invalid";
    if (env.errorCategory === "validation" && env.errorCode === "content_invalid") return "content_invalid";
    if (env.errorCategory === "conflict" && env.errorCode === "schema_version_mismatch") {
      return "schema_version_mismatch";
    }
    if (env.errorCategory === "conflict" && env.errorCode === "idempotency_conflict") return "idempotency_conflict";
    if ((env.errorCategory === "external_api" || env.errorCategory === "database") && env.isRetryable === true) {
      return "transient";
    }
    return "other";
  }
  return isNetworkFailure(err) ? "transient" : "other";
}

/** The explicit refusal of a server that answers with the v1 vocabulary (`runId`, `get_run_status`, no `revision`...). */
export function v1ContractMessage(detail: string): string {
  return `The production server speaks the former contract (v1): ${detail}. Only contract v2 is supported (jobId, get_job_status, get_video, revision, resolved recipes): update the server`;
}
