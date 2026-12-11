// Which part of a JSON Schema describes a given value, for display only (ADR-051: no per-origin code). Pure: no
// validation, no defaults, no coercion. When the schema cannot tell, the answer is `undefined` and the caller falls
// back to the value alone; it never guesses.

export type JsonSchema = { [keyword: string]: unknown };

const MAX_REF_HOPS = 8;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Follows local `#/$defs/x` or `#/definitions/x` references; an unknown target or a loop yields `undefined`. */
export function dereference(schema: unknown, root: unknown): JsonSchema | undefined {
  let current = schema;
  for (let hops = 0; isRecord(current) && typeof current.$ref === "string"; hops++) {
    if (hops >= MAX_REF_HOPS) return undefined;
    const match = /^#\/(\$defs|definitions)\/(.+)$/.exec(current.$ref);
    const defs = match && isRecord(root) ? root[match[1]!] : undefined;
    current = match && isRecord(defs) ? defs[match[2]!] : undefined;
  }
  return isRecord(current) ? current : undefined;
}

const MAX_DEPTH = 16;

function typeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

function typeAccepts(declared: unknown, value: unknown): boolean {
  if (declared === undefined) return true;
  const actual = typeOf(value);
  const types = Array.isArray(declared) ? declared : [declared];
  return types.some((t) => t === actual || (t === "number" && actual === "integer"));
}

/**
 * Whether `value` can belong to `schema`, from the cheap, shallow facts a display needs: its type, its constants and
 * enums, the constants of its direct properties and its required keys. Not a validator: deeper constraints are ignored.
 */
function compatible(schema: unknown, value: unknown, root: unknown, depth: number): boolean {
  const resolved = dereference(schema, root);
  if (!resolved) return false;
  if (depth > MAX_DEPTH) return true;
  if (!typeAccepts(resolved.type, value)) return false;
  if ("const" in resolved && resolved.const !== value) return false;
  if (Array.isArray(resolved.enum) && !resolved.enum.includes(value)) return false;
  if (isRecord(value)) {
    if (Array.isArray(resolved.required) && !resolved.required.every((key) => typeof key === "string" && key in value)) return false;
    const properties = isRecord(resolved.properties) ? resolved.properties : {};
    for (const [key, propertySchema] of Object.entries(properties)) {
      if (!(key in value)) continue;
      const property = dereference(propertySchema, root);
      if (property && ("const" in property || Array.isArray(property.enum)) && !compatible(property, value[key], root, depth + 1)) return false;
    }
  }
  if (Array.isArray(resolved.allOf) && !resolved.allOf.every((part) => compatible(part, value, root, depth + 1))) return false;
  for (const keyword of ["oneOf", "anyOf"] as const) {
    const branches = resolved[keyword];
    if (Array.isArray(branches) && !branches.some((branch) => compatible(branch, value, root, depth + 1))) return false;
  }
  return true;
}

/** `inner` under `outer`: the outer keywords win, `properties` are united. */
function overlay(inner: JsonSchema, outer: JsonSchema): JsonSchema {
  const merged: JsonSchema = { ...inner, ...outer };
  if (isRecord(inner.properties) || isRecord(outer.properties)) {
    merged.properties = { ...(isRecord(inner.properties) ? inner.properties : {}), ...(isRecord(outer.properties) ? outer.properties : {}) };
  }
  return merged;
}

/**
 * The schema that describes `value`, resolved against `root`: references followed, `allOf` parts merged, and the one
 * `oneOf`/`anyOf` branch the value fits chosen. When zero or several branches fit, `undefined`: the caller shows the
 * value without the schema rather than a branch picked arbitrarily.
 */
export function schemaForValue(schema: unknown, value: unknown, root: unknown, depth = 0): JsonSchema | undefined {
  const resolved = dereference(schema, root);
  if (!resolved || depth > MAX_DEPTH) return resolved;
  const { allOf, oneOf, anyOf, ...own } = resolved;
  let result: JsonSchema = own;
  if (Array.isArray(allOf)) {
    let parts: JsonSchema = {};
    for (const part of allOf) {
      const partSchema = schemaForValue(part, value, root, depth + 1);
      if (partSchema) parts = overlay(parts, partSchema);
    }
    result = overlay(parts, own);
  }
  for (const branches of [oneOf, anyOf]) {
    if (!Array.isArray(branches)) continue;
    const matching = branches.filter((branch) => compatible(branch, value, root, 0));
    if (matching.length !== 1) return undefined;
    const branch = schemaForValue(matching[0], value, root, depth + 1);
    if (!branch) return undefined;
    result = overlay(branch, result);
  }
  return result;
}
