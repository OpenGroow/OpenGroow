/**
 * Key codec (ADR-094): lets any JSON value cross a Convex boundary (a stored document, a function argument or result,
 * a scheduled call). Convex refuses a field name that starts with `$` or `_`, is empty, or holds a character outside
 * printable ASCII; a Technical Recipe holds `$generate` / `$recipeRef` markers and a JSON Schema holds `$ref`, `$defs`,
 * `$schema`, so those values cannot be stored as they are. Pure; no dependency.
 *
 * Only keys are renamed, never values, and only the keys that need it: `~` followed by the key with every character
 * outside printable ASCII written `%uXXXX` (one UTF-16 code unit) and `%` written `%25`.
 * A key that already starts with `~` is renamed too, so a renamed key is never mistaken for an original one:
 * `unescapeKeys(escapeKeys(x))` is `x` for any JSON value, and a value with no such key is returned unchanged.
 */

const NEEDS_ESCAPE = /^$|^[$_~]|[^\x20-\x7e]/;

function escapeKey(key: string): string {
  if (!NEEDS_ESCAPE.test(key)) return key;
  return `~${key.replace(/%/g, "%25").replace(/[^\x20-\x7e]/g, (char) => `%u${char.charCodeAt(0).toString(16).padStart(4, "0")}`)}`;
}

function unescapeKey(key: string): string {
  if (!key.startsWith("~")) return key;
  return key.slice(1).replace(/%(25|u[0-9a-f]{4})/g, (_, code: string) => (code === "25" ? "%" : String.fromCharCode(parseInt(code.slice(1), 16))));
}

function mapKeys(value: unknown, rename: (key: string) => string): unknown {
  if (Array.isArray(value)) return value.map((item) => mapKeys(item, rename));
  if (value === null || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    // defineProperty, not assignment: a key such as `__proto__` is data here, never the prototype.
    Object.defineProperty(out, rename(key), { value: mapKeys(child, rename), enumerable: true, writable: true, configurable: true });
  }
  return out;
}

/** The same value with every key Convex would refuse renamed. Apply exactly once, where the value enters a Convex boundary. */
export const escapeKeys = (value: unknown): unknown => mapKeys(value, escapeKey);

/** The exact inverse of `escapeKeys`, applied where the value is interpreted (sent to an MCP, shown, compared). */
export const unescapeKeys = (value: unknown): unknown => mapKeys(value, unescapeKey);
