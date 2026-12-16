import { findUnstorableKey, type FeasibilityOutput } from "@opengroow/agent-templates";

// The rules of a Feasibility Check (ADR-111): what identifies a check, and what the service's answer says. Pure.

/** A check still running after this long leaves its content unchecked. */
export const CHECK_TIMEOUT_MS = 15 * 60_000;

const MAX_TEXT_CHARS = 500;

/** Whether the content waits for the verdict of a check. */
export const isUnderCheck = ({ feasibility }: { feasibility?: { status: string } }): boolean =>
  feasibility?.status === "pending" || feasibility?.status === "checking";

export type FeasibilityVerdict =
  | { outcome: "feasible"; summary: string; payload?: Record<string, unknown> }
  | { outcome: "infeasible"; summary: string }
  | { outcome: "unchecked"; reason: string };

export const unchecked = (reason: string): FeasibilityVerdict => ({ outcome: "unchecked", reason: bounded(reason) });

export const bounded = (text: string): string => (text.length <= MAX_TEXT_CHARS ? text : `${text.slice(0, MAX_TEXT_CHARS)}…`);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function fnv1a(text: string, seed: number): string {
  let hash = seed;
  for (let i = 0; i < text.length; i += 1) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** The key the service is given: one content and its text, so that the same key returns the same run. */
export function checkKeyOf(content: { _id: string; title: string; brief: string }): string {
  const text = JSON.stringify([content.title, content.brief]);
  return `${content._id}-${fnv1a(text, 0x811c9dc5)}${fnv1a(text, 0x050c5d1f)}`;
}

const INVALID = "The check returned an invalid answer";

/** The service's own words in an answer, under `field`. */
export function saidIn(answer: unknown, field: "message" | "error"): string | undefined {
  const said = isRecord(answer) ? answer[field] : undefined;
  return typeof said === "string" && said !== "" ? said : undefined;
}

/** The run a start opened, or why it opened none. */
export function startedRunOf(answer: unknown): { runId: string } | FeasibilityVerdict {
  if (isRecord(answer) && typeof answer.runId === "string" && answer.runId !== "") return { runId: answer.runId };
  return unchecked(saidIn(answer, "message") ?? `${INVALID}: starting it gives { runId }.`);
}

function outputVerdict(output: Partial<FeasibilityOutput> | undefined, declaredKeys: ReadonlySet<string>): FeasibilityVerdict {
  if (!isRecord(output) || typeof output.feasible !== "boolean" || typeof output.summary !== "string") {
    return unchecked(`${INVALID}: a completed check gives output { feasible, summary, payload? }.`);
  }
  if (!output.feasible) return { outcome: "infeasible", summary: bounded(output.summary) };
  const { payload } = output;
  if (payload === undefined) return { outcome: "feasible", summary: bounded(output.summary) };
  if (!isRecord(payload)) return unchecked(`${INVALID}: payload is not an object.`);
  const undeclared = Object.keys(payload).filter((key) => !declaredKeys.has(key));
  if (undeclared.length > 0) return unchecked(`The check returned payload keys the Mission type does not declare: ${undeclared.join(", ")}.`);
  const unstorable = findUnstorableKey(payload, "/payload");
  if (unstorable) return unchecked(`The check returned a payload that cannot be stored: ${unstorable.pointer}.`);
  return { outcome: "feasible", summary: bounded(output.summary), payload };
}

/** What the status tool's answer says, or null while the check is running. A failed one may say why in `error`. */
export function verdictOf(answer: unknown, declaredKeys: ReadonlySet<string>): FeasibilityVerdict | null {
  const { status, output } = isRecord(answer) ? answer : ({} as Record<string, unknown>);
  if (status === "running") return null;
  if (status === "failed") return unchecked(saidIn(answer, "error") ?? "The check failed on the service's side.");
  if (status !== "completed") return unchecked(`${INVALID}: status is running, completed or failed.`);
  return outputVerdict(output as Partial<FeasibilityOutput> | undefined, declaredKeys);
}
