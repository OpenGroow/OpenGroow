import { vi } from "vitest";
import { fakeMcpFetch, httpAnswer, type FakeAnswer } from "./fake_mcp_server.helpers";

// An in-test fake of a third-party MCP server that answers only the standard `tools/list` (ADR-094, #273): it exposes no
// OpenGroow-specific tool, speaks the protocol of the older revisions, and refuses every other method. It serves either a plain tool list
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

/** The requests of the protocol itself: a test counts what is asked of the tools. */
const PROTOCOL_METHODS = /^(server\/discover|initialize|notifications\/)/;

export type FakeToolsMcp = {
  calls: Array<{ method: string; headers: Record<string, string>; params: Record<string, unknown> | undefined }>;
  options: FakeToolsMcpOptions;
};

/** Installs the fake as the global `fetch`. Call `vi.unstubAllGlobals()` after the test. */
export function stubToolsListMcp(options: FakeToolsMcpOptions): FakeToolsMcp {
  const fake: FakeToolsMcp = { calls: [], options };
  let authorization: string | undefined;
  const server = fakeMcpFetch(
    (rpc): FakeAnswer => {
      const params = rpc.params;
      if (rpc.method !== "tools/list") return { error: { code: -32601, message: "Method not found" } };
      if (fake.options.garbage) return { result: { tools: "nope" } };
      if (fake.options.pages) {
        const recorded = fake.options.pages;
        const cursor = params?.cursor;
        const index = cursor === undefined ? 0 : recorded.findIndex((_, i) => i > 0 && recorded[i - 1]!.nextCursor === cursor);
        if (index < 0) return { error: { code: -32602, message: "Invalid cursor" } };
        return { result: recorded[index]! };
      }
      const size = fake.options.pageSize ?? fake.options.tools.length;
      const start = params?.cursor ? Number(params.cursor) : 0;
      const page = fake.options.tools.slice(start, start + Math.max(size, 1));
      const next = start + page.length;
      return { result: { tools: page, ...(next < fake.options.tools.length ? { nextCursor: String(next) } : {}) } };
    },
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      if (fake.options.unreachable) throw new TypeError("fetch failed");
      authorization = new Headers(init.headers).get("authorization") ?? undefined;
      const rpc = JSON.parse(String(init.body)) as { method: string; params?: Record<string, unknown> };
      if (!PROTOCOL_METHODS.test(rpc.method)) {
        const headers: Record<string, string> = {};
        new Headers(init.headers).forEach((value, name) => (headers[name] = value));
        fake.calls.push({ method: rpc.method, headers, params: rpc.params });
      }
      if (fake.options.requireBearer !== undefined && authorization !== `Bearer ${fake.options.requireBearer}`) return (httpAnswer(401) as { http: Response }).http;
      if (fake.options.status) return (httpAnswer(fake.options.status) as { http: Response }).http;
      return server(url, init);
    }),
  );
  return fake;
}
