import { describe, expect, it, vi, afterEach } from "vitest";
import { callMcpTool } from "../mcp_client";
import { classifyMcpFailure, McpToolError } from "../mcp_errors";
import { fakeMcpFetch, httpAnswer, type FakeAnswer } from "./helpers/fake_mcp_server.helpers";

const URL = "https://article-mcp.test/mcp";

function envelope(fields: Record<string, unknown>) {
  return { isError: true, hint: "h", message: "m", ...fields };
}

function toolErrorResponse(env: unknown, rawText?: string): FakeAnswer {
  return { result: { isError: true, content: [{ type: "text", text: rawText ?? JSON.stringify(env) }] } };
}

async function failureOf(answer: FakeAnswer): Promise<unknown> {
  vi.stubGlobal("fetch", vi.fn(fakeMcpFetch(() => answer)));
  try {
    await callMcpTool(URL, "some_tool", {}, { timeoutMs: 2_000 });
  } catch (err) {
    return err;
  }
  throw new Error("expected a failure");
}

describe("typed MCP errors", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("carries the parsed envelope, and the whole answer as its message", async () => {
    const env = envelope({ errorCategory: "validation", errorCode: "recipe_invalid" });
    const err = await failureOf(toolErrorResponse(env));
    expect(err).toBeInstanceOf(McpToolError);
    expect((err as McpToolError).envelope).toMatchObject(env);
    expect((err as Error).message).toContain("MCP tool error in some_tool");
    expect((err as Error).message).toContain("recipe_invalid");
  });

  it("carries the HTTP status of a failed call", async () => {
    const err = await failureOf(httpAnswer(503));
    expect(err).toBeInstanceOf(McpToolError);
    expect((err as McpToolError).status).toBe(503);
    expect((err as Error).message).toContain("HTTP 503");
  });
});

describe("classifyMcpFailure", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const table: Array<[string, Record<string, unknown>, string]> = [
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
    expect(classifyMcpFailure(await failureOf(httpAnswer(502)))).toBe("transient");
    expect(classifyMcpFailure(await failureOf(httpAnswer(404)))).toBe("other");
  });

  it("ranks unreadable answers as other, never transient", async () => {
    // Text that mentions a network word but is no envelope must not be taken for a network failure.
    expect(classifyMcpFailure(await failureOf(toolErrorResponse(null, "upstream exploded, ECONNRESET")))).toBe("other");
    expect(classifyMcpFailure(await failureOf({ result: { content: [{ type: "mystery" }] } }))).toBe("other");
  });

  it("ranks a JSON-RPC protocol error and anything unknown as other", async () => {
    expect(classifyMcpFailure(await failureOf({ error: { code: -32603, message: "boom" } }))).toBe("other");
    expect(classifyMcpFailure(new Error("whatever"))).toBe("other");
    expect(classifyMcpFailure("string")).toBe("other");
  });
});
