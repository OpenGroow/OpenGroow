import { findMarkers } from "@opengroow/agent-templates/recipe-markers";
import { jsonPointerTokens, resolveJsonPointer, setJsonPointer } from "@opengroow/agent-templates/json-pointer";
import { decideBoundedRetry, isRetryDecision } from "@opengroow/reliability";
import { INVALID_PARAMS, McpToolError, classifyMcpFailure } from "../mcp_errors.js";
import { decideProductionFailure, type ProductionFailureDecision } from "./production.js";
import { MAX_RETRYABLE_JOB_FAILURES } from "./external_job_polling.js";
import { fenceFor } from "./context_providers.js";
import { errorMessage } from "./error_message.js";
import type { McpTask, McpToolResult } from "../mcp_client.js";
import type { RecipeIssue } from "../recipe_issues.js";

// The pure parts of the native production pipeline (ADR-094, #283, #286): the Production Manifest of a version 4 Mission type
// is the complete native arguments of the produce tool. Nothing here calls an MCP or reads the database.

/**
 * What the Effective Tool Schema says of arguments. `fixed`: the Recipe's own values are refused; `generated`: only what
 * the Agent wrote is; `key`: only the idempotency key OpenGroow injects is, which is nothing of the Recipe.
 */
export type SchemaVerdict =
  | { ok: true }
  | { ok: false; kind: "error"; message: string }
  | { ok: false; kind: "fixed" | "generated" | "key"; issues: RecipeIssue[] };

/** How a resubmission ends instead of going on, or `wait` while another tick reads the schema. */
export type ResubmissionStop = { type: "wait" } | { type: "failed"; code: string; message: string } | { type: "refused"; reason: string };

/** A production server as one tick of the pipeline calls it: over MCP, one connection for all its calls. */
export type Endpoint = {
  call: (tool: string, args: Record<string, unknown>) => Promise<McpToolResult>;
  /** One read of a task (ADR-111), a service that is followed by Task only. */
  task: (taskId: string) => Promise<McpTask>;
  /** What the next poll gives back so that the protocol is not negotiated again. */
  peer: () => string | undefined;
  close: () => Promise<void>;
};

/** The JSON Pointer of the idempotency argument: the declaration may name a top-level argument or give a pointer. */
export function idempotencyPointer(argument: string): string {
  return argument.startsWith("/") ? argument : "/" + argument.replace(/~/g, "~0").replace(/\//g, "~1");
}

/** A copy of the arguments with the idempotency key set at the declared argument. The input is never modified. */
export function withIdempotencyKey(args: Record<string, unknown>, argument: string, key: string): Record<string, unknown> {
  const tokens = jsonPointerTokens(idempotencyPointer(argument));
  const copy = structuredClone(args);
  let parent = copy;
  for (const token of tokens.slice(0, -1)) {
    const next = parent[token];
    parent = (typeof next === "object" && next !== null && !Array.isArray(next) ? next : (parent[token] = {})) as Record<string, unknown>;
  }
  parent[tokens[tokens.length - 1]!] = key;
  return copy;
}

/** The `generate` markers of a Technical Recipe, in document order (a `recipeRef` marker is refused: see `recipeReferenceProblem`). */
export function generateMarkers(technicalRecipe: Record<string, unknown>) {
  return findMarkers(technicalRecipe).filter((marker) => marker.pointer !== "" && marker.kind === "generate");
}

/** Why a Recipe holding a Recipe Reference cannot be run, or undefined. References are not resolved by this programme step. */
export function recipeReferenceProblem(technicalRecipe: Record<string, unknown>): string | undefined {
  const references = findMarkers(technicalRecipe).filter((marker) => marker.kind === "recipeRef");
  if (references.length === 0) return undefined;
  return `the Technical Recipe holds a Recipe Reference at ${references.map((marker) => marker.pointer || "/").join(", ")}: Recipe References are not supported yet. Replace it with a fixed or a generated value`;
}

export type ResolvedArguments = { ok: true; arguments: Record<string, unknown> } | { ok: false; problems: string[] };

/**
 * Resolves the generated values into the Recipe, in a SINGLE PASS: the markers are those of the Recipe as stored, each one
 * is replaced by the Agent's entry, and what was inserted is never searched again (a generated value that looks like a
 * marker stays data). `content` is the flat map `{ "<JSON Pointer>": value }` the Agent wrote. A missing entry, an extra
 * one, a pointer that is not a marker and an attempt to change a fixed value are all refused, each with its own message.
 * The Recipe and the content are never modified.
 */
export function resolveGeneratedValues(technicalRecipe: Record<string, unknown>, content: Record<string, unknown>): ResolvedArguments {
  const markers = generateMarkers(technicalRecipe);
  const known = new Set(markers.map((marker) => marker.pointer));
  const problems: string[] = [];
  for (const marker of markers) {
    if (!Object.prototype.hasOwnProperty.call(content, marker.pointer)) {
      problems.push(`${marker.pointer}: missing entry. Write the value requested by ${JSON.stringify(String(marker.value.prompt))}`);
    }
  }
  for (const key of Object.keys(content)) {
    if (known.has(key)) continue;
    const fixed = key.startsWith("/") ? resolveJsonPointer(technicalRecipe, key) : { found: false as const };
    problems.push(
      fixed.found
        ? `${key}: this is a fixed value of the Recipe, not a generated one. You cannot change it: remove this entry`
        : `${key}: this is not a generated value of this Recipe (one entry per JSON Pointer listed in the Production section, no other). Remove this entry`,
    );
  }
  if (problems.length > 0) return { ok: false, problems };
  const resolved = structuredClone(technicalRecipe);
  for (const marker of markers) setJsonPointer(resolved, marker.pointer, structuredClone(content[marker.pointer]));
  return { ok: true, arguments: resolved };
}

/** Whether a JSON Pointer of the arguments is at, or under, one of the generated values. */
export function isGeneratedPath(path: string, markers: readonly string[]): boolean {
  return markers.some((pointer) => path === pointer || path.startsWith(`${pointer}/`));
}

/**
 * The Agent writes again, with the issues, within the Mission's existing correction budget; once it is spent the Run fails
 * explicitly. `problems` are lines naming a JSON Pointer.
 */
export function decideGeneratedValuesRetry(headline: string, problems: string[], state: { retryableFailureCount: number }): ProductionFailureDecision {
  const budget = decideBoundedRetry({ attempts: state.retryableFailureCount }, { maxAttempts: MAX_RETRYABLE_JOB_FAILURES });
  if (isRetryDecision(budget)) {
    return { type: "retryContent", error: [headline, ...problems].join("\n"), details: { issues: problems } };
  }
  return {
    type: "fail",
    code: "production_content_invalid",
    message: `The Agent kept writing generated values that could not be used, and its retries ran out. Last problems: ${problems.join("; ")}`,
  };
}

/** The external job id of a produce answer, read at the declared JSON Pointer of the tool result (`/structuredContent/...`). */
export function jobIdOf(result: { structuredContent: unknown; content: unknown[]; isError: boolean }, pointer: string): string | undefined {
  const found = resolveJsonPointer(result, pointer);
  if (!found.found) return undefined;
  if (typeof found.value === "string" && found.value !== "") return found.value;
  if (typeof found.value === "number" && Number.isFinite(found.value)) return String(found.value);
  return undefined;
}

/**
 * What follows the job a submission started: the id of the task when the service answered one (the production is followed
 * by Task), else the job id at the declared pointer. Undefined when the answer holds neither.
 */
export function startedJobId(answer: McpToolResult, async: { jobId?: string; poll?: unknown }): string | undefined {
  if (async.poll === undefined) return answer.task?.taskId;
  return async.jobId === undefined ? undefined : jobIdOf(answer, async.jobId);
}

/**
 * A submission whose outcome is unknown: the call may have reached the server and started the production (timeout, network
 * loss, a server error, an answer that cannot be read). A refusal the server answered in its error envelope is certain, and
 * so is a failure before the call was sent: nothing was started.
 */
export function isUncertainSubmission(err: unknown): boolean {
  if (err instanceof McpToolError && err.sent === false) return false;
  if (err instanceof McpToolError && err.envelope?.submissionUncertain === true) return true;
  if (err instanceof McpToolError && err.kind === "invalid_answer") return true;
  if (classifyMcpFailure(err) !== "transient") return false;
  return !(err instanceof McpToolError && err.envelope !== undefined);
}

/** A refusal the service gave before starting anything: the protocol's invalid arguments, or its `validation` category. */
export function isArgumentsRefusal(err: unknown): boolean {
  return err instanceof McpToolError && err.sent !== false && (err.rpcCode === INVALID_PARAMS || err.envelope?.errorCategory === "validation");
}

/**
 * Whether a failed call may come from a stale tool schema (ADR-110): an arguments refusal, an HTTP 400 or 422, or a tool
 * error that does not say what it is. An error that identifies itself (technical, authentication, quota) does not.
 */
export function mayComeFromSchema(err: unknown): boolean {
  if (!(err instanceof McpToolError) || err.sent === false) return false;
  if (err.rpcCode !== undefined) return err.rpcCode === INVALID_PARAMS;
  if (err.status !== undefined) return !err.stalePeer && (err.status === 400 || err.status === 422);
  if (err.envelope?.errorCategory !== undefined) return err.envelope.errorCategory === "validation";
  return err.kind === "tool_error" && err.envelope?.isRetryable !== true;
}

/**
 * What to do with the JSON Pointer issues the production service gave for the arguments: when every issue is at or under a
 * generated value the Agent writes again (within the budget); an issue anywhere else is in a fixed part of the Recipe, which
 * the Agent cannot change: the Run fails `recipe_invalid` with no Agent retry.
 */
export function decideValidationIssues(
  message: string,
  issues: Array<{ path: string; problem: string }>,
  state: { retryableFailureCount: number },
  generated: readonly string[],
): ProductionFailureDecision {
  const listed = issues.map((issue) => `${issue.path}: ${issue.problem}`);
  if (issues.length > 0 && issues.every((issue) => isGeneratedPath(issue.path, generated))) {
    return decideGeneratedValuesRetry("The production service refused the generated values. Write them again, fixing every issue (each path is a JSON Pointer into the arguments).", [...listed, message], state);
  }
  return {
    type: "fail",
    code: "recipe_invalid",
    message: ["The production service refused the arguments of the Recipe", message, ...listed].filter(Boolean).join(": ") + ". Fix the Recipe, then retry.",
  };
}

/**
 * What to do with a failed submission of native arguments. Without declared idempotency, an uncertain submission ends the Run
 * `submission_unknown` and is never repeated automatically. A refusal in the error envelope with `errorCategory: validation`,
 * or the protocol's invalid arguments, is a certain answer: issues at or under a generated value go back to the Agent (within
 * the budget), any other issue is a fixed part of the Recipe (`recipe_invalid`, no Agent retry). Invalid arguments that name
 * no location go back to the Agent when it wrote some of them. Anything else keeps the existing rules.
 */
export function decideNativeSubmitFailure(
  err: unknown,
  state: { submitAttempts: number; retryableFailureCount: number },
  options: { idempotent: boolean; generated?: readonly string[] },
): ProductionFailureDecision {
  if (!options.idempotent && isUncertainSubmission(err)) {
    return {
      type: "fail",
      code: "submission_unknown",
      message: `The production service gave no usable answer to the submission (${errorMessage(err)}), and this production declares no idempotency: it may have started. It is not submitted again automatically. Check the production service, then retry the Mission to start a new Run.`,
    };
  }
  if (err instanceof McpToolError && err.sent !== false) {
    const invalidArguments = err.rpcCode === INVALID_PARAMS;
    if (err.envelope?.errorCategory === "validation" || invalidArguments) {
      const named = err.envelope?.issues ?? (err.rpcData as { issues?: unknown } | undefined)?.issues;
      const issues = (Array.isArray(named) ? named as Array<{ path?: string; problem?: string } | null> : [])
        .map((issue) => ({ path: issue?.path ?? "/", problem: issue?.problem ?? "invalid" }));
      const generated = options.generated ?? [];
      if (invalidArguments && issues.length === 0 && generated.length > 0) {
        return decideGeneratedValuesRetry("The production service refused the arguments before running anything. Write the generated values again.", [err.message], state);
      }
      return decideValidationIssues(err.message, issues, state, generated);
    }
  }
  return decideProductionFailure(err, state);
}

export type GeneratedValueRequest = { pointer: string; prompt: string; expectedSchema: unknown };

/**
 * The `Production` section of `context.md` for a version 4 Mission type: OpenGroow builds and submits the production from the
 * Recipe. The Agent writes only the generated values, as a flat map keyed by JSON Pointer, and the text part of the
 * Publishable. For each value: its JSON Pointer, its instruction and the schema it is expected to satisfy (the Mission
 * context is the rest of this file).
 */
export function renderNativeProductionSection(requests: readonly GeneratedValueRequest[] = []): string {
  const lines = [
    "# Production",
    "",
    "Use the file tools to read and write the RunResult at the path specified in the run context. Once the write tool confirms success, the file is saved. OpenGroow parses the JSON and validates the result and generated values. Do not use shell commands or scripts to create, inspect or validate result JSON.",
    "",
    "OpenGroow produces the media of this Mission from the Production Recipe. Do not call any production tool. The fixed values of the Recipe are not yours to change: you write only the generated values listed below, using the Mission Brief, the Recipe instructions and the other sections of this file as your context.",
    "",
  ];
  if (requests.length === 0) {
    lines.push('This Recipe has no generated value: write `"content": {}`.', "");
  } else {
    lines.push("## Generated values", "");
    for (const request of requests) {
      lines.push(`### JSON Pointer ${JSON.stringify(request.pointer)}`, "", `Instruction: ${JSON.stringify(request.prompt)}`, "");
      if (request.expectedSchema === undefined) {
        lines.push("Expected schema: none known for this location. Write a value the production tool accepts.", "");
      } else {
        const schemaText = JSON.stringify(request.expectedSchema, null, 2);
        const fence = fenceFor(schemaText);
        lines.push("Expected schema (the value must be valid against it; when it offers alternatives, pick the one that fits):", "", fence + "json", schemaText, fence, "");
      }
    }
  }
  lines.push(
    requests.length === 0
      ? 'Write your RunResult as `{ "status": "success", "summary": "...", "content": {}, "publishable": <the text part of the Publishable, when the Publishable section asks for one> }`, or `{ "status": "failed", ... }` when you cannot.'
      : 'Write your RunResult as `{ "status": "success", "summary": "...", "content": { "<JSON Pointer>": <value>, ... }, "publishable": <the text part of the Publishable, when the Publishable section asks for one> }`, or `{ "status": "failed", ... }` when you cannot. `content` is a flat map with exactly one entry per JSON Pointer above (the pointer is the key, the generated value is the entry: any JSON value, an object or an array included, when the schema allows it), no missing entry and no other key. A value that looks like a marker is written as is and is never interpreted.',
    "",
  );
  return lines.join("\n");
}
