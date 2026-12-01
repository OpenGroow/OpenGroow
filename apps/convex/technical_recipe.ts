import { canonicalJson } from "./mcp_tools_list.js";

// A Technical Recipe is the tool arguments of one production MCP call (ADR-094): its fixed values are native, and their
// keys (`_meta`, `$ref`, ...) are not ours to choose, while Convex refuses a stored or transported field name that
// starts with `$` or `_`. So a Technical Recipe crosses Convex (stored, passed to a function, returned by a query) as
// JSON text, exactly like the tool schemas: serialised where it enters Convex, parsed where it is read.

/** The stored text of a Technical Recipe: canonical JSON (sorted keys), so equal recipes give equal text. */
export const serializeTechnicalRecipe = (recipe: Record<string, unknown>): string => canonicalJson(recipe);

/**
 * A stored Technical Recipe: the canonical text (current), or the object rows written before the text form hold
 * (legacy, 2026-12). A legacy object never has a `$`/`_`-prefixed key (Convex refused them), so reading it is safe.
 */
export type StoredTechnicalRecipe = string | Record<string, unknown>;

/** The Technical Recipe a stored text, or a legacy stored object, holds. Throws when it is not a JSON object. */
export function parseTechnicalRecipe(stored: StoredTechnicalRecipe): Record<string, unknown> {
  if (typeof stored !== "string") {
    if (typeof stored !== "object" || stored === null || Array.isArray(stored)) throw new Error("The Technical Recipe must be a JSON object");
    return stored;
  }
  const text = stored;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("The Technical Recipe must be a JSON object: the text is not valid JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("The Technical Recipe must be a JSON object");
  return parsed as Record<string, unknown>;
}

/** The same recipe in its canonical stored text, whatever its stored form. Throws when it is not a JSON object. */
export const canonicalTechnicalRecipe = (stored: StoredTechnicalRecipe): string => serializeTechnicalRecipe(parseTechnicalRecipe(stored));

/** The text a new write stores or a query returns: a text is kept as it is, a legacy object is serialised. */
export const technicalRecipeText = (stored: StoredTechnicalRecipe): string => (typeof stored === "string" ? stored : serializeTechnicalRecipe(stored));
