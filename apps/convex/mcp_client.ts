// The only MCP client (ADR-110): the official SDK over streamable HTTP, for discovery and for tool calls, on both
// protocol generations. Not a "use node" module: it runs in the default Convex runtime (install, legacy polls) and in
// Node actions. What OpenGroow adds: its headers and time budget, no re-send of a tool call, and the failure report.

import { Client, StreamableHTTPClientTransport, type PriorDiscovery, type Tool } from "@modelcontextprotocol/client";
import { McpToolError, type McpErrorEnvelope, type McpFailureInfo } from "./mcp_errors.js";
import { boundReport, eventDataOf, filterSecrets, filterSecretsInValue, serverReport, type ServerAnswer } from "./mcp_error_report.js";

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
};

export type McpConnectionOptions = {
  headers?: Record<string, string>;
  /** The budget of one operation, connection included. */
  timeoutMs: number;
  /** What an earlier connection to this server negotiated (`peer()`): the negotiation is then not repeated. */
  peer?: string;
};

export type McpConnection = {
  listTools(): Promise<Tool[]>;
  /** `inputSchema` is the tool's own schema: it names the arguments the modern revision also sends as headers. */
  callTool(tool: string, args: Record<string, unknown>, inputSchema?: unknown): Promise<McpToolResult>;
  /** What was negotiated, to give to the next connection to the same server. */
  peer(): string | undefined;
  close(): Promise<void>;
};

const CLIENT_INFO = { name: "opengroow", version: "1" };
const MAX_LIST_PAGES = 50;
/** How much of one answer is kept. The report cuts far below: this only bounds the memory. */
const CAPTURE_LIMIT = 200_000;
/** Headers that are no secret: every other value sent to the server is removed from what it echoes. */
const PUBLIC_HEADERS = /^(accept|content-type|user-agent|mcp-protocol-version)$/i;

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
  exchange.headers = {};
  response.headers.forEach((value, name) => (exchange.headers![name] = value));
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

/** The keys and tokens this connection sends, to be removed from anything the server says. */
function secretsOf(url: string, headers: Record<string, string>): string[] {
  const sent = Object.entries(headers).filter(([name]) => !PUBLIC_HEADERS.test(name)).flatMap(([, value]) => [value, value.replace(/^(Bearer|Basic|Token)\s+/i, "")]);
  const target = URL.canParse(url) ? new URL(url) : undefined;
  return [...sent, ...(target ? [decodeURIComponent(target.password), ...target.searchParams.values()] : [])].filter((secret) => secret.length >= 6);
}

function toResult(answer: { structuredContent?: unknown; content?: unknown; isError?: boolean }): McpToolResult {
  const content = (answer.content ?? []) as McpContentBlock[];
  const text = content.find((block) => block.type === "text")?.text;
  const structured = answer.structuredContent ?? (text === undefined ? undefined : parseJson(text));
  return { structuredContent: structured, content, isError: answer.isError === true };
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
  });
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    fetch: recordingFetch,
    requestInit: { headers, redirect: "manual" },
    reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 1_000, maxReconnectionDelay: 1_000, reconnectionDelayGrowFactor: 1 },
  });
  let connected = false;
  let stale = false;

  /** The failure of one operation, built from what the server actually answered. */
  async function failure(operation: string, what: string, error: unknown, timedOut: boolean, since: number): Promise<McpToolError> {
    const made = exchanges.slice(since);
    const own = made.filter((exchange) => exchange.method === operation).at(-1);
    const last = own ?? made.filter((exchange) => !exchange.method?.startsWith("notifications/")).at(-1);
    // An answer that never ends must not hold the failure back.
    await Promise.race([last?.read, new Promise((resolve) => setTimeout(resolve, 200))]);
    const message = filterSecrets(error instanceof Error ? error.message : String(error), secrets);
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
      const answer = await operate("tools/call", what, (request) =>
        client.callTool(
          { name: tool, arguments: args },
          { ...request, toolDefinition: { name: tool, inputSchema: (isRecord(inputSchema) ? inputSchema : { type: "object" }) as Tool["inputSchema"] } },
        ),
      );
      const result = toResult(answer);
      const exchange = exchanges.filter((candidate) => candidate.method === "tools/call").at(-1)!;
      await exchange.read;
      result.report = serverReport(exchange, secrets);
      result.redacted = filterSecretsInValue(result.structuredContent, secrets);
      if (!result.isError) return result;
      const envelope = isRecord(result.redacted) ? (result.redacted as McpErrorEnvelope) : undefined;
      const failed = new McpToolError(`MCP tool error in ${tool}:\n${result.report}`, { kind: "tool_error", envelope, sent: true });
      console.warn(failed.message);
      throw failed;
    },

    peer() {
      if (stale) return undefined;
      if (!connected) return options.peer;
      const discover = client.getDiscoverResult();
      if (!discover) return JSON.stringify({ kind: "legacy" });
      const { instructions: _instructions, ...kept } = discover;
      return JSON.stringify({ kind: "modern", discover: kept });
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
