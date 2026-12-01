/**
 * A structural validity check of a JSON Schema document (ADR-094, #272): does
 * the value have the shape a JSON Schema keyword requires? It checks the
 * keywords of the common drafts that define the shape of data, recursively,
 * and ignores the ones it does not know (a schema may carry annotations and
 * vocabulary of its own). It does not resolve `$ref`, and it is not a
 * validator of instances. Pure and dependency-free: it runs in Convex and in
 * the hub CLI.
 */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const TYPES = ["string", "number", "integer", "boolean", "object", "array", "null"];
const MAX_DEPTH = 64;

/** Keywords whose value is one subschema (`items` too, handled apart: Draft 4 to 2019-09 also allow a list of subschemas). */
const SCHEMA_KEYWORDS = [
  "additionalProperties", "additionalItems", "unevaluatedProperties", "unevaluatedItems",
  "not", "if", "then", "else", "contains", "propertyNames", "contentSchema",
];
/** Keywords whose value is a non-empty list of subschemas. */
const SCHEMA_LIST_KEYWORDS = ["allOf", "anyOf", "oneOf"];
/** Keywords whose value is a mapping of names to subschemas. */
const SCHEMA_MAP_KEYWORDS = ["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"];
const NUMBER_KEYWORDS = ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"];
const COUNT_KEYWORDS = ["minLength", "maxLength", "minItems", "maxItems", "minProperties", "maxProperties", "minContains", "maxContains"];
const STRING_KEYWORDS = ["$ref", "$id", "$schema", "$anchor", "$dynamicRef", "$comment", "title", "description", "format", "pattern", "contentEncoding", "contentMediaType"];

function compiles(pattern: string, flags: string): boolean {
  try {
    new RegExp(pattern, flags);
    return true;
  } catch {
    return false;
  }
}

/** Why `value` is not a JSON Schema, with the location of the first problem, or `undefined`. */
export function jsonSchemaProblem(value: unknown): string | undefined {
  return schemaProblem(value, "#", 0);
}

function schemaProblem(value: unknown, at: string, depth: number): string | undefined {
  if (typeof value === "boolean") return undefined;
  if (!isRecord(value)) return `${at} must be an object or a boolean`;
  if (depth > MAX_DEPTH) return `${at} is nested too deeply`;
  const schema = value;

  const type = schema.type;
  if (type !== undefined) {
    const types = Array.isArray(type) ? type : [type];
    const valid = types.length > 0 && types.every((t) => typeof t === "string" && TYPES.includes(t)) && new Set(types).size === types.length;
    if (!valid) return `${at}/type must be one of ${TYPES.join(", ")} or a list of them`;
  }
  for (const key of STRING_KEYWORDS) {
    if (schema[key] !== undefined && typeof schema[key] !== "string") return `${at}/${key} must be a string`;
  }
  if (typeof schema.pattern === "string") {
    // Draft-07 patterns are ECMA-262 without the unicode flag (`\-` outside a class is legal there), 2020-12 ones may need it.
    if (!compiles(schema.pattern, "u") && !compiles(schema.pattern, "")) return `${at}/pattern is not a valid regular expression`;
  }
  for (const key of NUMBER_KEYWORDS) {
    if (schema[key] !== undefined && typeof schema[key] !== "number") return `${at}/${key} must be a number`;
  }
  if (schema.multipleOf !== undefined && !(typeof schema.multipleOf === "number" && schema.multipleOf > 0)) {
    return `${at}/multipleOf must be a number greater than 0`;
  }
  for (const key of COUNT_KEYWORDS) {
    const count = schema[key];
    if (count !== undefined && !(typeof count === "number" && Number.isInteger(count) && count >= 0)) {
      return `${at}/${key} must be a non-negative integer`;
    }
  }
  if (schema.uniqueItems !== undefined && typeof schema.uniqueItems !== "boolean") return `${at}/uniqueItems must be a boolean`;
  if (schema.required !== undefined) {
    const { required } = schema;
    if (!Array.isArray(required) || !required.every((name) => typeof name === "string") || new Set(required).size !== required.length) {
      return `${at}/required must be a list of distinct property names`;
    }
  }
  if (schema.enum !== undefined && !(Array.isArray(schema.enum) && schema.enum.length > 0)) return `${at}/enum must be a non-empty list`;

  for (const key of SCHEMA_KEYWORDS) {
    if (schema[key] === undefined) continue;
    const problem = schemaProblem(schema[key], `${at}/${key}`, depth + 1);
    if (problem) return problem;
  }
  if (schema.items !== undefined) {
    // One subschema (every draft), or the Draft 4 to 2019-09 tuple form: a list of subschemas.
    const problems = Array.isArray(schema.items)
      ? schema.items.map((item, index) => schemaProblem(item, `${at}/items/${index}`, depth + 1))
      : [schemaProblem(schema.items, `${at}/items`, depth + 1)];
    const problem = problems.find((candidate) => candidate !== undefined);
    if (problem) return problem;
  }
  if (schema.dependencies !== undefined) {
    // Draft-07: each entry is a subschema or a list of property names.
    if (!isRecord(schema.dependencies)) return `${at}/dependencies must be an object`;
    for (const [name, dependency] of Object.entries(schema.dependencies)) {
      if (Array.isArray(dependency)) {
        if (!dependency.every((entry) => typeof entry === "string")) return `${at}/dependencies/${name} must be a list of property names or a schema`;
        continue;
      }
      const problem = schemaProblem(dependency, `${at}/dependencies/${name}`, depth + 1);
      if (problem) return problem;
    }
  }
  if (schema.prefixItems !== undefined) {
    if (!Array.isArray(schema.prefixItems)) return `${at}/prefixItems must be a list of schemas`;
    for (const [index, item] of schema.prefixItems.entries()) {
      const problem = schemaProblem(item, `${at}/prefixItems/${index}`, depth + 1);
      if (problem) return problem;
    }
  }
  for (const key of SCHEMA_LIST_KEYWORDS) {
    if (schema[key] === undefined) continue;
    const list = schema[key];
    if (!Array.isArray(list) || list.length === 0) return `${at}/${key} must be a non-empty list of schemas`;
    for (const [index, item] of list.entries()) {
      const problem = schemaProblem(item, `${at}/${key}/${index}`, depth + 1);
      if (problem) return problem;
    }
  }
  for (const key of SCHEMA_MAP_KEYWORDS) {
    if (schema[key] === undefined) continue;
    const map = schema[key];
    if (!isRecord(map)) return `${at}/${key} must be an object mapping names to schemas`;
    for (const [name, sub] of Object.entries(map)) {
      const problem = schemaProblem(sub, `${at}/${key}/${name}`, depth + 1);
      if (problem) return problem;
    }
  }
  return undefined;
}
