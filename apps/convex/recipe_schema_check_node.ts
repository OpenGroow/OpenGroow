"use node";

import Ajv, { type ErrorObject, type ValidateFunction } from "ajv";
import Ajv2020 from "ajv/dist/2020.js";
import { resolveJsonPointer } from "@opengroow/agent-templates/json-pointer";
import { idempotencyPointer, withIdempotencyKey } from "./mission_dispatcher/native_production.js";
import { findMarkers, markerLiteralAmbiguity } from "@opengroow/agent-templates/recipe-markers";
import type { RecipeIssue } from "./recipe_issues.js";

// Ajv validation of a Technical Recipe against an Effective Tool Schema (ADR-094, #282). This file is "use node": Ajv builds
// its validators with `new Function`, which the Convex default runtime does not allow, so no query or mutation may import it.
// Only the Node actions of the recipe modules do.
//
// Rules (the programme's Ajv decisions): one instance per dialect (Draft-07 and 2020-12, chosen from `$schema`, 2020-12 by
// default); validation NEVER modifies the data (no coercion, no removed property, no default applied); formats are not
// asserted (an unknown `format` of a third-party schema must not make a Recipe unusable).

export type SchemaCheck =
  | { ok: true }
  /** The Recipe does not satisfy the schema: every issue names the JSON Pointer of the value. */
  | { ok: false; kind: "rejected"; issues: RecipeIssue[]; attribution?: IssueAttribution }
  /** The schema itself cannot be used (unsupported dialect, does not compile): nothing is known about the Recipe. */
  | { ok: false; kind: "error"; message: string };

/** With `generated` pointers: which issues come from the generated values, and which are in a fixed part of the arguments. */
export type IssueAttribution = { generated: RecipeIssue[]; fixed: RecipeIssue[] };

const BRANCH = /^(.*?\/(?:oneOf|anyOf))\/(\d+)\//;

/** Keywords that judge an object or an array from the values under it. */
const WHOLE_VALUE = new Set(["const", "enum", "not", "contains", "minContains", "maxContains"]);

/**
 * The errors whose verdict rests on a value at one of `pointers` while they are reported elsewhere: duplicates of which one
 * holds such a value, a whole object or array compared or excluded, and a condition reading it with what it then demands.
 */
function dependentErrors(schema: unknown, errors: readonly ErrorObject[], pointers: readonly string[]): Set<ErrorObject> {
  const holds = (path: string) => pointers.some((pointer) => pointer === path || pointer.startsWith(`${path}/`));
  const isAbove = (path: string) => pointers.some((pointer) => pointer.startsWith(`${path}/`));
  /** Whether the `if` of this error may read one of the values: when it names no property, it is taken to. */
  const conditionReads = (error: ErrorObject) => {
    const found = resolveJsonPointer(schema, error.schemaPath.slice(1));
    const condition = (found.found ? found.value : undefined) as { properties?: object; required?: unknown } | undefined;
    const read = [...Object.keys(condition?.properties ?? {}), ...(Array.isArray(condition?.required) ? condition.required.map(String) : [])];
    return read.length === 0 ? isAbove(error.instancePath) : read.some((name) => holds(`${error.instancePath}/${escapeToken(name)}`));
  };
  const conditions = errors.filter((error) => error.keyword === "if" && conditionReads(error));
  const branches = conditions.flatMap((error) => ["then", "else"].map((branch) => `${error.schemaPath.slice(0, -"if".length)}${branch}/`));
  return new Set(errors.filter((error) => {
    if (conditions.includes(error) || branches.some((branch) => error.schemaPath.startsWith(branch))) return true;
    if (error.keyword === "uniqueItems") {
      const { i, j } = error.params as { i: number; j: number };
      return holds(`${error.instancePath}/${i}`) || holds(`${error.instancePath}/${j}`);
    }
    return WHOLE_VALUE.has(error.keyword) && isAbove(error.instancePath);
  }));
}

/**
 * Splits the errors of complete arguments into those the generated values caused and those of a fixed part. An error at or
 * under a generated value is generated. Errors inside the branches of a oneOf/anyOf are read by branch: a branch with an
 * error on a `const`/`enum` outside a generated value is excluded by a fixed discriminant (the other branches' errors are
 * not about this Recipe); when exactly one branch is left, or one has strictly fewer errors, it is the intended one. An
 * error still ambiguous, and a union error that only says that no branch matched, are given to the Agent (the budget bounds it).
 */
function attribute(schema: unknown, errors: ErrorObject[], generated: readonly string[]): IssueAttribution {
  const dependent = dependentErrors(schema, errors, generated);
  /** Where the union itself sits in the arguments: the error's path minus the steps its schema path took below the branch. */
  const unionKey = (error: ErrorObject, match: RegExpExecArray) => {
    const segments = error.schemaPath.slice(match[0].length).split("/").slice(0, -1);
    let depth = 0;
    for (let i = 0; i < segments.length; ) {
      const segment = segments[i];
      if (segment === "properties" || segment === "prefixItems") { depth += 1; i += 2; }
      else if (segment === "items" || segment === "additionalProperties") { depth += 1; i += 1; }
      else break;
    }
    const tokens = error.instancePath === "" ? [] : error.instancePath.slice(1).split("/");
    return `${tokens.slice(0, Math.max(0, tokens.length - depth)).join("/")}|${match[1]}`;
  };
  const isGenerated = (path: string) => generated.some((pointer) => path === pointer || path.startsWith(`${pointer}/`));
  const isAncestor = (path: string) => generated.some((pointer) => path === "" || pointer.startsWith(`${path}/`));
  const groups = new Map<string, Map<string, ErrorObject[]>>();
  for (const error of errors) {
    const match = BRANCH.exec(error.schemaPath);
    if (!match) continue;
    const key = unionKey(error, match);
    const group = groups.get(key) ?? new Map<string, ErrorObject[]>();
    group.set(match[2]!, [...(group.get(match[2]!) ?? []), error]);
    groups.set(key, group);
  }
  const intended = new Map<string, string | null>();
  for (const [key, branches] of groups) {
    const open = [...branches].filter(([, list]) => !list.some((error) => (error.keyword === "const" || error.keyword === "enum") && !isGenerated(error.instancePath)));
    const candidates = open.length > 0 ? open : [...branches];
    const fewest = Math.min(...candidates.map(([, list]) => list.length));
    const best = candidates.filter(([, list]) => list.length === fewest);
    intended.set(key, best.length === 1 ? best[0]![0] : null);
  }
  const result: IssueAttribution = { generated: [], fixed: [] };
  for (const error of errors) {
    const issue = describeError(error);
    const match = BRANCH.exec(error.schemaPath);
    const verdict = match ? intended.get(unionKey(error, match)) : undefined;
    // An error of a branch that is not the intended one is not about this Recipe; an ambiguous one goes to the Agent.
    if (match && verdict !== undefined && verdict !== null && verdict !== match[2]) continue;
    const ambiguous = match !== null && verdict === null;
    const noise = COMBINATORS.has(error.keyword) && isAncestor(error.instancePath);
    (isGenerated(error.instancePath) || dependent.has(error) || ambiguous || noise ? result.generated : result.fixed).push(issue);
  }
  return result;
}

const OPTIONS = { strict: false, allErrors: true, validateFormats: false, coerceTypes: false, removeAdditional: false, useDefaults: false } as const;

let draft07: Ajv | undefined;
let draft2020: Ajv | undefined;

function instanceFor(schema: unknown): Ajv | undefined {
  const dialect = typeof schema === "object" && schema !== null ? (schema as { $schema?: unknown }).$schema : undefined;
  if (dialect === undefined) return (draft2020 ??= new Ajv2020(OPTIONS) as unknown as Ajv);
  if (typeof dialect !== "string") return undefined;
  if (/draft-07\/schema/.test(dialect)) return (draft07 ??= new Ajv(OPTIONS));
  if (/2020-12\/schema/.test(dialect)) return (draft2020 ??= new Ajv2020(OPTIONS) as unknown as Ajv);
  return undefined;
}

const escapeToken = (token: string) => token.replace(/~/g, "~0").replace(/\//g, "~1");
const COMBINATORS = new Set(["oneOf", "anyOf", "if", "then", "else", "not", "contains"]);

/** The value to put where a marker was, so that the rest of the schema can be checked: steered by what Ajv expects there. */
function fillerFrom(error: ErrorObject): unknown {
  const params = error.params as Record<string, unknown>;
  if (error.keyword === "type") {
    const type = Array.isArray(params.type) ? params.type[0] : String(params.type).split(",")[0];
    return ({ string: "x", number: 1, integer: 1, boolean: true, null: null, array: [], object: {} } as Record<string, unknown>)[type as string];
  }
  if (error.keyword === "enum" && Array.isArray(params.allowedValues)) return params.allowedValues[0];
  if (error.keyword === "const") return params.allowedValue;
  return undefined;
}

function withFillers(recipe: unknown, fillers: Map<string, unknown>): unknown {
  const copy = structuredClone(recipe);
  for (const [pointer, value] of fillers) {
    const tokens = pointer.slice(1).split("/").map((t) => t.replace(/~1/g, "/").replace(/~0/g, "~"));
    let parent = copy as Record<string, unknown>;
    for (const token of tokens.slice(0, -1)) parent = parent[token] as Record<string, unknown>;
    parent[tokens[tokens.length - 1]!] = value;
  }
  return copy;
}

function describeError(error: ErrorObject): RecipeIssue {
  const params = error.params as Record<string, unknown>;
  let path = error.instancePath;
  if (error.keyword === "required" && typeof params.missingProperty === "string") path += `/${escapeToken(params.missingProperty)}`;
  if (error.keyword === "additionalProperties" && typeof params.additionalProperty === "string") path += `/${escapeToken(params.additionalProperty)}`;
  const detail = error.keyword === "enum" && Array.isArray(params.allowedValues) ? ` (allowed: ${params.allowedValues.map(String).join(", ")})` : "";
  const problem = error.keyword === "required" ? "is required" : error.keyword === "additionalProperties" ? "is not allowed by the schema" : `${error.message ?? "is invalid"}${detail}`;
  return { path: path === "" ? "/" : path, problem };
}

/**
 * Checks `recipe` (the arguments of the produce tool, markers included) against the Effective Tool Schema `schema`.
 *
 * A `generate` marker stands for a value that does not exist yet: its location is checked with a stand-in of the type
 * the schema expects there, never with the marker object, and an error that concerns the marker's own location (or that
 * only says that no branch of a union matched because of it) is not reported. The fixed part is checked in full. When
 * the schema offers no way to find a stand-in the check stays on the lenient side: the complete arguments are validated
 * again by the production action once the generated values exist.
 *
 * `injected` are JSON Pointers of arguments OpenGroow adds at submission (the idempotency key): they are not values of the
 * Recipe. A schema that requires one does not make the Recipe invalid for not holding it, and nothing it says about the
 * value set there is reported.
 */
export function checkRecipeAgainstSchema(schema: unknown, recipe: unknown, options: { injected?: readonly string[]; resolved?: boolean; generated?: readonly string[] } = {}): SchemaCheck {
  if (typeof schema !== "object" || schema === null) return { ok: false, kind: "error", message: "The Effective Tool Schema is not a JSON Schema object" };
  const ajv = instanceFor(schema);
  if (!ajv) return { ok: false, kind: "error", message: `Unsupported JSON Schema dialect "${String((schema as { $schema?: unknown }).$schema)}": only Draft-07 and 2020-12 are supported` };
  let validate: ValidateFunction;
  try {
    validate = ajv.compile(schema);
  } catch (err) {
    ajv.removeSchema(schema);
    return { ok: false, kind: "error", message: `The Effective Tool Schema cannot be compiled: ${err instanceof Error ? err.message : String(err)}` };
  }
  try {
    // `resolved`: the arguments hold generated values, and nothing in them is a marker even if it looks like one.
    const markers = options.resolved === true ? [] : findMarkers(recipe).filter((marker) => marker.pointer !== "");
    const fillers = new Map<string, unknown>(markers.map((marker) => [marker.pointer, null]));
    const underMarker = (path: string) => markers.some((marker) => path === marker.pointer || path.startsWith(`${marker.pointer}/`));
    const isAncestor = (path: string) => markers.some((marker) => path === "" || marker.pointer.startsWith(`${path}/`));

    // Ajv must see the injected property when it chooses a oneOf branch. Filtering
    // a missing-key error afterwards would leave the errors from unrelated branches.
    let candidate = recipe;
    for (const pointer of options.injected ?? []) {
      if (typeof candidate === "object" && candidate !== null && !Array.isArray(candidate) && !resolveJsonPointer(candidate, pointer).found) {
        candidate = withIdempotencyKey(candidate as Record<string, unknown>, pointer, "0".repeat(32));
      }
    }

    let errors: ErrorObject[] = [];
    for (let attempt = 0; attempt <= 6; attempt += 1) {
      // Without a marker the original is validated as it is; with markers, a copy holding the stand-ins.
      validate(markers.length === 0 ? candidate : withFillers(candidate, fillers));
      errors = validate.errors ? [...validate.errors] : [];
      let changed = false;
      for (const error of errors) {
        if (!fillers.has(error.instancePath)) continue;
        const next = fillerFrom(error);
        if (next !== undefined && JSON.stringify(next) !== JSON.stringify(fillers.get(error.instancePath))) {
          fillers.set(error.instancePath, next);
          changed = true;
        }
      }
      if (!changed) break;
    }

    const injected = (error: ErrorObject) => {
      const { path } = describeError(error);
      return (options.injected ?? []).some((pointer) => path === pointer || path.startsWith(`${pointer}/`));
    };
    // What rests on a value not written yet says nothing of the Recipe: the complete arguments are checked again.
    const dependent = dependentErrors(schema, errors, markers.map((marker) => marker.pointer));
    const kept = errors.filter((error) => !underMarker(error.instancePath) && !dependent.has(error) && !injected(error));
    // Whether a union may have failed because of what was just left out.
    const concerned = errors.some((error) => underMarker(error.instancePath) || (injected(error) && BRANCH.test(error.schemaPath)));
    // A union that no branch satisfied because of a marker or an injected value: its own errors (and those of its branches) are noise.
    const reported = concerned
      ? kept.filter((error) => !(COMBINATORS.has(error.keyword) && (isAncestor(error.instancePath) || (options.injected ?? []).some((pointer) => error.instancePath === "" || pointer.startsWith(`${error.instancePath}/`)))) && !/\/(oneOf|anyOf)\/\d+\//.test(error.schemaPath))
      : kept;
    const issues0 = reported.map((error) => ({ error, issue: describeError(error) }));
    if (issues0.length === 0) return { ok: true };
    const seen = new Set<string>();
    const issues = issues0.map(({ issue }) => issue).filter((issue) => {
      const key = `${issue.path} ${issue.problem}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const attribution = options.generated === undefined ? undefined : attribute(schema, issues0.map(({ error }) => error), options.generated);
    return { ok: false, kind: "rejected", issues: issues.slice(0, 30), ...(attribution === undefined ? {} : { attribution }) };
  } finally {
    ajv.removeSchema(schema);
  }
}

/**
 * The one check of a Recipe's fixed values and marker positions (ADR-110): on saving a Custom Recipe, before the Agent
 * runs and before a submission. `idempotencyArgument` is the argument OpenGroow injects at submission.
 */
export function checkFixedValues(schema: unknown, technicalRecipe: Record<string, unknown>, idempotencyArgument: string | undefined): SchemaCheck {
  const ambiguity = markerLiteralAmbiguity(schema, technicalRecipe);
  if (ambiguity) return { ok: false, kind: "rejected", issues: [{ path: ambiguity.pointer, problem: ambiguity.message }] };
  return checkRecipeAgainstSchema(schema, technicalRecipe, { injected: idempotencyArgument === undefined ? [] : [idempotencyPointer(idempotencyArgument)] });
}

export const listIssues = (issues: readonly RecipeIssue[]) => issues.map((issue) => `${issue.path} ${issue.problem}`).join("; ");
