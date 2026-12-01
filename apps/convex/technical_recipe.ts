import { canonicalJson } from "./mcp_tools_list.js";

// A Technical Recipe is the tool arguments of one production MCP call (ADR-094): its fixed values are native, and their
// keys (`_meta`, `$ref`, ...) are not ours to choose, while Convex refuses a stored or transported field name that
// starts with `$` or `_`. So a Technical Recipe crosses Convex (stored, passed to a function, returned by a query) as
// JSON text, exactly like the tool schemas: serialised where it enters Convex, parsed where it is read.

/** The stored text of a Technical Recipe: canonical JSON (sorted keys), so equal recipes give equal text. */
export const serializeTechnicalRecipe = (recipe: Record<string, unknown>): string => canonicalJson(recipe);

/** The Technical Recipe a stored or received text holds. Throws when the text is not a JSON object. */
export function parseTechnicalRecipe(text: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("The Technical Recipe must be a JSON object: the text is not valid JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("The Technical Recipe must be a JSON object");
  return parsed as Record<string, unknown>;
}

/** The same recipe in its canonical stored text. Throws when the text is not a JSON object. */
export const canonicalTechnicalRecipe = (text: string): string => serializeTechnicalRecipe(parseTechnicalRecipe(text));
