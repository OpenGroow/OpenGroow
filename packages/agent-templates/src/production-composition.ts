/**
 * Validation of the composing and asynchronous parts of a `production` block
 * (ADR-094): Artifact Inputs, the `async` lifecycle and
 * `idempotency`. Declarations only, nothing is executed, and no expression
 * language is accepted: the only dynamic parts are the closed placeholder sets
 * below. Pure, shared by the Template reader, the validation command and the hub CLI.
 */

import { jsonPointerProblem } from "./json-pointer";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isNonEmptyString = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

/** The placeholders a `valueTemplate` may carry. */
export const VALUE_TEMPLATE_PLACEHOLDERS = ["url", "kind"] as const;
/** The only placeholder polling and result arguments may carry. */
export const ASYNC_ARGUMENT_PLACEHOLDERS = ["jobId"] as const;

const ARTIFACT_INPUT_KEYS = ["path", "kind", "when", "valueTemplate"];
const ASYNC_KEYS = ["jobId", "poll", "result"];
const POLL_KEYS = ["tool", "arguments", "status", "success", "failure"];
const RESULT_KEYS = ["tool", "arguments"];

const unknownKey = (value: Record<string, unknown>, allowed: string[], at: string): string | undefined => {
  const unknown = Object.keys(value).find((key) => !allowed.includes(key));
  return unknown === undefined ? undefined : `${at} has an unknown key ${JSON.stringify(unknown)} — expected ${allowed.join(", ")}`;
};

/**
 * Why a JSON value carries a placeholder outside `allowed`, or `undefined`.
 * Recurses into nested objects and lists, and checks keys as well as strings.
 * A placeholder is a `{...}` group: anything inside it other than an allowed name
 * (an expression, a filter, a path) is refused.
 */
export function placeholderProblem(value: unknown, allowed: readonly string[], at: string): string | undefined {
  if (typeof value === "string") {
    for (const match of value.matchAll(/\{([^{}]*)\}/g)) {
      if (!allowed.includes(match[1] ?? "")) {
        return `${at} uses the placeholder ${match[0]}: only ${allowed.map((name) => `{${name}}`).join(" and ")} ${allowed.length === 1 ? "is" : "are"} accepted, and no expression`;
      }
    }
    return undefined;
  }
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const problem = placeholderProblem(value[index], allowed, `${at}[${index}]`);
      if (problem) return problem;
    }
    return undefined;
  }
  if (isRecord(value)) {
    for (const [key, child] of Object.entries(value)) {
      const problem = placeholderProblem(key, allowed, `${at}.${key} (key)`) ?? placeholderProblem(child, allowed, `${at}.${key}`);
      if (problem) return problem;
    }
  }
  return undefined;
}

/** A `when` property value: a JSON literal (string, number or boolean). */
const isWhenLiteral = (value: unknown) => typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value));

/** A `when`: an equality on literal properties of the immediate parent object. Several keys all have to match. */
function whenProblem(when: unknown, at: string): string | undefined {
  if (when === undefined) return undefined;
  const field = `${at}.when`;
  if (!isRecord(when) || Object.keys(when).length === 0) {
    return `${field} must be a mapping of a property name to a literal value (for example { type: video })`;
  }
  for (const [key, value] of Object.entries(when)) {
    if (key === "" || /[/*[\]]/.test(key)) {
      return `${field} key ${JSON.stringify(key)} must be the plain name of a property of the parent object: no pointer, index or filter`;
    }
    if (!isWhenLiteral(value)) {
      return `${field}.${key} must be a literal (a string, number or boolean): no operator, list or object`;
    }
  }
  return undefined;
}

type ArtifactInput = { path: string; when?: Record<string, unknown> };

/** Whether two pointers can address the same location: same depth, and each segment equal or `*` on either side. */
function pathsOverlap(a: string, b: string): boolean {
  const left = a.split("/");
  const right = b.split("/");
  return left.length === right.length && left.every((segment, i) => segment === right[i] || segment === "*" || right[i] === "*");
}

/**
 * Two `when` conditions are disjoint when no object can satisfy both: they
 * constrain a same property to different literals. A `when` is a conjunction of
 * equalities, so conditions on different properties (`{type: video}` and
 * `{slot: main}`), or an input without `when`, can both match one element and
 * are therefore ambiguous.
 */
function whenDisjoint(a: Record<string, unknown> | undefined, b: Record<string, unknown> | undefined): boolean {
  if (!a || !b) return false;
  return Object.keys(a).some((key) => key in b && a[key] !== b[key]);
}

function artifactInputProblem(input: unknown, at: string, kinds: readonly string[]): string | undefined {
  if (!isRecord(input)) return `${at} must be a mapping { path, kind, when?, valueTemplate? }`;
  const unknown = unknownKey(input, ARTIFACT_INPUT_KEYS, at);
  if (unknown) return unknown;
  const pathProblem = jsonPointerProblem(input.path, { wildcard: true });
  if (pathProblem) return `${at}.path ${pathProblem}`;
  if (typeof input.kind !== "string" || !kinds.includes(input.kind)) {
    return `${at}.kind ${JSON.stringify(input.kind)} is not valid: declare one of ${kinds.join(", ")}`;
  }
  const when = whenProblem(input.when, at);
  if (when) return when;
  if (input.valueTemplate === undefined) return undefined;
  return placeholderProblem(input.valueTemplate, VALUE_TEMPLATE_PLACEHOLDERS, `${at}.valueTemplate`);
}

/** Why `artifactInputs` is malformed or ambiguous, or `undefined`. */
export function artifactInputsProblem(inputs: unknown, where: string, kinds: readonly string[]): string | undefined {
  if (inputs === undefined) return undefined;
  const field = `${where}.artifactInputs`;
  if (!Array.isArray(inputs)) return `${field} must be a list of Artifact Inputs ({ path, kind, when?, valueTemplate? })`;
  for (let index = 0; index < inputs.length; index += 1) {
    const problem = artifactInputProblem(inputs[index], `${field}[${index}]`, kinds);
    if (problem) return problem;
  }
  const declared = inputs as ArtifactInput[];
  for (let later = 1; later < declared.length; later += 1) {
    for (let earlier = 0; earlier < later; earlier += 1) {
      const a = declared[earlier]!;
      const b = declared[later]!;
      if (pathsOverlap(a.path, b.path) && !whenDisjoint(a.when, b.when)) {
        return `${field}[${later}] is ambiguous with ${field}[${earlier}]: both can address the same location (${JSON.stringify(a.path)} and ${JSON.stringify(b.path)}); give them \`when\` conditions that differ on a same property (for example { type: video } and { type: image })`;
      }
    }
  }
  return undefined;
}

function toolCallProblem(call: unknown, at: string, keys: string[], argumentsRequired: boolean): string | undefined {
  if (!isRecord(call)) return `${at} must be a mapping { ${keys.join(", ")} }`;
  const unknown = unknownKey(call, keys, at);
  if (unknown) return unknown;
  if (!isNonEmptyString(call.tool)) return `${at}.tool is required (the name of an MCP tool)`;
  if (call.arguments === undefined) return argumentsRequired ? `${at}.arguments is required (a mapping, {} when the tool takes none)` : undefined;
  if (!isRecord(call.arguments)) return `${at}.arguments must be a mapping of argument names to values`;
  return placeholderProblem(call.arguments, ASYNC_ARGUMENT_PLACEHOLDERS, `${at}.arguments`);
}

/** A list of strict JSON literals (strings or numbers), non-empty. */
function statusValuesProblem(values: unknown, at: string): string | undefined {
  if (!Array.isArray(values) || values.length === 0) return `${at} must be a non-empty list of literal values (strings or numbers), compared strictly`;
  const bad = values.find((value) => !(typeof value === "string" || (typeof value === "number" && Number.isFinite(value))));
  return bad === undefined ? undefined : `${at} must hold literal values only (strings or numbers), found ${JSON.stringify(bad)}`;
}

/** Why `async` is malformed, or `undefined`. */
export function asyncProblem(value: unknown, where: string): string | undefined {
  if (value === undefined) return undefined;
  const at = `${where}.async`;
  if (!isRecord(value)) return `${at} must be a mapping { jobId, poll, result? } or {} (followed by Task)`;
  const unknown = unknownKey(value, ASYNC_KEYS, at);
  if (unknown) return unknown;
  const poll = value.poll;
  if (poll === undefined) {
    // Followed by Task (ADR-111): the protocol defines the lifecycle and holds the result, nothing else is declared.
    if (value.jobId !== undefined) return `${at}.jobId is declared without ${at}.poll: a production followed by Task declares an empty \`async\`, a status tool needs \`poll\``;
    if (value.result !== undefined) return `${at}.result is declared without ${at}.poll: a production followed by Task declares an empty \`async\`, a status tool needs \`poll\``;
    return undefined;
  }
  const jobId = jsonPointerProblem(value.jobId, { wildcard: false });
  if (jobId) return `${at}.jobId ${jobId}`;
  if (!isRecord(poll)) return `${at}.poll must be a mapping ({ tool, arguments, status, success, failure })`;
  const pollAt = `${at}.poll`;
  const call = toolCallProblem(poll, pollAt, POLL_KEYS, true);
  if (call) return call;
  const status = jsonPointerProblem(poll.status, { wildcard: false });
  if (status) return `${pollAt}.status ${status}`;
  const success = statusValuesProblem(poll.success, `${pollAt}.success`);
  if (success) return success;
  const failure = statusValuesProblem(poll.failure, `${pollAt}.failure`);
  if (failure) return failure;
  const both = (poll.success as unknown[]).find((candidate) => (poll.failure as unknown[]).includes(candidate));
  if (both !== undefined) return `${pollAt} treats ${JSON.stringify(both)} as both a success and a failure value`;
  if (value.result === undefined) return undefined;
  return toolCallProblem(value.result, `${at}.result`, RESULT_KEYS, true);
}

/** Why `idempotency` is malformed, or `undefined`. */
export function idempotencyProblem(value: unknown, where: string): string | undefined {
  if (value === undefined) return undefined;
  const at = `${where}.idempotency`;
  if (!isRecord(value)) return `${at} must be a mapping { argument }`;
  const unknown = unknownKey(value, ["argument"], at);
  if (unknown) return unknown;
  return isNonEmptyString(value.argument) ? undefined : `${at}.argument is required (the name of the tool's idempotency argument)`;
}
