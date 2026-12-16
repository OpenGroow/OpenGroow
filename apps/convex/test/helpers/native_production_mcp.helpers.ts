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

/** The production followed by Task (ADR-111), kept apart: the tests over `NATIVE_SHAPES` assume a status tool. */
export type TaskShape = Omit<NativeShape, "answers"> & { answers: { produce: Json; validationRefusal: Json; task: { videoUrl: string; failure: { code: number; message: string; data?: unknown } } } };
export const TASK_SHAPE = load("task-video.json") as unknown as TaskShape;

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

export type TaskOutcome =
  | { status: "working"; pollIntervalMs?: number }
  | { status: "input_required" }
  | { status: "cancelled" }
  | { status: "failed"; statusMessage?: string; error?: { code: number; message: string; data?: unknown } }
  | { status: "completed"; result?: Json; toolError?: Json };

export type TaskMcpOptions = {
  /** Where each task stands at its n-th read (default: completed at once). */
  outcome?: (taskId: string, read: number) => TaskOutcome;
  /** `ttlMs` and `createdAt` of every task. */
  ttlMs?: number | null;
  createdAt?: string;
  /** The produce tool answers a plain result and no task. */
  produceWithoutTask?: boolean;
};

/**
 * A server of revision 2026-07-28 whose produce tool starts a task of the Tasks extension (ADR-111): `tools/list`, the
 * produce tool, and `tasks/get`, the only task method. Its answers come from the shape. A server answers a task only to a
 * client that declared the extension (else -32021): `declared` says whether each request did.
 */
export function stubTaskProductionMcp(shape: TaskShape, options: TaskMcpOptions = {}) {
  const calls: NativeCall[] = [];
  const seen: SeenRequest[] = [];
  const tasks = new Map<string, { taskId: string; args: string }>();
  const reads = new Map<string, number>();
  const taskAnswers = shape.answers.task;
  const { produceTool, idempotency } = shape.production;
  const createdAt = options.createdAt ?? new Date().toISOString();
  const base = (taskId: string) => ({ taskId, createdAt, lastUpdatedAt: createdAt, ttlMs: options.ttlMs === undefined ? null : options.ttlMs });
  const declared = (rpc: { params?: Record<string, unknown> }) =>
    ((rpc.params?._meta as Record<string, { extensions?: Record<string, unknown> }> | undefined)?.["io.modelcontextprotocol/clientCapabilities"]?.extensions ?? {})["io.modelcontextprotocol/tasks"] !== undefined;

  const server = fakeMcpFetch(
    async (rpc): Promise<FakeAnswer> => {
      if (rpc.method === "tools/list") return { result: { tools: shape.tools } };
      if (rpc.method === "tasks/get") {
        const { taskId } = rpc.params as { taskId: string };
        const n = (reads.get(taskId) ?? 0) + 1;
        reads.set(taskId, n);
        const outcome = options.outcome?.(taskId, n) ?? ({ status: "completed" } as TaskOutcome);
        if (outcome.status === "completed") {
          if (outcome.toolError) return { result: { ...base(taskId), status: "completed", result: failure(outcome.toolError) } };
          const structuredContent = outcome.result ?? { videoUrl: taskAnswers.videoUrl.replaceAll("{taskId}", taskId) };
          return { result: { ...base(taskId), status: "completed", result: success(structuredContent) } };
        }
        if (outcome.status === "failed") {
          return { result: { ...base(taskId), status: "failed", ...(outcome.statusMessage ? { statusMessage: outcome.statusMessage } : {}), error: outcome.error ?? taskAnswers.failure } };
        }
        if (outcome.status === "input_required") return { result: { ...base(taskId), status: "input_required", inputRequests: { ask: { method: "elicitation/create", params: {} } } } };
        return { result: { ...base(taskId), status: outcome.status, ...("pollIntervalMs" in outcome && outcome.pollIntervalMs ? { pollIntervalMs: outcome.pollIntervalMs } : {}) } };
      }
      const { name, arguments: args } = rpc.params as { name: string; arguments: Json };
      calls.push({ tool: name, args, authorization: undefined });
      if (name !== produceTool) throw new Error(`fake task MCP: unexpected tool ${name}`);
      if (options.produceWithoutTask) return { result: success({ accepted: true }) };
      if (!declared(rpc)) return { error: { code: -32021, message: "This tool runs as a task: declare the Tasks extension" } };
      const key = args[idempotency.argument] as string | undefined;
      const known = key === undefined ? undefined : tasks.get(key);
      const fresh = { taskId: `task-${tasks.size + 1}`, args: JSON.stringify(args) };
      if (!known && key !== undefined) tasks.set(key, fresh);
      return { result: { resultType: "task", ...base((known ?? fresh).taskId), status: "working", pollIntervalMs: 5_000 } };
    },
    { generation: "modern", seen },
  );
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => server(url, init)));
  return { calls, seen, tasks, reads, methods: () => seen.map((request) => request.method), called: (tool: string) => calls.filter((call) => call.tool === tool) };
}
