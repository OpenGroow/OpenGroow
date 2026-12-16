import { resolveJsonPointer } from "@opengroow/agent-templates/json-pointer";
import type { MissionTypeProduction } from "@opengroow/agent-templates";
import { McpToolError } from "../mcp_errors.js";
import type { McpTask } from "../mcp_client.js";
import { boundReport, filterSecretsInValue } from "../mcp_error_report.js";

type AsyncProductionDeclaration = NonNullable<MissionTypeProduction["async"]>;

// The pure parts of the version 4 poller (ADR-094, #284): everything is read from the Template's declaration (`production.async`)
// and from the shape of the MCP answers. No tool name, status or error code of any MCP appears here.

/** The whole answer of an MCP tool call; the declared JSON Pointers address it (`/structuredContent/...`). */
export type ToolAnswer = { structuredContent: unknown; content: unknown[]; isError: boolean; report?: string; redacted?: unknown };

/** The code of a malformed answer or a missing pointer: the declaration and the server disagree. */
export const PRODUCTION_CONTRACT_ERROR = "production_contract_error";

const VISUAL_OUTPUT_KINDS = ["image", "carousel"] as const;
const SUPPORTED_OUTPUT_KINDS = ["video", ...VISUAL_OUTPUT_KINDS] as const;

export function isVisualOutputKind(kind: unknown): kind is (typeof VISUAL_OUTPUT_KINDS)[number] {
  return VISUAL_OUTPUT_KINDS.some((supported) => supported === kind);
}

/** Why the first declared Artifact Output cannot be produced. */
export function artifactOutputProblem(production: MissionTypeProduction, missionType: string): string | undefined {
  const kind = production.artifactOutputs?.[0]?.kind;
  if (kind === undefined) return `Mission type "${missionType}" declares no Artifact Output: it cannot be produced`;
  if (SUPPORTED_OUTPUT_KINDS.some((supported) => supported === kind)) return undefined;
  return `Mission type "${missionType}" produces an Artifact Output of kind "${kind}": supported kinds are ${SUPPORTED_OUTPUT_KINDS.join(", ")}`;
}

/** The declaration's arguments with `{jobId}` replaced, recursively, in every string. No other placeholder exists. */
export function substituteJobId(value: unknown, jobId: string): unknown {
  if (typeof value === "string") return value.replaceAll("{jobId}", jobId);
  if (Array.isArray(value)) return value.map((item) => substituteJobId(item, jobId));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, substituteJobId(item, jobId)]));
  }
  return value;
}

export type PollReading =
  | { kind: "pending" }
  | { kind: "success" }
  | { kind: "failure" }
  | { kind: "contract_error"; message: string };

/** Where the job stands, read at the declared status pointer against the declared literals. Any other status is in progress. */
export function readPollStatus(answer: ToolAnswer, poll: NonNullable<AsyncProductionDeclaration["poll"]>): PollReading {
  const found = resolveJsonPointer(answer, poll.status);
  if (!found.found) return { kind: "contract_error", message: `the answer of "${poll.tool}" holds no status at ${poll.status}` };
  const status = found.value;
  if (typeof status !== "string" && typeof status !== "number") {
    return { kind: "contract_error", message: `the status of "${poll.tool}" at ${poll.status} is not a string or a number` };
  }
  if (poll.success.includes(status)) return { kind: "success" };
  if (poll.failure.includes(status)) return { kind: "failure" };
  return { kind: "pending" };
}

/** What a failure says of itself, read generically: `isRetryable` only when it is a boolean. */
export type FailureInfo = { isRetryable?: boolean; errorCode?: string; message?: string; hint?: string; afterSeconds?: number; report?: string };

function infoOf(source: unknown): FailureInfo | undefined {
  if (typeof source === "string" && source.trim()) return { message: source };
  if (typeof source !== "object" || source === null || Array.isArray(source)) return undefined;
  const record = source as Record<string, unknown>;
  const retry = record.retry;
  const afterSeconds = typeof retry === "object" && retry !== null ? (retry as Record<string, unknown>).afterSeconds : undefined;
  return {
    ...(typeof record.isRetryable === "boolean" ? { isRetryable: record.isRetryable } : {}),
    ...(typeof record.errorCode === "string" ? { errorCode: record.errorCode } : {}),
    ...(typeof record.message === "string" ? { message: record.message } : {}),
    ...(typeof record.hint === "string" ? { hint: record.hint } : {}),
    ...(typeof afterSeconds === "number" ? { afterSeconds } : {}),
  };
}

/** Read a failure envelope, including failure/error beside the declared poll status in a nested response. */
export function failureInfoOf(source: ToolAnswer | McpToolError, statusPointer?: string): FailureInfo {
  if (source instanceof McpToolError) {
    const info = infoOf(source.envelope);
    return info ? { ...info, report: source.message } : { message: source.message };
  }
  const redacted = source.redacted ?? filterSecretsInValue(source.structuredContent, []);
  const report = source.report ?? boundReport(JSON.stringify(redacted) ?? "");
  const body = typeof redacted === "object" && redacted !== null ? (redacted as Record<string, unknown>) : {};
  const direct = infoOf(body.failure) ?? infoOf(body.error);
  if (direct) return { ...direct, report };
  if (statusPointer !== undefined) {
    const parent = resolveJsonPointer({ ...source, structuredContent: redacted }, statusPointer.slice(0, statusPointer.lastIndexOf("/")));
    if (parent.found && typeof parent.value === "object" && parent.value !== null) {
      const fields = parent.value as Record<string, unknown>;
      return { ...(infoOf(fields.failure) ?? infoOf(fields.error)), report };
    }
  }
  return { report };
}

/** What a failed task says of itself (ADR-111): its status message, else its error; the error's `data` may be a failure envelope. */
export function taskFailureInfo(task: McpTask): FailureInfo {
  const report = boundReport(JSON.stringify({ status: task.status, ...(task.statusMessage === undefined ? {} : { statusMessage: task.statusMessage }), ...(task.error === undefined ? {} : { error: task.error }) }));
  const info = infoOf(task.error?.data);
  const message = task.statusMessage ?? task.error?.message ?? info?.message;
  return { ...info, ...(message === undefined ? {} : { message }), report };
}

/** A completed task whose result is a tool error is a failed job: the error envelope of the tool says whether it is retryable. */
export function toolErrorInfo(answer: ToolAnswer): FailureInfo {
  const redacted = answer.redacted ?? filterSecretsInValue(answer.structuredContent, []);
  return { ...infoOf(redacted), report: answer.report ?? boundReport(JSON.stringify(redacted) ?? "") };
}

/** A failed job's message for the Run: what the failure says of itself, then everything the server returned. */
export function describeFailure(info: FailureInfo): string {
  const head = info.message ?? info.errorCode ?? "The production job failed";
  const summary = [head, info.hint].filter((part) => typeof part === "string" && part !== "").join(" - ");
  return info.report === undefined ? summary : `${summary}\n${info.report}`;
}

export type ArtifactOutputReading = { ok: true; value: string } | { ok: false; message: string };

/** The URL at the declared Artifact Output pointer of the answer that holds it. */
export function readArtifactOutput(answer: ToolAnswer, pointer: string, source: string): ArtifactOutputReading {
  const found = resolveJsonPointer(answer, pointer);
  if (!found.found) return { ok: false, message: `the answer of "${source}" holds no Artifact Output at ${pointer}` };
  if (typeof found.value !== "string" || found.value === "") {
    return { ok: false, message: `the Artifact Output at ${pointer} in the answer of "${source}" is not a non-empty string` };
  }
  return { ok: true, value: found.value };
}

/** The expiry the answer exposes next to the Artifact Output (an `expiresAt` string in the same object), or undefined: never required. */
export function readExpiresAt(answer: ToolAnswer, pointer: string): string | undefined {
  const cut = pointer.lastIndexOf("/");
  if (cut < 0) return undefined;
  const found = resolveJsonPointer(answer, `${pointer.slice(0, cut)}/expiresAt`);
  return found.found && typeof found.value === "string" && found.value !== "" ? found.value : undefined;
}
