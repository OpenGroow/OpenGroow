// Typed failures of a tool call and their classification. Not a "use node" module so queries, mutations and tests can
// import it; the MCP client (mcp_client.ts) and the OpenAPI adapter (openapi_call_node.ts) throw these.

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
 * Where a call failed. `tool_error`: an `isError` result. `rpc_error`: a JSON-RPC error. `http_error`: an HTTP status
 * outside 2xx. `timeout` and `network`: no answer. `invalid_answer`: an answer the MCP standard does not allow.
 */
export type McpFailureKind = "tool_error" | "rpc_error" | "http_error" | "timeout" | "network" | "invalid_answer";

export type McpFailureInfo = {
  kind?: McpFailureKind;
  /** The shared error envelope, when the server used it. It classifies the failure, it never filters `message`. */
  envelope?: McpErrorEnvelope;
  /** Set when the HTTP answer itself failed. */
  status?: number;
  rpcCode?: number;
  rpcData?: unknown;
  /** `false` when the tool call never left: the failure happened while connecting, so nothing can have started. */
  sent?: boolean;
  /** The server refused what an earlier connection had negotiated: the next one must negotiate again. */
  stalePeer?: boolean;
};

/**
 * A failing tool call. `message` holds everything the server returned, secrets removed and size bounded: it is what the
 * Run, the Agent and the logs are given.
 */
export class McpToolError extends Error {
  readonly kind?: McpFailureKind;
  readonly envelope?: McpErrorEnvelope;
  readonly status?: number;
  readonly rpcCode?: number;
  readonly rpcData?: unknown;
  readonly sent?: boolean;
  readonly stalePeer?: boolean;
  constructor(message: string, info: McpFailureInfo = {}) {
    super(message);
    this.name = "McpToolError";
    this.kind = info.kind;
    this.envelope = info.envelope;
    this.status = info.status;
    this.rpcCode = info.rpcCode;
    this.rpcData = info.rpcData;
    this.sent = info.sent;
    this.stalePeer = info.stalePeer;
  }
}

type McpFailureClass =
  | "idempotency_conflict"
  | "transient"
  | "other";

/** JSON-RPC invalid arguments: the server refused the call before running anything. */
export const INVALID_PARAMS = -32602;

/** Rank any failure of a tool call into exactly one class. Unreadable or unknown is `other`. */
export function classifyMcpFailure(err: unknown): McpFailureClass {
  if (!(err instanceof McpToolError)) return "other";
  if (err.kind === "timeout" || err.kind === "network") return "transient";
  if (err.status !== undefined) return err.status >= 500 ? "transient" : "other";
  const env = err.envelope;
  if (!env) return "other";
  if (env.errorCategory === "conflict" && env.errorCode === "idempotency_conflict") return "idempotency_conflict";
  if ((env.errorCategory === "external_api" || env.errorCategory === "database") && env.isRetryable === true) {
    return "transient";
  }
  return "other";
}
