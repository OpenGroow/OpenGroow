import { describe, expect, it, vi, afterEach } from "vitest";
import { callMcpTool, callMcpToolDetailed } from "../mcp_node";
import { McpToolError } from "../mcp_errors";
import exchanges from "./fixtures/mcp/exchanges/native-video.json";

const URL = "https://article-mcp.test/mcp";

function jsonResponse(body: unknown, ok = true, status = 200, statusText = "OK") {
  return {
    ok,
    status,
    statusText,
    headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function sseResponse(body: unknown) {
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    headers: { get: (k: string) => (k === "content-type" ? "text/event-stream" : null) },
    text: async () => `event: message\ndata: ${JSON.stringify(body)}\n\n`,
    json: async () => {
      throw new Error("body is not JSON");
    },
  };
}

function stubFetch(response: unknown) {
  const fetchMock = vi.fn().mockResolvedValue(response);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const successBody = {
  result: { content: [{ type: "text", text: JSON.stringify({ status: "ok" }) }] },
};

describe("callMcpTool", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("parses the tool result from a plain JSON response", async () => {
    stubFetch(jsonResponse(successBody));
    const result = await callMcpTool(URL, "publish_article", { articleId: "a1" });
    expect(result).toEqual({ status: "ok" });
  });

  it("parses the tool result from a text/event-stream (SSE) response", async () => {
    stubFetch(sseResponse(successBody));
    const result = await callMcpTool(URL, "publish_article", { articleId: "a1" });
    expect(result).toEqual({ status: "ok" });
  });

  it("sends the JSON-RPC tools/call envelope with merged headers", async () => {
    const fetchMock = stubFetch(jsonResponse(successBody));
    await callMcpTool(URL, "publish_article", { articleId: "a1" }, {
      headers: { Authorization: "Bearer k" },
    });
    expect(fetchMock).toHaveBeenCalledWith(
      URL,
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          "Content-Type": "application/json",
          Authorization: "Bearer k",
        }),
        body: expect.stringContaining('"name":"publish_article"'),
      }),
    );
  });

  it("throws on a non-ok HTTP response", async () => {
    stubFetch(jsonResponse({}, false, 500, "Internal Server Error"));
    await expect(callMcpTool(URL, "publish_article", {})).rejects.toThrow(/500 Internal Server Error/);
  });

  it("throws on a JSON-RPC error envelope", async () => {
    stubFetch(jsonResponse({ error: { message: "boom" } }));
    await expect(callMcpTool(URL, "publish_article", {})).rejects.toThrow(/boom/);
  });

  it("throws when the tool result is flagged isError", async () => {
    stubFetch(
      jsonResponse({ result: { isError: true, content: [{ type: "text", text: "not allowed" }] } }),
    );
    await expect(callMcpTool(URL, "publish_article", {})).rejects.toThrow(/not allowed/);
  });
});

const exchange = (i: number) => exchanges[i]!.response;

describe("callMcpToolDetailed", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps structuredContent, content and isError of a native success", async () => {
    stubFetch(jsonResponse(exchange(0)));
    const r = await callMcpToolDetailed(URL, "produce_video", {});
    expect(r.isError).toBe(false);
    expect(r.structuredContent).toEqual({
      jobId: "00000000-0000-4000-8000-000000000001",
      status: "pending",
      deduplicated: false,
    });
    expect(r.content).toHaveLength(1);
  });

  it("keeps a failed job answer as a success (not isError)", async () => {
    stubFetch(jsonResponse(exchange(1)));
    const r = await callMcpToolDetailed(URL, "get_job_status", {});
    expect(r.isError).toBe(false);
    expect((r.structuredContent as { status: string }).status).toBe("failed");
  });

  it("accepts a native answer with empty content", async () => {
    stubFetch(jsonResponse(exchange(4)));
    const r = await callMcpToolDetailed(URL, "produce_video", {});
    expect(r.structuredContent).toEqual({ jobId: "00000000-0000-4000-8000-000000000001", deduplicated: false });
    expect(r.content).toEqual([]);
  });

  it("exposes parsed text as structuredContent for a text-only JSON answer", async () => {
    stubFetch(jsonResponse(successBody));
    const r = await callMcpToolDetailed(URL, "publish_article", {});
    expect(r.structuredContent).toEqual({ status: "ok" });
    expect(r.isError).toBe(false);
  });

  it("keeps a non-JSON text answer an explicit error", async () => {
    stubFetch(jsonResponse({ result: { content: [{ type: "text", text: "plain words" }] } }));
    await expect(callMcpToolDetailed(URL, "t", {})).rejects.toThrow(/non-JSON text: plain words/);
  });

  it.each([2, 3])("raises a structured tool error with the envelope on isError (exchange %i)", async (i) => {
    stubFetch(jsonResponse(exchange(i)));
    const err = await callMcpToolDetailed(URL, "produce_video", {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(McpToolError);
    const env = (err as McpToolError).envelope!;
    expect(env.errorCategory).toBeTruthy();
    expect(env.errorCode).toBeTruthy();
    expect(typeof env.isRetryable).toBe("boolean");
    expect(env.message).toBeTruthy();
  });

  it("carries issues in the envelope of a validation refusal", async () => {
    stubFetch(jsonResponse(exchange(3)));
    const err = (await callMcpToolDetailed(URL, "t", {}).catch((e: unknown) => e)) as McpToolError;
    expect(err.envelope?.issues?.[0]?.path).toBe("/conversation/turns");
  });

  it("reads the same answer over SSE", async () => {
    stubFetch(sseResponse(exchange(0)));
    const r = await callMcpToolDetailed(URL, "produce_video", {});
    expect((r.structuredContent as { status: string }).status).toBe("pending");
  });

  it("callMcpTool still returns the bare structured value", async () => {
    stubFetch(jsonResponse(exchange(4)));
    expect(await callMcpTool(URL, "produce_video", {})).toEqual({
      jobId: "00000000-0000-4000-8000-000000000001",
      deduplicated: false,
    });
  });
});
