/**
 * The keys of a Technical Recipe that Convex cannot store (ADR-094). Pure.
 *
 * A Technical Recipe is the tool arguments of one production MCP call and is stored as a native Convex object. Convex
 * refuses a field name (an object key or a record key) that is empty, starts with `$` or `_`, is longer than 1024
 * characters or holds a character outside printable ASCII (0x20-0x7E). That is a KNOWN MVP LIMITATION of OpenGroow's
 * storage, not a limitation of the MCP standard. It is refused here, early, with a JSON Pointer to the key, so the same
 * message comes out of `pnpm template:validate`, the hub CLI, the install, the dashboard editor and the Convex actions
 * that persist a recipe, before any Convex function would reject the object with a less useful error.
 */

const MAX_KEY_LENGTH = 1024;

export type UnstorableKey = { pointer: string; key: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Why Convex refuses this field name, or `undefined` when it stores it. */
export function unstorableKeyReason(key: string): string | undefined {
  if (key === "") return "it is empty";
  if (key.length > MAX_KEY_LENGTH) return `it is longer than ${MAX_KEY_LENGTH} characters`;
  if (key.startsWith("$") || key.startsWith("_")) return `it starts with "${key[0]}"`;
  for (let i = 0; i < key.length; i += 1) {
    const code = key.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) return "it holds a character outside printable ASCII";
  }
  return undefined;
}

/** One reference token of a JSON Pointer (RFC 6901): `~` is `~0`, `/` is `~1`. */
const escapeToken = (token: string) => token.replace(/~/g, "~0").replace(/\//g, "~1");

/** The first key (document order, depth first) of `value` that Convex cannot store, with its JSON Pointer. */
export function findUnstorableKey(value: unknown, pointer = ""): UnstorableKey | undefined {
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const found = findUnstorableKey(value[index], `${pointer}/${index}`);
      if (found) return found;
    }
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  for (const [key, child] of Object.entries(value)) {
    const at = `${pointer}/${escapeToken(key)}`;
    if (unstorableKeyReason(key) !== undefined) return { pointer: at, key };
    const found = findUnstorableKey(child, at);
    if (found) return found;
  }
  return undefined;
}

/** The explicit refusal for a Technical Recipe holding a key Convex cannot store, or `undefined`. */
export function technicalRecipeKeyProblem(recipe: unknown, field = "technicalRecipe"): string | undefined {
  const found = findUnstorableKey(recipe);
  if (!found) return undefined;
  return `${field} ${found.pointer}: key ${JSON.stringify(found.key)} cannot be stored by Convex (MVP limitation: a key must not be empty, start with "$" or "_", or hold a character outside printable ASCII)`;
}
