import { readFileSync } from "node:fs";
import { join } from "node:path";
import { vi } from "vitest";
import { fakeMcpFetch, httpAnswer, type FakeAnswer, type Generation, type SeenRequest } from "./fake_mcp_server.helpers";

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
  production: { produceTool: string; idempotency: { argument: string }; async: Json; artifactOutputs: Array<{ path: string; kind: string }> };
  /** Valid fixed arguments (without the idempotency key). */
  recipe: Json;
  /** Fixed arguments the schema refuses. */
  badRecipe: Json;
  answers: {
    produce: Json;
    validationRefusal: Json;
    /** The recorded answers of the poll tool and of the result tool; `{jobId}` stands for the job id. */
    poll: { running: Json; completed: Json; failed: Json };
    result: Json;
  };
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
  /** The revision the server speaks (default: the older ones). */
  generation?: Generation;
  /** The produce tool answers with this JSON-RPC error. */
  produceRpcError?: { code: number; message: string; data?: unknown };
  /** The produce tool answers a success without a job id. */
  produceWithoutJobId?: boolean;
  /** The produce tool answers with this HTTP status. */
  produceStatus?: number;
  /** The tools `tools/list` serves (a server that changed). */
  tools?: NativeTool[];
  /** `tools/list` answers with this HTTP status: the schema cannot be read. */
  listStatus?: number;
  /** Where each job stands at its n-th poll (default: completed at once). */
  outcome?: (jobId: string, poll: number) => "running" | "completed" | "failed";
  /** Replaces the failure object of the recorded failed poll answer. */
  failure?: Json;
  /** Replaces the whole structured answer of the poll tool (a malformed one), or the result tool. */
  pollAnswer?: Json;
  resultAnswer?: Json;
  /** The poll or the result tool answers `isError` with this envelope. */
  pollRefusal?: Json;
  resultRefusal?: Json;
  /** The poll tool is unreachable (fetch rejects) for this many calls. */
  pollUnreachable?: number;
  /** Runs when the produce tool is called, before it answers. */
  onProduce?: () => Promise<void>;
};

export type NativeCall = { tool: string; args: Json; authorization: string | undefined };

const success = (structuredContent: Json) => ({ content: [{ type: "text", text: JSON.stringify(structuredContent) }], structuredContent });
const failure = (envelope: Json) => ({ isError: true, content: [{ type: "text", text: JSON.stringify(envelope) }], structuredContent: envelope });

/** Installs the fake as the global `fetch` (call `vi.unstubAllGlobals()` after the test). The answers are the recorded ones of the shape. */
export function stubNativeProductionMcp(shape: NativeShape, options: NativeMcpOptions = {}) {
  const calls: NativeCall[] = [];
  /** Every request that reached the server, the protocol's own included. */
  const seen: SeenRequest[] = [];
  const jobs = new Map<string, { jobId: string; args: string }>();
  let dropped = false;
  const { produceTool, idempotency } = shape.production;
  const pollTool = (shape.production.async as { poll: { tool: string } }).poll.tool;
  const resultTool = (shape.production.async as { result: { tool: string } }).result.tool;
  const polls = new Map<string, number>();
  let unreachable = options.pollUnreachable ?? 0;
  const forJob = (answer: Json, jobId: string): Json => JSON.parse(JSON.stringify(answer).replaceAll("{jobId}", jobId));

  let authorization: string | undefined;
  const server = fakeMcpFetch(
    async (rpc): Promise<FakeAnswer> => {
      if (rpc.method === "tools/list") return options.listStatus ? httpAnswer(options.listStatus) : { result: { tools: options.tools ?? shape.tools } };
      const { name, arguments: args } = rpc.params as { name: string; arguments: Json };
      calls.push({ tool: name, args, authorization });
      let result: Json;
      if (name === produceTool) {
        await options.onProduce?.();
        if (options.produceStatus) return httpAnswer(options.produceStatus);
        if (options.produceRpcError) return { error: options.produceRpcError };
        if (options.produceRefusal) return { result: failure(options.produceRefusal) };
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
      } else if (name === pollTool) {
        if (unreachable > 0) {
          unreachable -= 1;
          throw new TypeError("fetch failed");
        }
        const jobId = args.jobId as string;
        const n = (polls.get(jobId) ?? 0) + 1;
        polls.set(jobId, n);
        if (options.pollRefusal) result = failure(options.pollRefusal);
        else if (options.pollAnswer) result = success(options.pollAnswer);
        else {
          const state = options.outcome?.(jobId, n) ?? "completed";
          const answer = forJob(shape.answers.poll[state], jobId);
          if (state === "failed" && options.failure) answer.failure = options.failure;
          result = success(answer);
        }
      } else if (name === resultTool) {
        result = options.resultRefusal ? failure(options.resultRefusal) : success(forJob(options.resultAnswer ?? shape.answers.result, args.jobId as string));
      } else {
        throw new Error(`fake native MCP: unexpected tool ${name}`);
      }
      return { result };
    },
    // Read at each request: a test may change what the server is between two ticks.
    { get generation() { return options.generation; }, seen },
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      if (options.unreachable) throw new TypeError("fetch failed");
      authorization = new Headers(init.headers).get("authorization") ?? undefined;
      return server(url, init);
    }),
  );
  return { calls, seen, jobs, options, polls, called: (tool: string) => calls.filter((call) => call.tool === tool) };
}
