import { findMarkers } from "@opengroow/agent-templates/recipe-markers";
import { resolveJsonPointer } from "@opengroow/agent-templates/json-pointer";
import { McpToolError, classifyMcpFailure } from "../mcp_errors.js";
import { decideProductionFailure, type ProductionFailureDecision } from "./production.js";

// The pure parts of the native production pipeline (ADR-094, #283): the Production Manifest of a version 4 Mission type is the
// complete native arguments of the produce tool. Nothing here calls an MCP or reads the database.

/** The JSON Pointer of the idempotency argument: the declaration may name a top-level argument or give a pointer. */
export function idempotencyPointer(argument: string): string {
  return argument.startsWith("/") ? argument : "/" + argument.replace(/~/g, "~0").replace(/\//g, "~1");
}

/** A copy of the arguments with the idempotency key set at the declared argument. The input is never modified. */
export function withIdempotencyKey(args: Record<string, unknown>, argument: string, key: string): Record<string, unknown> {
  const tokens = idempotencyPointer(argument).slice(1).split("/").map((token) => token.replace(/~1/g, "/").replace(/~0/g, "~"));
  const copy = structuredClone(args);
  let parent = copy;
  for (const token of tokens.slice(0, -1)) {
    const next = parent[token];
    parent = (typeof next === "object" && next !== null && !Array.isArray(next) ? next : (parent[token] = {})) as Record<string, unknown>;
  }
  parent[tokens[tokens.length - 1]!] = key;
  return copy;
}

export type NativeArguments = { ok: true; arguments: Record<string, unknown> } | { ok: false; problem: string };

/**
 * The complete native arguments of a production: the Technical Recipe with the idempotency key at the declared argument (when the
 * Template declares one). Every marker must be resolved by now; fixed values are the only ones this step knows, so one that
 * remains makes the arguments unusable and is named by its JSON Pointer.
 */
export function buildNativeArguments(technicalRecipe: Record<string, unknown>, idempotency: { argument: string; key: string } | undefined): NativeArguments {
  const unresolved = findMarkers(technicalRecipe).filter((marker) => marker.pointer !== "");
  if (unresolved.length > 0) {
    return { ok: false, problem: `the Technical Recipe still holds ${unresolved.length === 1 ? "an unresolved marker" : "unresolved markers"} at ${unresolved.map((marker) => marker.pointer).join(", ")}: a value that is not fixed has no value yet` };
  }
  return { ok: true, arguments: idempotency ? withIdempotencyKey(technicalRecipe, idempotency.argument, idempotency.key) : structuredClone(technicalRecipe) };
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
 * A submission whose outcome is unknown: the call may have reached the server and started the production (timeout, network
 * loss, a server error). A refusal the server answered in its error envelope is certain: nothing was started.
 */
export function isUncertainSubmission(err: unknown): boolean {
  if (classifyMcpFailure(err) !== "transient") return false;
  return !(err instanceof McpToolError && err.envelope !== undefined);
}

/**
 * What to do with a failed submission of native arguments. Without declared idempotency, an uncertain submission ends the Run
 * `submission_unknown` and is never repeated automatically. A refusal in the error envelope with `errorCategory: validation`
 * is a certain answer: no generated value exists in this step, so it concerns a fixed part of the Recipe (`recipe_invalid`,
 * no Agent retry). Anything else keeps the existing rules.
 */
export function decideNativeSubmitFailure(
  err: unknown,
  state: { submitAttempts: number; retryableFailureCount: number },
  options: { idempotent: boolean },
): ProductionFailureDecision {
  if (!options.idempotent && isUncertainSubmission(err)) {
    return {
      type: "fail",
      code: "submission_unknown",
      message: `The production service gave no answer to the submission (${err instanceof Error ? err.message : String(err)}), and this production declares no idempotency: it may have started. It is not submitted again automatically. Check the production service, then retry the Mission to start a new Run.`,
    };
  }
  const envelope = err instanceof McpToolError ? err.envelope : undefined;
  if (envelope?.errorCategory === "validation") {
    const issues = (envelope.issues ?? []).map((issue) => `${issue.path ?? "/"}: ${issue.problem ?? "invalid"}`);
    return {
      type: "fail",
      code: "recipe_invalid",
      message: ["The production service refused the arguments of the Recipe", envelope.message ?? err, ...issues].filter(Boolean).join(": ") + ". Fix the Recipe, then retry.",
    };
  }
  return decideProductionFailure(err, state);
}

/**
 * The `Production` section of `context.md` for a version 4 Mission type: OpenGroow builds and submits the production from the
 * Recipe, so the Agent writes no production content, only the text part of the Publishable.
 */
export function renderNativeProductionSection(): string {
  return [
    "# Production",
    "",
    "OpenGroow produces the media of this Mission from the Production Recipe: you write no production content. Do not call any production tool.",
    "",
    'Write your RunResult as `{ "status": "success", "summary": "...", "content": {}, "publishable": <the text part of the Publishable, when the Publishable section asks for one> }`, or `{ "status": "failed", ... }` when you cannot.',
    "",
  ].join("\n");
}
