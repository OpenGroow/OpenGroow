import { readFileSync } from "node:fs";
import { join } from "node:path";
import { vi } from "vitest";

// The seam of the native production tests (ADR-094, #283): a fake native MCP that serves `tools/list` plus the declared
// produce and validate tools, built from recorded answers. A shape is a JSON file of fixtures/mcp/production: the tools
// as the server lists them (from a recording, or an excerpt of one), the production declaration written for them, a valid
// and an invalid fixed Recipe, and the real answers of the server. The tests have no code path per MCP.

const FIXTURES = join(import.meta.dirname, "..", "fixtures", "mcp");

export type NativeTool = { name: string; description?: string; inputSchema: Record<string, unknown>; outputSchema?: Record<string, unknown> };
type Json = Record<string, unknown>;

export type NativeShape = {
  label: string;
  server: string;
  templateId: string;
  tools: NativeTool[];
  production: { produceTool: string; validateTool: string; idempotency: { argument: string }; async: Json; artifactOutputs: Array<{ path: string; kind: string }> };
  /** Valid fixed arguments (without the idempotency key). */
  recipe: Json;
  /** Fixed arguments the schema refuses. */
  badRecipe: Json;
  answers: { produce: Json; validate: Json; validationRefusal: Json };
};

function load(file: string): NativeShape {
  const raw = JSON.parse(readFileSync(join(FIXTURES, "production", file), "utf8")) as NativeShape & { toolsFrom?: string };
  if (raw.toolsFrom === undefined) return raw;
  const pages = JSON.parse(readFileSync(join(FIXTURES, raw.toolsFrom), "utf8")) as Array<{ tools: NativeTool[] }>;
  return { ...raw, tools: pages.flatMap((page) => page.tools) };
}

export const NATIVE_SHAPES: NativeShape[] = ["native-video.json", "demo-video.json"].map(load);

export type NativeMcpOptions = {
  /** No answer at all: fetch rejects. */
  unreachable?: boolean;
  /** The produce tool starts the job, then the answer is lost (a timeout): fetch rejects once. */
  dropProduceAnswerOnce?: boolean;
  /** The produce tool answers `isError` with this envelope. */
  produceRefusal?: Json;
  /** The validate tool answers `isError` with this envelope. */
  validateRefusal?: Json;
  /** The produce tool answers a success without a job id. */
  produceWithoutJobId?: boolean;
  /** The produce tool answers with this HTTP status. */
  produceStatus?: number;
  /** The tools `tools/list` serves (a server that changed). */
  tools?: NativeTool[];
  /** Runs when the produce tool is called, before it answers. */
  onProduce?: () => Promise<void>;
};

export type NativeCall = { tool: string; args: Json; authorization: string | undefined };

function reply(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "Error",
    headers: { get: (key: string) => (key.toLowerCase() === "content-type" ? "application/json" : null) },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}
const success = (structuredContent: Json) => ({ content: [{ type: "text", text: JSON.stringify(structuredContent) }], structuredContent });
const failure = (envelope: Json) => ({ isError: true, content: [{ type: "text", text: JSON.stringify(envelope) }], structuredContent: envelope });

/** Installs the fake as the global `fetch` (call `vi.unstubAllGlobals()` after the test). The answers are the recorded ones of the shape. */
export function stubNativeProductionMcp(shape: NativeShape, options: NativeMcpOptions = {}) {
  const calls: NativeCall[] = [];
  const jobs = new Map<string, { jobId: string; args: string }>();
  let dropped = false;
  const { produceTool, validateTool, idempotency } = shape.production;

  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: { body: string; headers: Record<string, string> }) => {
      if (options.unreachable) throw new TypeError("fetch failed");
      const rpc = JSON.parse(init.body) as { id: number; method: string; params?: { name: string; arguments: Json } };
      if (rpc.method === "tools/list") return reply({ jsonrpc: "2.0", id: rpc.id, result: { tools: options.tools ?? shape.tools } });
      const { name, arguments: args } = rpc.params!;
      calls.push({ tool: name, args, authorization: init.headers.Authorization });
      let result: Json;
      if (name === validateTool) {
        result = options.validateRefusal ? failure(options.validateRefusal) : success(shape.answers.validate);
      } else if (name === produceTool) {
        await options.onProduce?.();
        if (options.produceStatus) return reply({}, options.produceStatus);
        if (options.produceRefusal) return reply({ jsonrpc: "2.0", id: rpc.id, result: failure(options.produceRefusal) });
        const key = args[idempotency.argument] as string | undefined;
        const body = JSON.stringify(args);
        const known = key === undefined ? undefined : jobs.get(key);
        if (known && known.args !== body) {
          result = failure({ isError: true, errorCategory: "conflict", errorCode: "idempotency_conflict", isRetryable: false, message: "This key is bound to other arguments" });
        } else {
          const fresh = { jobId: `job-${jobs.size + 1}`, args: body };
          if (!known && key !== undefined) jobs.set(key, fresh);
          const job = known ?? fresh;
          result = options.produceWithoutJobId ? success({ accepted: true }) : success({ ...shape.answers.produce, jobId: job.jobId, deduplicated: known !== undefined });
        }
        // The answer is lost after the server started the job.
        if (options.dropProduceAnswerOnce && !dropped) {
          dropped = true;
          throw new TypeError("fetch failed");
        }
      } else {
        throw new Error(`fake native MCP: unexpected tool ${name}`);
      }
      return reply({ jsonrpc: "2.0", id: rpc.id, result });
    }),
  );
  return { calls, jobs, options, called: (tool: string) => calls.filter((call) => call.tool === tool) };
}
