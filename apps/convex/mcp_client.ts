// The only MCP client (ADR-110): the official SDK over streamable HTTP, for discovery and for tool calls, on both
// protocol generations. Not a "use node" module: it runs in the default Convex runtime (install, legacy polls) and in
// Node actions. What OpenGroow adds: its headers and time budget, no re-send of a tool call, and the failure report.

import { Client, SdkErrorCode, StreamableHTTPClientTransport, type ClientExtension, type PriorDiscovery, type Tool } from "@modelcontextprotocol/client";
import * as z from "zod";
import { McpToolError, type McpErrorEnvelope, type McpFailureInfo } from "./mcp_errors.js";
import { boundReport, CAPTURE_LIMIT, eventDataOf, filterSecrets, filterSecretsInValue, headersOf, secretsOf, serverReport, type ServerAnswer } from "./mcp_error_report.js";
import { errorMessage } from "./mission_dispatcher/error_message.js";

export type McpContentBlock = { type: string; text?: string; [key: string]: unknown };

/** Everything a tool answers. JSON Pointers of a Manifest v4 declaration address `structuredContent`. */
export type McpToolResult = {
  /** The answer's `structuredContent`; for a text-only JSON answer, the parsed text block. */
  structuredContent: unknown;
  content: McpContentBlock[];
  isError: boolean;
  /** The whole answer in its filtered and bounded form, for when it says the job failed. */
  report?: string;
  /** `structuredContent` without its secrets: what a failure read in it is taken from. */
  redacted?: unknown;
  /** Set when the server answered with a task of the Tasks extension (ADR-111): the call started background work. */
  task?: McpTask;
};

/** A task as `tasks/get` and a task answer give it (extension `io.modelcontextprotocol/tasks`, flat in the result). */
export type McpTask = {
  taskId: string;
  /** `working`, `input_required`, `completed`, `failed`, `cancelled`; any other is taken as still working. */
  status: string;
  statusMessage?: string;
  createdAt?: string;
  pollIntervalMs?: number;
  /** How long the server keeps the task from its creation; `null` is unlimited. */
  ttlMs: number | null;
  /** `completed` only: the result of the tool call, inline. */
  result?: McpToolResult;
  /** `failed` only: the JSON-RPC error of the task. */
  error?: { code?: number; message?: string; data?: unknown };
};

export type McpConnectionOptions = {
  headers?: Record<string, string>;
  /** The budget of one operation, connection included. */
  timeoutMs: number;
  /**
   * What an earlier connection to this server negotiated (`peer()`): the negotiation is then not repeated. For reads only:
   * an HTTP 400 is then taken for a stale negotiation, which a submission must never be.
   */
  peer?: string;
  /**
   * The caller follows a task if the server answers one (ADR-111): the connection declares the Tasks extension. A server
   * answers a task only to a client that did, so a call that must not become one leaves this off.
   */
  tasks?: boolean;
};

export type McpConnection = {
  listTools(): Promise<Tool[]>;
  /** `inputSchema` is the tool's own schema: it names the arguments the modern revision also sends as headers. */
  callTool(tool: string, args: Record<string, unknown>, inputSchema?: unknown): Promise<McpToolResult>;
  /** One read of a task (`tasks/get`), the final result inline. A read: no tool call is sent again (ADR-110). */
  getTask(taskId: string): Promise<McpTask>;
  /** What was negotiated, to give to the next connection to the same server. */
  peer(): string | undefined;
  close(): Promise<void>;
};

const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";
// The SDK has no Tasks runtime (2.5.0): this declares the extension in every request of the connection, nothing more.
const tasksExtension: ClientExtension = { id: TASKS_EXTENSION, setup: () => undefined };
const taskReply = z.looseObject({ taskId: z.string(), status: z.string() });
const CLIENT_INFO = { name: "opengroow", version: "1" };
const MAX_LIST_PAGES = 50;
const TASK_ANSWER = Symbol("task answer");
/** One request the SDK sent, and what came back. `read` resolves once the answer is wholly kept. */
type Exchange = ServerAnswer & { method?: string; thrown?: string; read: Promise<void> };

type RpcMessage = { result?: unknown; error?: { code?: unknown; message?: unknown; data?: unknown } };

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** The JSON-RPC response an answer holds, in a JSON body or among the events of a stream. */
function responseOf(exchange: Exchange): RpcMessage | undefined {
  const stream = (exchange.headers?.["content-type"] ?? "").includes("text/event-stream");
  return (stream ? eventDataOf(exchange.body) : [exchange.body])
    .map(parseJson)
    .find((message): message is RpcMessage => isRecord(message) && ("result" in message || "error" in message));
}

/** Keeps what the server sends, next to the SDK reading it: the SDK's own objects drop fields, headers and bodies. */
function keep(response: Response, exchange: Exchange): Response {
  exchange.status = response.status;
  exchange.statusText = response.statusText;
  exchange.headers = headersOf(response.headers);
  if (!response.body) return response;
  const [forSdk, forReport] = response.body.tee();
  const stream = (exchange.headers["content-type"] ?? "").includes("text/event-stream");
  exchange.read = new Promise<void>((resolve) => {
    void (async () => {
      const reader = forReport.getReader();
      const decoder = new TextDecoder();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          const text = decoder.decode(value, { stream: true });
          if (exchange.body.length + text.length > CAPTURE_LIMIT) exchange.truncated = true;
          if (exchange.body.length < CAPTURE_LIMIT) exchange.body += text.slice(0, CAPTURE_LIMIT - exchange.body.length);
          // A server may leave the stream open after its answer: nothing more is expected.
          if (stream && responseOf(exchange)) resolve();
        }
      } catch {
        // The connection was closed or lost: what was read stays.
      }
      resolve();
    })();
  });
  return new Response(forSdk, { status: response.status, statusText: response.statusText, headers: response.headers });
}

function toResult(answer: { structuredContent?: unknown; content?: unknown; isError?: boolean }): McpToolResult {
  const content = (answer.content ?? []) as McpContentBlock[];
  const text = content.find((block) => block.type === "text")?.text;
  const structured = answer.structuredContent ?? (text === undefined ? undefined : parseJson(text));
  return { structuredContent: structured, content, isError: answer.isError === true };
}

function toTask(raw: Record<string, unknown>, secrets: string[]): McpTask {
  const text = (value: unknown) => (typeof value === "string" ? value : undefined);
  const error = isRecord(raw.error) ? raw.error : undefined;
  return {
    taskId: String(raw.taskId),
    status: String(raw.status),
    ttlMs: typeof raw.ttlMs === "number" ? raw.ttlMs : null,
    ...(text(raw.statusMessage) === undefined ? {} : { statusMessage: filterSecrets(text(raw.statusMessage)!, secrets) }),
    ...(text(raw.createdAt) === undefined ? {} : { createdAt: text(raw.createdAt)! }),
    ...(typeof raw.pollIntervalMs === "number" ? { pollIntervalMs: raw.pollIntervalMs } : {}),
    ...(isRecord(raw.result) ? { result: inlineResult(raw.result, secrets) } : {}),
    ...(error
      ? { error: { ...(typeof error.code === "number" ? { code: error.code } : {}), ...(text(error.message) === undefined ? {} : { message: filterSecrets(text(error.message)!, secrets) }), ...("data" in error ? { data: filterSecretsInValue(error.data, secrets) } : {}) } }
      : {}),
  };
}

/** The `CallToolResult` held inline in a completed task, in the form of a tool answer. */
function inlineResult(raw: Record<string, unknown>, secrets: string[]): McpToolResult {
  const result = toResult(raw);
  result.redacted = filterSecretsInValue(result.structuredContent, secrets);
  result.report = boundReport(JSON.stringify(filterSecretsInValue(raw, secrets)) ?? "");
  return result;
}

export function openMcpConnection(url: string, options: McpConnectionOptions): McpConnection {
  const headers = options.headers ?? {};
  const secrets = secretsOf(url, headers);
  const exchanges: Exchange[] = [];

  const recordingFetch = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    // No standalone event stream: nothing here listens to a server.
    if ((init?.method ?? "GET") === "GET") return new Response(null, { status: 405 });
    const sent = parseJson(String(init?.body)) as { method?: string } | undefined;
    const exchange: Exchange = { method: sent?.method, body: "", read: Promise.resolve() };
    exchanges.push(exchange);
    try {
      return keep(await fetch(input, init), exchange);
    } catch (error) {
      exchange.thrown = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      throw error;
    }
  };

  // No re-send of a tool call by the SDK (ADR-110): no `input_required` round, no redirect, no resumed stream, and no
  // `authProvider`; `callTool` is given the tool definition so that a header mismatch is not answered by calling again.
  const client = new Client(CLIENT_INFO, {
    versionNegotiation: { mode: "auto" },
    inputRequired: { autoFulfill: false },
    listMaxPages: MAX_LIST_PAGES,
    ...(options.tasks ? { extensions: [tasksExtension] } : {}),
  });
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    fetch: recordingFetch,
    requestInit: { headers, redirect: "manual" },
    reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 1_000, maxReconnectionDelay: 1_000, reconnectionDelayGrowFactor: 1 },
  });
  let connected = false;
  let stale = false;
  /** What the connection negotiated, kept when it is made: the SDK forgets it once the client is closed. */
  let negotiated: string | undefined;

  /** The failure of one operation, built from what the server actually answered. */
  async function failure(operation: string, what: string, error: unknown, timedOut: boolean, since: number): Promise<McpToolError> {
    const made = exchanges.slice(since);
    const own = made.filter((exchange) => exchange.method === operation).at(-1);
    const last = own ?? made.filter((exchange) => !exchange.method?.startsWith("notifications/")).at(-1);
    // An answer that never ends must not hold the failure back.
    await Promise.race([last?.read, new Promise((resolve) => setTimeout(resolve, 200))]);
    const message = filterSecrets(errorMessage(error), secrets);
    const code = (error as { code?: unknown } | null)?.code;
    const response = last ? responseOf(last) : undefined;
    const rpc = isRecord(response?.error) ? response.error : undefined;
    let info: McpFailureInfo;
    if (timedOut || code === "REQUEST_TIMEOUT") info = { kind: "timeout" };
    else if (last?.thrown !== undefined || last?.status === undefined) info = { kind: "network" };
    else if (last.status < 200 || last.status >= 300) info = { kind: "http_error", status: last.status };
    else if (rpc) info = { kind: "rpc_error" };
    else info = { kind: "invalid_answer" };
    const headline = {
      timeout: `no answer within ${options.timeoutMs} ms`,
      network: "the server could not be reached",
      http_error: `the server answered HTTP ${info.status}`,
      rpc_error: "the server answered an error",
      invalid_answer: "the server answer is not a valid MCP answer",
      tool_error: "",
    }[info.kind!];
    const report = last?.status === undefined ? "" : serverReport(last, secrets);
    const text = [`${what} failed: ${headline}`, boundReport(message, 500), report].filter(Boolean).join("\n");
    stale = options.peer !== undefined && info.status === 400;
    return new McpToolError(text, {
      ...info,
      sent: own !== undefined,
      stalePeer: stale,
      ...(typeof rpc?.code === "number" ? { rpcCode: rpc.code, rpcData: filterSecretsInValue(rpc.data, secrets) } : {}),
    });
  }

  /** Runs one operation within the budget, connecting first if need be, and turns any failure into an `McpToolError`. */
  async function operate<T>(method: string, what: string, run: (request: { signal: AbortSignal; timeout: number }) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, options.timeoutMs);
    const request = { signal: controller.signal, timeout: options.timeoutMs };
    const since = exchanges.length;
    try {
      if (!connected) {
        const prior = options.peer === undefined ? undefined : (parseJson(options.peer) as PriorDiscovery | undefined);
        await client.connect(transport, { ...request, ...(prior ? { prior } : {}) });
        connected = true;
        const discover = client.getDiscoverResult();
        if (!discover) negotiated = JSON.stringify({ kind: "legacy" });
        else {
          const { instructions: _instructions, ...kept } = discover;
          negotiated = JSON.stringify({ kind: "modern", discover: kept });
        }
      }
      return await run(request);
    } catch (error) {
      const failed = await failure(method, what, error, timedOut, since);
      console.warn(failed.message);
      throw failed;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    listTools: () => operate("tools/list", "Listing the tools", async (request) => (await client.listTools(undefined, request)).tools),

    async callTool(tool, args, inputSchema) {
      const what = `MCP call to ${tool}`;
      const answer = await operate("tools/call", what, async (request) => {
        try {
          return await client.callTool(
            { name: tool, arguments: args },
            { ...request, toolDefinition: { name: tool, inputSchema: (isRecord(inputSchema) ? inputSchema : { type: "object" }) as Tool["inputSchema"] } },
          );
        } catch (error) {
          // The typed call refuses a task answer: it is read from what the server sent, the call is not made again.
          if (options.tasks && (error as { code?: unknown; data?: { resultType?: unknown } } | null)?.code === SdkErrorCode.UnsupportedResultType && (error as { data?: { resultType?: unknown } }).data?.resultType === "task") return TASK_ANSWER;
          throw error;
        }
      });
      const exchange = exchanges.filter((candidate) => candidate.method === "tools/call").at(-1)!;
      await exchange.read;
      if (answer === TASK_ANSWER) {
        const raw = responseOf(exchange)?.result;
        const task = taskReply.safeParse(raw);
        if (!task.success) throw new McpToolError(`MCP call to ${tool} failed: the server answer is not a valid MCP answer\nIts task has no id or no status`, { kind: "invalid_answer", sent: true });
        return { structuredContent: undefined, content: [], isError: false, task: toTask(task.data, secrets), report: serverReport(exchange, secrets) };
      }
      const result = toResult(answer);
      result.report = serverReport(exchange, secrets);
      result.redacted = filterSecretsInValue(result.structuredContent, secrets);
      if (!result.isError) return result;
      const envelope = isRecord(result.redacted) ? (result.redacted as McpErrorEnvelope) : undefined;
      const failed = new McpToolError(`MCP tool error in ${tool}:\n${result.report}`, { kind: "tool_error", envelope, sent: true });
      console.warn(failed.message);
      throw failed;
    },

    async getTask(taskId) {
      const what = `MCP read of task ${taskId}`;
      const raw = await operate("tasks/get", what, (request) => client.request({ method: "tasks/get", params: { taskId } }, taskReply, request));
      return toTask(raw, secrets);
    },

    peer() {
      if (stale) return undefined;
      return connected ? negotiated : options.peer;
    },

    close: () => client.close().catch(() => undefined),
  };
}

/** One call on a connection of its own. */
export async function callMcpTool(
  url: string,
  tool: string,
  args: Record<string, unknown>,
  options: McpConnectionOptions & { inputSchema?: unknown },
): Promise<McpToolResult> {
  const connection = openMcpConnection(url, options);
  try {
    return await connection.callTool(tool, args, options.inputSchema);
  } finally {
    await connection.close();
  }
}
