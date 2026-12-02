/**
 * The two markers of a Technical Recipe and the static check that they cannot be confused with a literal (ADR-094). Pure.
 *
 * A Technical Recipe is the arguments of the produce tool, with two kinds of placeholder OpenGroow resolves:
 * - `{ type: "generate", prompt: <string> }`: a value the Production Agent generates;
 * - `{ type: "recipeRef", ref: <string> }`: a value taken from another Recipe.
 *
 * A marker is recognised ONLY by these exact closed key sets: any other object, `{ type: "video", slot, source }`
 * included, is a literal. The check below covers the other direction: a marker is only unambiguous where the tool's
 * schema does not also accept a literal object of that same shape, because then a literal could be mistaken for a marker
 * (or the other way round). It walks the Effective Tool Schema conservatively with a three-valued answer (yes, no,
 * unknown) and refuses only on a certain "yes": a location or keyword it cannot resolve never refuses.
 *
 * Step 1 only runs this check at install (the Effective Tool Schema of the produce tool and the Bundled Recipes of the
 * package are both known there). Validating a whole Recipe against the schema, and resolving the markers, is step 2,
 * which resolves in a single pass: a resolved, generated or referenced value is never scanned for markers again.
 */

export type MarkerKind = "generate" | "recipeRef";

const MARKER_SECOND_KEY: Record<MarkerKind, string> = { generate: "prompt", recipeRef: "ref" };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The kind of a marker, or `undefined` for anything else: the exact key set `{type, prompt}` or `{type, ref}` and nothing more. */
export function markerKind(value: unknown): MarkerKind | undefined {
  if (!isRecord(value)) return undefined;
  const keys = Object.keys(value);
  if (keys.length !== 2) return undefined;
  for (const kind of Object.keys(MARKER_SECOND_KEY) as MarkerKind[]) {
    const second = MARKER_SECOND_KEY[kind];
    if (value.type === kind && keys.includes("type") && keys.includes(second) && typeof value[second] === "string") return kind;
  }
  return undefined;
}

export type FoundMarker = { pointer: string; kind: MarkerKind; value: Record<string, unknown> };

const escapeToken = (token: string) => token.replace(/~/g, "~0").replace(/\//g, "~1");

/** Every marker of a recipe in document order, with its JSON Pointer. A marker is never searched inside (single pass). */
export function findMarkers(recipe: unknown, pointer = ""): FoundMarker[] {
  const kind = markerKind(recipe);
  if (kind) return [{ pointer, kind, value: recipe as Record<string, unknown> }];
  if (Array.isArray(recipe)) return recipe.flatMap((item, index) => findMarkers(item, `${pointer}/${index}`));
  if (isRecord(recipe)) return Object.entries(recipe).flatMap(([key, child]) => findMarkers(child, `${pointer}/${escapeToken(key)}`));
  return [];
}

// ---- A conservative, three-valued reading of a JSON Schema ----

type Answer = "yes" | "no" | "unknown";
type Schema = boolean | Record<string, unknown>;

const MAX_DEPTH = 24;
/** Keywords this reading does not evaluate: a schema using one is never a reason to refuse. */
const UNEVALUATED = ["not", "if", "then", "else", "propertyNames", "dependentSchemas", "dependentRequired", "dependencies", "unevaluatedProperties", "unevaluatedItems", "contains", "$dynamicRef", "$recursiveRef"];

const and = (answers: Answer[]): Answer => (answers.includes("no") ? "no" : answers.includes("unknown") ? "unknown" : "yes");
const or = (answers: Answer[]): Answer => (answers.includes("yes") ? "yes" : answers.includes("unknown") ? "unknown" : "no");

const deepEqual = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, index) => deepEqual(item, b[index]));
  if (isRecord(a) && isRecord(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => key in b && deepEqual(a[key], b[key]));
  }
  return false;
};

const typeOf = (value: unknown): string => (value === null ? "null" : Array.isArray(value) ? "array" : typeof value === "number" && Number.isInteger(value) ? "integer" : typeof value);
const typeAccepts = (declared: unknown, value: unknown): boolean | undefined => {
  const names = typeof declared === "string" ? [declared] : Array.isArray(declared) && declared.every((n) => typeof n === "string") ? (declared as string[]) : undefined;
  if (!names) return undefined;
  const actual = typeOf(value);
  return names.includes(actual) || (actual === "integer" && names.includes("number"));
};

/** The subschema a local `$ref` names (`#`, `#/$defs/x`, `#/definitions/x`, any local pointer), or `undefined` when it cannot be resolved. */
function resolveRef(ref: string, root: Schema): Schema | undefined {
  if (ref === "#") return root;
  if (!ref.startsWith("#/")) return undefined;
  let current: unknown = root;
  for (const raw of ref.slice(2).split("/")) {
    let token: string;
    try {
      token = decodeURIComponent(raw).replace(/~1/g, "/").replace(/~0/g, "~");
    } catch {
      return undefined;
    }
    if (Array.isArray(current)) current = current[Number(token)];
    else if (isRecord(current)) current = current[token];
    else return undefined;
  }
  return typeof current === "boolean" || isRecord(current) ? current : undefined;
}

/** Whether `schema` accepts `value`; `unknown` when a keyword, reference or pattern cannot be evaluated. Never throws. */
function accepts(schema: unknown, value: unknown, root: Schema, depth = 0): Answer {
  if (depth > MAX_DEPTH) return "unknown";
  if (schema === true) return "yes";
  if (schema === false) return "no";
  if (!isRecord(schema)) return "unknown";
  if (UNEVALUATED.some((keyword) => keyword in schema)) return "unknown";
  const parts: Answer[] = [];
  if (typeof schema.$ref === "string") {
    const target = resolveRef(schema.$ref, root);
    parts.push(target === undefined ? "unknown" : accepts(target, value, root, depth + 1));
  } else if ("$ref" in schema) {
    return "unknown";
  }
  if ("type" in schema) {
    const ok = typeAccepts(schema.type, value);
    parts.push(ok === undefined ? "unknown" : ok ? "yes" : "no");
  }
  if ("const" in schema) parts.push(deepEqual(schema.const, value) ? "yes" : "no");
  if (Array.isArray(schema.enum)) parts.push(schema.enum.some((member) => deepEqual(member, value)) ? "yes" : "no");
  if (typeof value === "string") {
    if (typeof schema.minLength === "number") parts.push([...value].length >= schema.minLength ? "yes" : "no");
    if (typeof schema.maxLength === "number") parts.push([...value].length <= schema.maxLength ? "yes" : "no");
    if (typeof schema.pattern === "string") {
      try {
        parts.push(new RegExp(schema.pattern, "u").test(value) ? "yes" : "no");
      } catch {
        parts.push("unknown");
      }
    }
    if ("format" in schema) parts.push("unknown");
  }
  if (isRecord(value)) parts.push(objectAccepts(schema, value, root, depth));
  if (Array.isArray(schema.allOf)) parts.push(and(schema.allOf.map((member) => accepts(member, value, root, depth + 1))));
  if (Array.isArray(schema.anyOf)) parts.push(or(schema.anyOf.map((member) => accepts(member, value, root, depth + 1))));
  if (Array.isArray(schema.oneOf)) {
    const answers = schema.oneOf.map((member) => accepts(member, value, root, depth + 1));
    const yes = answers.filter((answer) => answer === "yes").length;
    const unknown = answers.includes("unknown");
    parts.push(yes >= 2 ? "no" : yes === 1 ? (unknown ? "unknown" : "yes") : unknown ? "unknown" : "no");
  }
  return and(parts);
}

function objectAccepts(schema: Record<string, unknown>, value: Record<string, unknown>, root: Schema, depth: number): Answer {
  const parts: Answer[] = [];
  const keys = Object.keys(value);
  if (Array.isArray(schema.required)) parts.push(schema.required.every((key) => typeof key === "string" && key in value) ? "yes" : "no");
  if (typeof schema.minProperties === "number") parts.push(keys.length >= schema.minProperties ? "yes" : "no");
  if (typeof schema.maxProperties === "number") parts.push(keys.length <= schema.maxProperties ? "yes" : "no");
  const properties = isRecord(schema.properties) ? schema.properties : {};
  const patterns = isRecord(schema.patternProperties) ? Object.entries(schema.patternProperties) : [];
  for (const key of keys) {
    const applicable: unknown[] = [];
    if (key in properties) applicable.push(properties[key]);
    let patternUnknown = false;
    for (const [pattern, member] of patterns) {
      try {
        if (new RegExp(pattern, "u").test(key)) applicable.push(member);
      } catch {
        patternUnknown = true;
      }
    }
    if (patternUnknown) parts.push("unknown");
    if (applicable.length === 0 && !patternUnknown && "additionalProperties" in schema) applicable.push(schema.additionalProperties);
    for (const member of applicable) parts.push(accepts(member, value[key], root, depth + 1));
  }
  return and(parts);
}

/** The schema that governs one step down: a property of an object or an element of an array. Unknown when it cannot be told. */
const UNKNOWN_SCHEMA: Schema = { $comment: "unresolved", not: {} };

function descend(schema: unknown, container: "object" | "array", token: string, root: Schema, depth = 0): Schema {
  if (depth > MAX_DEPTH) return UNKNOWN_SCHEMA;
  if (schema === true || schema === false) return schema;
  if (!isRecord(schema)) return UNKNOWN_SCHEMA;
  if (UNEVALUATED.some((keyword) => keyword in schema)) return UNKNOWN_SCHEMA;
  const all: Schema[] = [];
  if (typeof schema.$ref === "string") {
    const target = resolveRef(schema.$ref, root);
    all.push(target === undefined ? UNKNOWN_SCHEMA : descend(target, container, token, root, depth + 1));
  } else if ("$ref" in schema) {
    return UNKNOWN_SCHEMA;
  }
  if ("type" in schema) {
    const ok = typeAccepts(schema.type, container === "array" ? [] : {});
    if (ok === undefined) return UNKNOWN_SCHEMA;
    if (!ok) return false;
  }
  if (container === "object") {
    const properties = isRecord(schema.properties) ? schema.properties : {};
    const matched: Schema[] = [];
    if (token in properties) matched.push(properties[token] as Schema);
    for (const [pattern, member] of Object.entries(isRecord(schema.patternProperties) ? schema.patternProperties : {})) {
      try {
        if (new RegExp(pattern, "u").test(token)) matched.push(member as Schema);
      } catch {
        return UNKNOWN_SCHEMA;
      }
    }
    if (matched.length === 0) matched.push(("additionalProperties" in schema ? schema.additionalProperties : true) as Schema);
    all.push(...matched);
  } else {
    const index = Number(token);
    if (Array.isArray(schema.prefixItems) && index < schema.prefixItems.length) all.push(schema.prefixItems[index] as Schema);
    else if (Array.isArray(schema.items)) all.push((index < schema.items.length ? schema.items[index] : "additionalItems" in schema ? schema.additionalItems : true) as Schema);
    else if ("items" in schema) all.push(schema.items as Schema);
    else all.push(true);
  }
  if (Array.isArray(schema.allOf)) all.push(...schema.allOf.map((member) => descend(member, container, token, root, depth + 1)));
  if (Array.isArray(schema.anyOf)) all.push({ anyOf: schema.anyOf.map((member) => descend(member, container, token, root, depth + 1)) });
  if (Array.isArray(schema.oneOf)) all.push({ oneOf: schema.oneOf.map((member) => descend(member, container, token, root, depth + 1)) });
  return { allOf: all };
}

/** `message` starts with the JSON Pointer of the marker: prefix it with the field name (`technicalRecipe /prompt: ...`). */
export type MarkerAmbiguity = { pointer: string; kind: MarkerKind; message: string };

function walk(schema: Schema, value: unknown, root: Schema, pointer: string): MarkerAmbiguity | undefined {
  const kind = markerKind(value);
  if (kind) {
    if (accepts(schema, value, root) !== "yes") return undefined;
    const shape = kind === "generate" ? '{ "type": "generate", "prompt": <string> }' : '{ "type": "recipeRef", "ref": <string> }';
    const at = pointer === "" ? "/" : pointer;
    return {
      pointer: at,
      kind,
      message: `${at}: the produce tool's input schema also accepts a literal object ${shape} at this location, so the ${kind} marker would be ambiguous with a literal value: make the schema refuse that shape here (a string type, or a closed object with other keys), or write the value another way`,
    };
  }
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const found = walk(descend(schema, "array", String(index), root), value[index], root, `${pointer}/${index}`);
      if (found) return found;
    }
  } else if (isRecord(value)) {
    for (const [key, child] of Object.entries(value)) {
      const found = walk(descend(schema, "object", key, root), child, root, `${pointer}/${escapeToken(key)}`);
      if (found) return found;
    }
  }
  return undefined;
}

/**
 * The first marker of `recipe` whose location in the produce tool's Effective Tool Schema `inputSchema` also accepts a
 * literal object of exactly the marker's shape, or `undefined`. Walks properties, items, oneOf/anyOf/allOf and local
 * `$ref` into `$defs`/`definitions`; a location it cannot resolve never refuses.
 */
export function markerLiteralAmbiguity(inputSchema: unknown, recipe: unknown): MarkerAmbiguity | undefined {
  if (typeof inputSchema !== "boolean" && !isRecord(inputSchema)) return undefined;
  return walk(inputSchema, recipe, inputSchema, "");
}
