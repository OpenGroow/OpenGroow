// The standard `tools/list` of an MCP server over the streamable-http transport (ADR-094, #273). Not a "use node" module:
// it only needs `fetch`, so the install actions can use it. `callMcpTool` (mcp_node.ts) only does `tools/call`.

/** A tool as a server describes it, schemas kept as canonical JSON strings (Convex refuses stored `$ref` / `$defs` keys). */
export type NativeTool = {
  name: string;
  description?: string;
  inputSchemaJson: string;
  outputSchemaJson?: string;
  executionJson?: string;
};

/**
 * Why a server could not be read. `retryable`: asking again later may succeed (unreachable, 5xx, timeout, 429).
 * `authRequired`: the server answered 401/403, which only credentials can change (#268).
 */
export class McpDiscoveryError extends Error {
  constructor(message: string, readonly retryable: boolean, readonly authRequired = false) {
    super(message);
    this.name = "McpDiscoveryError";
  }
}

const MAX_PAGES = 50;
const TIMEOUT_MS = 20_000;
const PROTOCOL_VERSION = "2025-03-26";

/** JSON with sorted keys and no whitespace: the same content always gives the same text, hence the same fingerprint. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, child]) => [key, sortKeys(child)]),
    );
  }
  return value;
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

type Session = { headers: Record<string, string> };
class SessionRequired extends Error {}

/**
 * Lists every tool of the server, following `nextCursor`. A stateless server is asked directly; a server that wants a
 * session (`initialize`, `Mcp-Session-Id`) is initialised once and asked again. Credentials in `headers` are sent, never kept.
 */
export async function listMcpTools(url: string, headers: Record<string, string> = {}): Promise<NativeTool[]> {
  try {
    return await listAll(url, { headers });
  } catch (error) {
    if (!(error instanceof SessionRequired)) throw error;
  }
  return await listAll(url, await initialize(url, headers));
}

async function listAll(url: string, session: Session): Promise<NativeTool[]> {
  const tools = new Map<string, NativeTool>();
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await rpc(url, session, "tools/list", cursor === undefined ? {} : { cursor });
    if (!isRecord(result) || !Array.isArray(result.tools)) throw new McpDiscoveryError("the answer to tools/list has no tool list", false);
    for (const raw of result.tools) {
      const tool = toNativeTool(raw);
      tools.set(tool.name, tool);
    }
    cursor = typeof result.nextCursor === "string" && result.nextCursor !== "" ? result.nextCursor : undefined;
    if (cursor === undefined) return [...tools.values()];
  }
  throw new McpDiscoveryError(`tools/list did not end after ${MAX_PAGES} pages`, false);
}

function toNativeTool(raw: unknown): NativeTool {
  if (!isRecord(raw) || typeof raw.name !== "string" || raw.name === "") {
    throw new McpDiscoveryError("tools/list returned a tool without a name", false);
  }
  return {
    name: raw.name,
    ...(typeof raw.description === "string" ? { description: raw.description } : {}),
    inputSchemaJson: canonicalJson(isRecord(raw.inputSchema) ? raw.inputSchema : { type: "object" }),
    ...(isRecord(raw.outputSchema) ? { outputSchemaJson: canonicalJson(raw.outputSchema) } : {}),
  };
}

async function initialize(url: string, headers: Record<string, string>): Promise<Session> {
  const { sessionId } = await post(url, { headers }, "initialize", {
    protocolVersion: PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: "opengroow", version: "1" },
  });
  const session: Session = {
    headers: { ...headers, "MCP-Protocol-Version": PROTOCOL_VERSION, ...(sessionId ? { "Mcp-Session-Id": sessionId } : {}) },
  };
  await post(url, session, "notifications/initialized", undefined, false).catch(() => undefined);
  return session;
}

async function rpc(url: string, session: Session, method: string, params: Record<string, unknown>): Promise<unknown> {
  return (await post(url, session, method, params)).result;
}

async function post(url: string, session: Session, method: string, params?: Record<string, unknown>, expectAnswer = true) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      signal: controller.signal,
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...session.headers },
      body: JSON.stringify({ jsonrpc: "2.0", ...(expectAnswer ? { id: 1 } : {}), method, ...(params ? { params } : {}) }),
    });
  } catch (error) {
    throw new McpDiscoveryError(`the server could not be reached (${error instanceof Error ? error.message : "network error"})`, true);
  } finally {
    clearTimeout(timeout);
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) throw new McpDiscoveryError(`the server refused the request (HTTP ${response.status})`, false, true);
    if (response.status >= 500 || response.status === 408 || response.status === 429) {
      throw new McpDiscoveryError(`the server failed (HTTP ${response.status})`, true);
    }
    if (method === "tools/list" && !session.headers["Mcp-Session-Id"]) throw new SessionRequired();
    throw new McpDiscoveryError(`the server answered HTTP ${response.status}`, false);
  }
  if (!expectAnswer) return { result: undefined, sessionId: undefined };
  const body = await readBody(response);
  if (isRecord(body) && isRecord(body.error)) {
    const message = typeof body.error.message === "string" ? body.error.message : "error";
    if (method === "tools/list" && /initiali[sz]|session/i.test(message)) throw new SessionRequired();
    throw new McpDiscoveryError(`the server answered an error to ${method}: ${message}`, false);
  }
  return { result: isRecord(body) ? body.result : undefined, sessionId: response.headers.get("mcp-session-id") ?? undefined };
}

async function readBody(response: Response): Promise<unknown> {
  try {
    if ((response.headers.get("content-type") ?? "").includes("text/event-stream")) {
      const line = (await response.text()).split("\n").find((l) => l.startsWith("data:"));
      return line ? JSON.parse(line.slice("data:".length).trim()) : undefined;
    }
    return await response.json();
  } catch {
    throw new McpDiscoveryError("the server answer cannot be read", false);
  }
}
