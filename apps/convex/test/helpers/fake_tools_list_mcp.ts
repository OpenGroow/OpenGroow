import { vi } from "vitest";

// An in-test fake of a third-party MCP server that answers only the standard `tools/list` (ADR-094, #273): it exposes no
// OpenGroow-specific tool, needs no `initialize`, and refuses every other method. Synthetic tools only.

export const FAKE_TOOLS_URL = "https://images.example.com/mcp";

export type FakeTool = {
  name: string;
  description?: string;
  inputSchema?: unknown;
  outputSchema?: unknown;
};

export type FakeToolsMcpOptions = {
  tools: FakeTool[];
  /** Answers this many tools per page with a `nextCursor` (pagination). */
  pageSize?: number;
  /** No answer at all: fetch rejects. */
  unreachable?: boolean;
  /** Every request fails with this HTTP status. */
  status?: number;
  /** A body that is not a `tools/list` answer. */
  garbage?: boolean;
};

export type FakeToolsMcp = {
  calls: Array<{ method: string; headers: Record<string, string>; params: Record<string, unknown> | undefined }>;
  options: FakeToolsMcpOptions;
};

function reply(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "Error",
    headers: { get: (k: string) => (k.toLowerCase() === "content-type" ? "application/json" : null) },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

/** Installs the fake as the global `fetch`. Call `vi.unstubAllGlobals()` after the test. */
export function stubToolsListMcp(options: FakeToolsMcpOptions): FakeToolsMcp {
  const fake: FakeToolsMcp = { calls: [], options };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: { body: string; headers: Record<string, string> }) => {
      if (fake.options.unreachable) throw new TypeError("fetch failed");
      const rpc = JSON.parse(init.body) as { id: number; method: string; params?: { cursor?: string } & Record<string, unknown> };
      fake.calls.push({ method: rpc.method, headers: init.headers, params: rpc.params });
      if (fake.options.status) return reply({}, fake.options.status);
      if (rpc.method !== "tools/list") return reply({ jsonrpc: "2.0", id: rpc.id, error: { code: -32601, message: "Method not found" } });
      if (fake.options.garbage) return reply({ jsonrpc: "2.0", id: rpc.id, result: { tools: "nope" } });
      const size = fake.options.pageSize ?? fake.options.tools.length;
      const start = rpc.params?.cursor ? Number(rpc.params.cursor) : 0;
      const page = fake.options.tools.slice(start, start + Math.max(size, 1));
      const next = start + page.length;
      return reply({
        jsonrpc: "2.0",
        id: rpc.id,
        result: { tools: page, ...(next < fake.options.tools.length ? { nextCursor: String(next) } : {}) },
      });
    }),
  );
  return fake;
}
