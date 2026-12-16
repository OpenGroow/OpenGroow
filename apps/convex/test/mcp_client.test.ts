import { afterEach, describe, expect, it, vi } from "vitest";
import { callMcpTool, openMcpConnection } from "../mcp_client";
import { classifyMcpFailure, McpToolError } from "../mcp_errors";
import { httpAnswer, stubFakeMcp, stubSdkServer, type FakeAnswer, type Generation, type RpcRequest } from "./helpers/fake_mcp_server.helpers";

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

it("does not wait for a stream left open once nothing more of it can be kept", async () => {
  serverAnswering("legacy", (request) => {
    const message = { jsonrpc: "2.0", id: request.id, result: { content: [], structuredContent: { jobId: "job-1", log: "x".repeat(300_000) } } };
    const body = new ReadableStream({ start: (controller) => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(message)}\n\n`)) });
    return { http: new Response(body, { headers: { "content-type": "text/event-stream" } }) };
  });
  const result = await callMcpTool(URL, "produce", {}, { timeoutMs: 2_000 });
  expect(result.structuredContent).toMatchObject({ jobId: "job-1" });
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
