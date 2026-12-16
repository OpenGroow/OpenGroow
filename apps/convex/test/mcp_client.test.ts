import { afterEach, describe, expect, it, vi } from "vitest";
import { callMcpTool, openMcpConnection } from "../mcp_client";
import { classifyMcpFailure, McpToolError } from "../mcp_errors";
import { httpAnswer, stubFakeMcp, stubSdkServer, stubSdkTaskServer, type FakeAnswer, type Generation, type RpcRequest } from "./helpers/fake_mcp_server.helpers";

// The only MCP client (ADR-110): the official SDK, for both protocol generations, without any re-send of a tool call and
// without losing anything a server answered on a failure.

const URL = "https://video.example.com/mcp";
const KEY = "agent-api-key-123456";
const headers = { Authorization: `Bearer ${KEY}` };
const GENERATIONS: Generation[] = ["legacy", "modern"];

afterEach(() => {
  vi.unstubAllGlobals();
});

const failureOf = (promise: Promise<unknown>): Promise<McpToolError> =>
  promise.then(
    () => Promise.reject(new Error("expected a failure")),
    (error: McpToolError) => error,
  );

const tools = [{ name: "produce", inputSchema: { type: "object" } }, { name: "fail", inputSchema: { type: "object" } }];
const answer = (name: string) =>
  name === "fail"
    ? { isError: true, content: [{ type: "text", text: "first block" }, { type: "text", text: "second block" }], structuredContent: { reason: "quota" } }
    : { content: [{ type: "text", text: '{"jobId":"job-1"}' }], structuredContent: { jobId: "job-1" } };

describe.each(GENERATIONS)("a %s server built with the official SDK", (generation) => {
  it("lists its tools and answers a call", async () => {
    stubSdkServer(generation, tools, answer);
    const connection = openMcpConnection(URL, { timeoutMs: 2_000 });
    expect((await connection.listTools()).map((tool) => tool.name)).toEqual(["produce", "fail"]);
    const result = await connection.callTool("produce", { n: 1 });
    expect(result).toMatchObject({ isError: false, structuredContent: { jobId: "job-1" } });
    await connection.close();
  });

  it("reports every block and the structured content of a tool error", async () => {
    stubSdkServer(generation, tools, answer);
    const error = await failureOf(callMcpTool(URL, "fail", {}, { timeoutMs: 2_000 }));
    expect(error.kind).toBe("tool_error");
    for (const part of ["first block", "second block", '"reason":"quota"', "HTTP 200"]) expect(error.message).toContain(part);
  });

  it("negotiates once, then needs only what the protocol requires", async () => {
    const server = stubSdkServer(generation, tools, answer);
    const first = openMcpConnection(URL, { timeoutMs: 2_000 });
    await first.callTool("produce", {});
    const peer = first.peer();
    await first.close();
    server.seen.length = 0;
    const next = openMcpConnection(URL, { timeoutMs: 2_000, peer });
    await next.callTool("produce", {});
    await next.close();
    expect(server.seen).toEqual(generation === "modern" ? ["tools/call"] : ["initialize", "notifications/initialized", "tools/call"]);
  });

  it("still tells what it negotiated once it is closed", async () => {
    stubSdkServer(generation, tools, answer);
    const connection = openMcpConnection(URL, { timeoutMs: 2_000 });
    await connection.callTool("produce", {});
    const open = connection.peer();
    await connection.close();
    expect(connection.peer()).toBe(open);
    expect(JSON.parse(open!).kind).toBe(generation === "modern" ? "modern" : "legacy");
  });
});

/** A server whose tool answers what the test says, and how often it was asked. */
function serverAnswering(generation: Generation, answerWith: (request: RpcRequest) => FakeAnswer) {
  const server = stubFakeMcp(answerWith, { generation });
  return { ...server, calls: () => server.methods().filter((method) => method === "tools/call").length };
}

const call = (options: { timeoutMs?: number; inputSchema?: unknown } = {}) =>
  failureOf(callMcpTool(URL, "produce", {}, { timeoutMs: options.timeoutMs ?? 2_000, headers, ...(options.inputSchema ? { inputSchema: options.inputSchema } : {}) }));

describe("a tool call is never sent twice by the client", () => {
  it("does not answer an input_required by calling again", async () => {
    const server = serverAnswering("modern", () => ({ result: { resultType: "input_required", inputRequests: {}, requestState: "s" } }));
    const error = await call();
    expect(error.kind).toBe("invalid_answer");
    expect(server.calls()).toBe(1);
  });

  it("does not call again after a header mismatch, and mirrors the declared parameter headers", async () => {
    const server = serverAnswering("modern", () => ({ error: { code: -32020, message: "Header mismatch" }, status: 400 }));
    const inputSchema = { type: "object", properties: { a: { type: "string", "x-mcp-header": "A" } } };
    await failureOf(callMcpTool(URL, "produce", { a: "x" }, { timeoutMs: 2_000, inputSchema }));
    expect(server.calls()).toBe(1);
    expect(server.seen.at(-1)!.headers["mcp-param-a"]).toBe("x");
  });

  it("does not follow a redirect", async () => {
    const server = serverAnswering("legacy", () => httpAnswer(307, "", { location: "https://video.example.com/elsewhere" }));
    const error = await call();
    expect(error).toMatchObject({ kind: "http_error", status: 307 });
    expect(error.message).toContain("location: https://video.example.com/elsewhere");
    expect(server.calls()).toBe(1);
  });
});

describe.each(GENERATIONS)("the failures of a %s server", (generation) => {
  it("keeps the code, message and data of a JSON-RPC error", async () => {
    serverAnswering(generation, () => ({ error: { code: -32602, message: "bad arguments", data: { issues: [{ path: "/a", problem: "too long" }] } } }));
    const error = await call();
    expect(error).toMatchObject({ kind: "rpc_error", rpcCode: -32602, sent: true });
    expect(error.message).toContain("bad arguments");
    expect(error.message).toContain('"problem":"too long"');
  });

  it("reads the JSON-RPC code of an error sent with an HTTP error status", async () => {
    serverAnswering(generation, () => ({ error: { code: -32602, message: "bad arguments" }, status: 400 }));
    expect(await call()).toMatchObject({ status: 400, rpcCode: -32602 });
  });

  it("keeps the status and the body of an HTTP error", async () => {
    serverAnswering(generation, () => httpAnswer(429, "slow down", { "retry-after": "7" }));
    const error = await call();
    expect(error).toMatchObject({ kind: "http_error", status: 429, sent: true });
    expect(error.message).toContain("HTTP 429");
    expect(error.message).toContain("retry-after: 7");
    expect(error.message).toContain("slow down");
    expect(classifyMcpFailure(error)).toBe("other");
  });

  it("keeps the fields the SDK drops and the answers it refuses", async () => {
    serverAnswering(generation, () => ({ result: { isError: true, content: [{ type: "text", text: "no", extra: "unknown-block-field" }], extraResult: "unknown-result-field" } }));
    const dropped = await call();
    expect(dropped.message).toContain("unknown-block-field");
    expect(dropped.message).toContain("unknown-result-field");

    serverAnswering(generation, () => ({ result: { isError: true, content: [{ type: "mystery", detail: "still readable" }] } }));
    const refused = await call();
    expect(refused.kind).toBe("invalid_answer");
    expect(refused.message).toContain("still readable");
  });

  it("never carries the API key", async () => {
    serverAnswering(generation, () => httpAnswer(500, `failed for Bearer ${KEY} at https://files.example.com/a?sig=abcdef`));
    const error = await call();
    expect(error.message).not.toContain(KEY);
    expect(error.message).not.toContain("abcdef");
    expect(classifyMcpFailure(error)).toBe("transient");
  });

  it("classifies a timeout and a lost connection as transient", async () => {
    serverAnswering(generation, () => new Promise<FakeAnswer>(() => undefined) as never);
    const late = await call({ timeoutMs: 200 });
    expect(late).toMatchObject({ kind: "timeout", sent: true });
    expect(classifyMcpFailure(late)).toBe("transient");

    serverAnswering(generation, () => {
      throw new TypeError("error sending request for url (https://video.example.com/mcp?token=abcdef)");
    });
    const lost = await call();
    expect(lost).toMatchObject({ kind: "network", sent: true });
    expect(lost.message).not.toContain("abcdef");
    expect(classifyMcpFailure(lost)).toBe("transient");
  });
});

it("says nothing was sent when the server cannot be reached at all", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fetch failed"))));
  const error = await call();
  expect(error).toMatchObject({ kind: "network", sent: false });
});

it("accepts a success with no content, and a text that is not JSON", async () => {
  stubFakeMcp(() => ({ result: { content: [{ type: "text", text: "plain words" }] } }));
  const result = await callMcpTool(URL, "produce", {}, { timeoutMs: 2_000 });
  expect(result.structuredContent).toBeUndefined();
  stubFakeMcp(() => ({ result: { content: [] } }));
  await expect(callMcpTool(URL, "produce", {}, { timeoutMs: 2_000 })).resolves.toMatchObject({ content: [] });
});

it("reads the JSON of a text-only answer as its structured content", async () => {
  stubFakeMcp(() => ({ result: { content: [{ type: "text", text: '{"status":"ok"}' }] } }));
  await expect(callMcpTool(URL, "produce", {}, { timeoutMs: 2_000 })).resolves.toMatchObject({ structuredContent: { status: "ok" } });
});

// Tasks (ADR-111): the extension is declared when the caller follows a task, and a task is read with tasks/get; the tool
// call is never sent again for it.
describe("a server that answers a tool call with a task", () => {
  const CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";
  const EXTENSION = "io.modelcontextprotocol/tasks";
  const started = () => ({ resultType: "task", taskId: "task-1", status: "working", ttlMs: null, pollIntervalMs: 250, createdAt: "2026-01-01T00:00:00Z" });
  const declared = (request: { params?: Record<string, unknown> }) =>
    ((request.params?._meta as Record<string, { extensions?: Record<string, unknown> }> | undefined)?.[CAPABILITIES]?.extensions ?? {})[EXTENSION];

  it("hands back the task, and declares the extension on the call", async () => {
    const server = stubSdkTaskServer({ started, read: () => ({ taskId: "task-1", status: "working", ttlMs: null }) });
    const connection = openMcpConnection(URL, { timeoutMs: 2_000, tasks: true });
    const result = await connection.callTool("produce", { n: 1 });
    await connection.close();
    expect(result.task).toMatchObject({ taskId: "task-1", status: "working", pollIntervalMs: 250, ttlMs: null });
    const call = server.seen.find((request) => request.method === "tools/call")!;
    expect(declared(call)).toEqual({});
    expect(server.methods().filter((method) => method === "tools/call")).toHaveLength(1);
  });

  it("does not declare the extension unless the caller follows a task", async () => {
    const server = stubSdkTaskServer({ started, read: () => ({ taskId: "task-1", status: "working", ttlMs: null }) });
    await failureOf(callMcpTool(URL, "produce", {}, { timeoutMs: 2_000 }));
    expect(declared(server.seen.find((request) => request.method === "tools/call")!)).toBeUndefined();
  });

  it("reads a completed task with tasks/get: the result is inline, no tool call is sent again", async () => {
    const server = stubSdkTaskServer({
      started,
      read: () => ({ taskId: "task-1", status: "completed", ttlMs: null, result: { content: [{ type: "text", text: "{}" }], structuredContent: { videoUrl: "https://cdn.example.com/a.mp4" }, isError: false } }),
    });
    const connection = openMcpConnection(URL, { timeoutMs: 2_000, tasks: true });
    await connection.callTool("produce", {});
    const task = await connection.getTask("task-1");
    await connection.close();
    expect(task.status).toBe("completed");
    expect(task.result).toMatchObject({ isError: false, structuredContent: { videoUrl: "https://cdn.example.com/a.mp4" } });
    const get = server.seen.find((request) => request.method === "tasks/get")!;
    expect(get.headers["mcp-name"]).toBe("task-1");
    expect(declared(get)).toEqual({});
    expect(server.methods().filter((method) => method === "tools/call")).toHaveLength(1);
  });

  it("keeps the error and the message of a failed task, and the state of an input_required one", async () => {
    stubSdkTaskServer({
      started,
      read: (taskId) =>
        taskId === "task-1"
          ? { taskId, status: "failed", ttlMs: null, statusMessage: "quota exceeded", error: { code: -32000, message: "Quota", data: { isRetryable: true } } }
          : { taskId, status: "input_required", ttlMs: 60_000, inputRequests: { a: { method: "elicitation/create", params: {} } } } as never,
    });
    const connection = openMcpConnection(URL, { timeoutMs: 2_000, tasks: true });
    expect(await connection.getTask("task-1")).toMatchObject({ status: "failed", statusMessage: "quota exceeded", error: { code: -32000, message: "Quota", data: { isRetryable: true } } });
    expect(await connection.getTask("task-2")).toMatchObject({ status: "input_required", ttlMs: 60_000 });
    await connection.close();
  });
});
