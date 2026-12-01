import { describe, expect, it, vi, afterEach } from "vitest";
import { callMcpTool } from "../mcp_node";
import { classifyMcpFailure, McpToolError } from "../mcp_errors";

const URL = "https://article-mcp.test/mcp";

function envelope(fields: Record<string, unknown>) {
  return { isError: true, hint: "h", message: "m", ...fields };
}

function jsonAnswer(body: unknown) {
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function toolErrorResponse(env: unknown, rawText?: string) {
  return jsonAnswer({
    result: { isError: true, content: [{ type: "text", text: rawText ?? JSON.stringify(env) }] },
  });
}

function httpResponse(status: number, statusText: string) {
  return {
    ok: false,
    status,
    statusText,
    headers: { get: () => null },
    json: async () => ({}),
    text: async () => "",
  };
}

async function failureOf(response: unknown): Promise<unknown> {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
  try {
    await callMcpTool(URL, "some_tool", {});
  } catch (err) {
    return err;
  }
  throw new Error("expected a failure");
}

describe("typed MCP errors", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("carries the parsed envelope and keeps the historical message", async () => {
    const env = envelope({ errorCategory: "validation", errorCode: "recipe_invalid" });
    const err = await failureOf(toolErrorResponse(env));
    expect(err).toBeInstanceOf(McpToolError);
    expect((err as McpToolError).envelope).toMatchObject(env);
    expect((err as Error).message).toBe(`MCP tool error in some_tool: ${JSON.stringify(env)}`);
  });

  it("carries the HTTP status of a failed call", async () => {
    const err = await failureOf(httpResponse(503, "Service Unavailable"));
    expect(err).toBeInstanceOf(McpToolError);
    expect((err as McpToolError).status).toBe(503);
    expect((err as Error).message).toMatch(/503 Service Unavailable/);
  });
});

describe("classifyMcpFailure", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const table: Array<[string, Record<string, unknown>, string]> = [
    ["recipe invalid", { errorCategory: "validation", errorCode: "recipe_invalid", isRetryable: true }, "recipe_invalid"],
    [
      "content invalid",
      { errorCategory: "validation", errorCode: "content_invalid", issues: [{ path: "a", problem: "p" }] },
      "content_invalid",
    ],
    [
      "schema version mismatch",
      { errorCategory: "conflict", errorCode: "schema_version_mismatch", details: { schemaVersion: "2" } },
      "schema_version_mismatch",
    ],
    ["retryable external api", { errorCategory: "external_api", isRetryable: true }, "transient"],
    ["retryable database", { errorCategory: "database", isRetryable: true }, "transient"],
    ["non retryable external api", { errorCategory: "external_api", isRetryable: false }, "other"],
    ["generic validation", { errorCategory: "validation", errorCode: "invalid_arguments" }, "other"],
    ["idempotency conflict", { errorCategory: "conflict", errorCode: "idempotency_conflict" }, "idempotency_conflict"],
    ["not found", { errorCategory: "not_found" }, "other"],
    ["not configured", { errorCategory: "not_configured" }, "other"],
    ["failed", { errorCategory: "failed" }, "other"],
    ["unknown", { errorCategory: "unknown", isRetryable: true }, "other"],
    ["unknown category", { errorCategory: "something_new", isRetryable: true }, "other"],
    ["legacy envelope without category", { details: { status: "failed" } }, "other"],
  ];

  for (const [name, fields, expected] of table) {
    it(`ranks ${name} as ${expected}`, async () => {
      const err = await failureOf(toolErrorResponse(envelope(fields)));
      expect(classifyMcpFailure(err)).toBe(expected);
    });
  }

  it("ranks a 5xx answer as transient and a 4xx answer as other", async () => {
    expect(classifyMcpFailure(await failureOf(httpResponse(502, "Bad Gateway")))).toBe("transient");
    expect(classifyMcpFailure(await failureOf(httpResponse(404, "Not Found")))).toBe("other");
  });

  it("ranks network failures and timeouts as transient", () => {
    expect(classifyMcpFailure(new TypeError("fetch failed"))).toBe("transient");
    const abort = new Error("This operation was aborted");
    abort.name = "AbortError";
    expect(classifyMcpFailure(abort)).toBe("transient");
    expect(classifyMcpFailure(new Error("connect ECONNREFUSED 127.0.0.1:1"))).toBe("transient");
    expect(classifyMcpFailure(new Error("getaddrinfo ENOTFOUND example.com"))).toBe("transient");
  });

  it("ranks unreadable answers as other, never transient", async () => {
    // Text that mentions a network word but is no envelope must not be taken for a network failure.
    expect(classifyMcpFailure(await failureOf(toolErrorResponse(null, "upstream exploded, ECONNRESET")))).toBe("other");
    expect(classifyMcpFailure(await failureOf(jsonAnswer({ result: { content: [] } })))).toBe("other");
    expect(
      classifyMcpFailure(await failureOf(jsonAnswer({ result: { content: [{ type: "text", text: "not json" }] } }))),
    ).toBe("other");
    const sseNoData = {
      ok: true,
      status: 200,
      statusText: "OK",
      headers: { get: () => "text/event-stream" },
      json: async () => ({}),
      text: async () => "event: message\n\n",
    };
    expect(classifyMcpFailure(await failureOf(sseNoData))).toBe("other");
  });

  it("ranks a JSON-RPC protocol error and anything unknown as other", async () => {
    expect(classifyMcpFailure(await failureOf(jsonAnswer({ error: { message: "boom" } })))).toBe("other");
    expect(classifyMcpFailure(new Error("whatever"))).toBe("other");
    expect(classifyMcpFailure("string")).toBe("other");
  });
});
