import { createMcpHandler, Server } from "@modelcontextprotocol/server";
import { vi } from "vitest";
import * as z from "zod";

// The wire of a fake MCP server, installed as the global `fetch`. A test says what the tools answer; this speaks the
// protocol around it, as a server of an older revision (`initialize`) or of revision 2026-07-28 (`server/discover`).
// Every request that reaches the server is recorded, so a test can count them.

export type Generation = "legacy" | "modern";

export type RpcRequest = {
  method: string;
  id?: number;
  params?: Record<string, unknown> & { name?: string; arguments?: Record<string, unknown>; cursor?: string };
};

/** What a test answers a request with: a JSON-RPC result, a JSON-RPC error, or a whole HTTP answer. */
export type FakeAnswer =
  | { result: Record<string, unknown> }
  | { error: { code: number; message: string; data?: unknown }; status?: number }
  | { http: Response };

export type SeenRequest = { method: string; headers: Record<string, string>; params: RpcRequest["params"] };

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** An HTTP answer that is not a JSON-RPC one. */
export const httpAnswer = (status: number, body = "", headers: Record<string, string> = {}): FakeAnswer => ({ http: new Response(body === "" ? null : body, { status, headers }) });

export function fakeMcpFetch(handle: (request: RpcRequest) => Promise<FakeAnswer> | FakeAnswer, options: { generation?: Generation; seen?: SeenRequest[] } = {}) {
  return async (_url: unknown, init: RequestInit = {}): Promise<Response> => {
    const generation = options.generation ?? "legacy";
    if ((init.method ?? "GET") !== "POST") return new Response(null, { status: 405 });
    const request = JSON.parse(String(init.body)) as RpcRequest;
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((value, name) => (headers[name] = value));
    options.seen?.push({ method: request.method, headers, params: request.params });
    const reply = (result: Record<string, unknown>) =>
      json({ jsonrpc: "2.0", id: request.id, result: generation === "modern" ? { resultType: "complete", ...result } : result });
    if (request.id === undefined) return new Response(null, { status: 202 });
    if (request.method === "server/discover") {
      if (generation === "legacy") return json({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: "Method not found" } });
      return reply({ supportedVersions: ["2026-07-28"], capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" }, ttlMs: 0, cacheScope: "private" });
    }
    if (request.method === "initialize") return reply({ protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } });
    const answer = await handle(request);
    if ("http" in answer) return answer.http;
    if ("error" in answer) return json({ jsonrpc: "2.0", id: request.id, error: answer.error }, answer.status ?? 200);
    return reply(request.method === "tools/list" && generation === "modern" ? { ttlMs: 0, cacheScope: "private", ...answer.result } : answer.result);
  };
}

export function stubFakeMcp(handle: (request: RpcRequest) => Promise<FakeAnswer> | FakeAnswer, options: { generation?: Generation } = {}) {
  const seen: SeenRequest[] = [];
  vi.stubGlobal("fetch", vi.fn(fakeMcpFetch(handle, { ...options, seen })));
  return { seen, methods: () => seen.map((request) => request.method) };
}

export type SdkTool = { name: string; inputSchema: Record<string, unknown>; outputSchema?: Record<string, unknown> };

/**
 * A server built with the official server SDK, installed as the global `fetch`: `modern` serves only revision
 * 2026-07-28, `legacy` answers as the older revisions do (the SDK's own stateless fallback).
 */
export function stubSdkServer(generation: Generation, tools: SdkTool[], call: (name: string, args: Record<string, unknown>) => Record<string, unknown>) {
  const handler = createMcpHandler(
    () => {
      const server = new Server({ name: "sdk-fake", version: "1" }, { capabilities: { tools: {} } });
      server.setRequestHandler("tools/list", async () => ({ tools: tools as never }));
      server.setRequestHandler("tools/call", async (request) => call(request.params.name, (request.params.arguments ?? {}) as Record<string, unknown>) as never);
      return server;
    },
    generation === "modern" ? { legacy: "reject" } : {},
  );
  const seen: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      if (method === "POST") seen.push((JSON.parse(String(init.body)) as RpcRequest).method);
      // A server without the modern envelope is what an older one looks like to the client's probe.
      if (generation === "legacy" && String(init.body ?? "").includes('"server/discover"')) {
        return json({ jsonrpc: "2.0", id: (JSON.parse(String(init.body)) as RpcRequest).id, error: { code: -32601, message: "Method not found" } });
      }
      return handler.fetch(new Request(url, { method, headers: init.headers, ...(init.body ? { body: init.body } : {}), signal: init.signal }));
    }),
  );
  return { seen };
}

/**
 * Puts the protocol in front of a `fetch` mock that only knows tool answers: the mock receives the tool requests (and
 * any request that is not MCP), and answers them with `{ok, status, json()}` whose body is a `result` or an `error`.
 */
export function mcpAnswering(mock: (url: string, init: RequestInit) => unknown) {
  return async (target: string | URL, init: RequestInit = {}): Promise<unknown> => {
    // The SDK transport gives a URL object; the mocks read the address as text.
    const url = String(target);
    let request: Partial<RpcRequest> & { jsonrpc?: string } = {};
    try {
      request = JSON.parse(String(init.body)) as typeof request;
    } catch {
      // Not an MCP request.
    }
    if (request.jsonrpc !== "2.0") return mock(url, init);
    if (request.method !== "tools/call" && request.method !== "tools/list") return fakeMcpFetch(() => ({ result: {} }))(url, init);
    const answer = (await mock(url, init)) as { ok?: boolean; status?: number; json: () => Promise<Record<string, unknown>> } | Response;
    if (answer instanceof Response) return answer;
    if (answer.ok === false) return new Response(null, { status: answer.status ?? 500 });
    return json({ jsonrpc: "2.0", id: request.id, ...(await answer.json()) });
  };
}

export type TaskFields = { taskId: string; status: string; ttlMs: number | null; createdAt?: string; pollIntervalMs?: number; statusMessage?: string; result?: Record<string, unknown>; error?: { code: number; message: string; data?: unknown } };

/**
 * A server of revision 2026-07-28 built with the official server SDK that answers `tools/call` with a task of the Tasks
 * extension and serves `tasks/get` (there is no other task method). The SDK has no Tasks runtime on the server side either:
 * the task answer is produced by a middleware around the tool handler, outside the SDK's validation of tool results.
 * `seen` holds each request's method, headers and `params`.
 */
export function stubSdkTaskServer(options: { tools?: SdkTool[]; started: (name: string, args: Record<string, unknown>) => TaskFields | Record<string, unknown>; read: (taskId: string, reads: number) => TaskFields }) {
  const reads = new Map<string, number>();
  const handler = createMcpHandler(
    () => {
      const server = new Server({ name: "sdk-task-fake", version: "1" }, { capabilities: { tools: {} } });
      server.setRequestHandler("tools/list", async () => ({ tools: (options.tools ?? [{ name: "produce", inputSchema: { type: "object" } }]) as never }));
      server.setRequestHandler("tools/call", async () => ({ content: [] }));
      // The middleware answers in place of the handler: its answer is not validated as a CallToolResult.
      server.use("tools/call", (async (request: { params: { name: string; arguments?: Record<string, unknown> } }) =>
        options.started(request.params.name, request.params.arguments ?? {})) as never);
      (server as unknown as { setRequestHandler(name: string, schemas: unknown, handler: (params: { taskId: string }) => unknown): void }).setRequestHandler(
        "tasks/get",
        { params: z.object({ taskId: z.string() }).passthrough() },
        async (params) => {
          const n = (reads.get(params.taskId) ?? 0) + 1;
          reads.set(params.taskId, n);
          return { resultType: "complete", ...options.read(params.taskId, n) };
        },
      );
      return server;
    },
    { legacy: "reject" },
  );
  const seen: SeenRequest[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      if (method === "POST") {
        const sent = JSON.parse(String(init.body)) as RpcRequest;
        const headers: Record<string, string> = {};
        new Headers(init.headers).forEach((value, name) => (headers[name] = value));
        seen.push({ method: sent.method, headers, params: sent.params });
      }
      return handler.fetch(new Request(url, { method, headers: init.headers, ...(init.body ? { body: init.body } : {}), signal: init.signal }));
    }),
  );
  return { seen, methods: () => seen.map((request) => request.method) };
}
