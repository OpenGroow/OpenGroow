// The schema a generated value is expected to satisfy, given to the Production Agent (ADR-094, #286). Pure.
//
// This is a reading aid for the prompt, NOT a JSON Schema resolution engine: it follows properties, items, prefixItems,
// allOf, oneOf, anyOf and local `$ref` (`#`, `#/$defs/x`, `#/definitions/x`) from the root of the Effective Tool Schema down
// to the marker's location. Fixed sibling values (a discriminant such as `type: "text"`) select a oneOf/anyOf branch when
// they exclude the others; when more than one branch stays possible, or the location cannot be followed with certainty, a
// wider schema (anyOf of the candidates) is given. Ajv validation of the complete arguments remains the final authority.

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const MAX_DEPTH = 24;
const MAX_ALTERNATIVES = 16;

/** One alternative: plain schemas (no `$ref`, allOf, oneOf, anyOf at their top) that ALL apply at a location. */
type Alternative = Json[];

const PLAIN_EXCLUDED = new Set(["$ref", "allOf", "oneOf", "anyOf"]);
const plain = (schema: Json): Json => Object.fromEntries(Object.entries(schema).filter(([key]) => !PLAIN_EXCLUDED.has(key)));

const deepEqual = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function resolveRef(ref: string, root: Json): unknown {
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
  return current;
}

/** Whether a fixed `value` is excluded by `schema` on the evidence of its `const`, `enum` or `type` only. */
function excludes(schema: unknown, value: unknown, root: Json, depth = 0): boolean {
  if (!isRecord(schema) || depth > MAX_DEPTH) return false;
  if (typeof schema.$ref === "string") return excludes(resolveRef(schema.$ref, root), value, root, depth + 1);
  if ("const" in schema && !deepEqual(schema.const, value)) return true;
  if (Array.isArray(schema.enum) && !schema.enum.some((member) => deepEqual(member, value))) return true;
  const names = typeof schema.type === "string" ? [schema.type] : Array.isArray(schema.type) ? schema.type : undefined;
  if (names !== undefined) {
    const actual = value === null ? "null" : Array.isArray(value) ? "array" : typeof value === "number" && Number.isInteger(value) ? "integer" : typeof value;
    if (!names.includes(actual) && !(actual === "integer" && names.includes("number"))) return true;
  }
  return false;
}

/** Whether a branch of a oneOf/anyOf is excluded by the fixed values of the Recipe at this level (`node`). */
function branchExcluded(branch: unknown, node: unknown, root: Json, depth: number): boolean {
  if (!isRecord(branch) || !isRecord(node)) return false;
  if (typeof branch.$ref === "string") return branchExcluded(resolveRef(branch.$ref, root), node, root, depth + 1);
  const properties = isRecord(branch.properties) ? branch.properties : undefined;
  if (properties === undefined) return false;
  return Object.entries(node).some(([key, value]) => key in properties && isFixed(value) && excludes(properties[key], value, root));
}

/** A fixed value is any literal: a marker (an object `{type, prompt}` or `{type, ref}`) is not one. */
function isFixed(value: unknown): boolean {
  if (isRecord(value) && value.type !== undefined && Object.keys(value).length === 2 && ("prompt" in value || "ref" in value)) return false;
  return true;
}

/** The alternatives a schema offers at a location whose fixed Recipe content is `node`. Empty when something cannot be followed. */
function alternativesOf(schema: unknown, node: unknown, root: Json, depth = 0): Alternative[] {
  if (depth > MAX_DEPTH || !isRecord(schema)) return [];
  if (typeof schema.$ref === "string") {
    const target = resolveRef(schema.$ref, root);
    const siblings = plain(schema);
    const refs = alternativesOf(target, node, root, depth + 1);
    return Object.keys(siblings).length === 0 ? refs : (refs.length === 0 ? [[siblings]] : refs.map((alt) => [siblings, ...alt]));
  }
  let result: Alternative[] = [[plain(schema)]];
  const combine = (parts: Alternative[]) => {
    result = result.flatMap((alt) => parts.map((part) => [...alt, ...part])).slice(0, MAX_ALTERNATIVES);
  };
  if (Array.isArray(schema.allOf)) {
    for (const member of schema.allOf) {
      const parts = alternativesOf(member, node, root, depth + 1);
      if (parts.length > 0) combine(parts);
    }
  }
  for (const keyword of ["oneOf", "anyOf"] as const) {
    const branches = schema[keyword];
    if (!Array.isArray(branches)) continue;
    const possible = branches.filter((branch) => !branchExcluded(branch, node, root, depth + 1));
    const chosen = (possible.length > 0 ? possible : branches).flatMap((branch) => alternativesOf(branch, node, root, depth + 1));
    if (chosen.length > 0) combine(chosen);
  }
  return result;
}

/** The subschemas, among one alternative's plain schemas, that apply to the child `token`. */
function childOf(alternative: Alternative, token: string, parentIsArray: boolean): Json[] {
  const found: Json[] = [];
  for (const schema of alternative) {
    if (parentIsArray) {
      const index = Number(token);
      if (Array.isArray(schema.prefixItems) && index < schema.prefixItems.length) found.push(schema.prefixItems[index] as Json);
      else if (Array.isArray(schema.items)) {
        if (index < schema.items.length) found.push(schema.items[index] as Json);
        else if (isRecord(schema.additionalItems)) found.push(schema.additionalItems);
      } else if (isRecord(schema.items)) found.push(schema.items);
    } else {
      const properties = isRecord(schema.properties) ? schema.properties : undefined;
      if (properties && isRecord(properties[token])) found.push(properties[token] as Json);
      else if (properties && properties[token] === true) found.push({});
      else if (isRecord(schema.additionalProperties)) found.push(schema.additionalProperties);
    }
  }
  return found;
}

const unescape = (token: string) => token.replace(/~1/g, "/").replace(/~0/g, "~");

/**
 * The schema expected at `pointer` of `recipe` (a Technical Recipe, markers included) under `root` (the Effective Tool Schema
 * of the produce tool), or `undefined` when the location cannot be followed. Only the `$defs`/`definitions` entries
 * the fragment reaches are kept, so that it stays interpretable on its own without carrying the whole tool schema.
 */
export function expectedSchemaAt(root: unknown, recipe: unknown, pointer: string): unknown {
  if (!isRecord(root)) return undefined;
  const tokens = pointer === "" ? [] : pointer.slice(1).split("/").map(unescape);
  // Each entry is one alternative: raw schemas that ALL apply at the location reached so far.
  let current: Json[][] = [[root]];
  let node: unknown = recipe;
  for (const token of tokens) {
    const parentIsArray = Array.isArray(node);
    const next: Json[][] = [];
    for (const alt of current) {
      let expanded: Alternative[] = [[]];
      for (const schema of alt) {
        const parts = alternativesOf(schema, node, root);
        if (parts.length > 0) expanded = expanded.flatMap((e) => parts.map((part) => [...e, ...part])).slice(0, MAX_ALTERNATIVES);
      }
      for (const plainAlt of expanded) {
        const children = childOf(plainAlt, token, parentIsArray);
        if (children.length > 0) next.push(children);
      }
    }
    if (next.length === 0) return undefined;
    // Duplicates (the same subschema reached through several branches) are given once.
    const seen = new Set<string>();
    current = next.filter((alt) => {
      const key = JSON.stringify(alt);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    node = isRecord(node) || Array.isArray(node) ? (node as Record<string, unknown>)[token] : undefined;
  }
  const single = (alt: Json[]): Json => (alt.length === 1 ? alt[0]! : { allOf: alt });
  const fragment = current.length === 1 ? single(current[0]!) : { anyOf: current.map(single) };
  const defs = referencedDefinitions(fragment, root);
  return Object.keys(defs).length === 0 ? fragment : { ...fragment, ...defs };
}

/** The entries of the root's `$defs`/`definitions` that `fragment` reaches, directly or through another entry: no other. */
function referencedDefinitions(fragment: Json, root: Json): Record<string, Json> {
  const kept: Record<string, Json> = {};
  const queue: unknown[] = [fragment];
  while (queue.length > 0) {
    const value = queue.pop();
    if (Array.isArray(value)) queue.push(...value);
    if (!isRecord(value)) continue;
    queue.push(...Object.values(value));
    const match = typeof value.$ref === "string" ? /^#\/(\$defs|definitions)\/([^/]+)/.exec(value.$ref) : null;
    if (!match) continue;
    const [, section, token] = match;
    const name = unescape(token!);
    const source = root[section!];
    if (!isRecord(source) || !(name in source) || (kept[section!] && name in kept[section!]!)) continue;
    (kept[section!] ??= {})[name] = source[name];
    queue.push(source[name]);
  }
  return kept;
}
