import { vi } from "vitest";

// An in-test fake of a third-party MCP server that answers only the standard `tools/list` (ADR-094, #273): it exposes no
// OpenGroow-specific tool, needs no `initialize`, and refuses every other method. It serves either a plain tool list
// (cut into pages of `pageSize`) or recorded `pages` replayed faithfully, cursors included.

export const FAKE_TOOLS_URL = "https://images.example.com/mcp";

export type FakeTool = {
  name: string;
  description?: string;
  inputSchema?: unknown;
  outputSchema?: unknown;
  title?: string;
  annotations?: unknown;
};

/** One recorded `tools/list` answer: its tools and the cursor it returned, if any. */
export type RecordedPage = { tools: FakeTool[]; nextCursor?: string };

export type FakeToolsMcpOptions = {
  tools: FakeTool[];
  /** A recording: replayed as is. The first page answers a request without cursor; a page answers the cursor the previous one returned. Takes precedence over `tools` and `pageSize`. */
  pages?: RecordedPage[];
  /** Answers this many tools per page with a `nextCursor` (pagination). */
  pageSize?: number;
  /** No answer at all: fetch rejects. */
  unreachable?: boolean;
  /** Every request fails with this HTTP status. */
  status?: number;
  /** A body that is not a `tools/list` answer. */
  garbage?: boolean;
  /** An authenticated server: answers 401 unless the request carries `Authorization: Bearer <this key>`. */
  requireBearer?: string;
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
      if (fake.options.requireBearer !== undefined && init.headers.Authorization !== `Bearer ${fake.options.requireBearer}`) return reply({}, 401);
      if (fake.options.status) return reply({}, fake.options.status);
      if (rpc.method !== "tools/list") return reply({ jsonrpc: "2.0", id: rpc.id, error: { code: -32601, message: "Method not found" } });
      if (fake.options.garbage) return reply({ jsonrpc: "2.0", id: rpc.id, result: { tools: "nope" } });
      if (fake.options.pages) {
        const recorded = fake.options.pages;
        const cursor = rpc.params?.cursor;
        const index = cursor === undefined ? 0 : recorded.findIndex((_, i) => i > 0 && recorded[i - 1]!.nextCursor === cursor);
        if (index < 0) return reply({ jsonrpc: "2.0", id: rpc.id, error: { code: -32602, message: "Invalid cursor" } });
        return reply({ jsonrpc: "2.0", id: rpc.id, result: recorded[index] });
      }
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
