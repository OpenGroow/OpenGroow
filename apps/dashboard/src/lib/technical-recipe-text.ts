// A Technical Recipe is stored and returned by Convex as JSON text (ADR-094): its native keys (`_meta`, `$ref`) are not
// ours to choose. The Dashboard shows it indented and sends it back as text. Rows written before the text form hold an
// object: both forms are displayed (the server returns the text, but a stale or legacy value never breaks the page).

/** A Technical Recipe as the Dashboard may receive it: the stored text (current) or an object (legacy). */
export type TechnicalRecipeValue = string | Record<string, unknown>;

/** The recipe indented for reading or editing; a text that is not valid JSON is returned as it is. */
export function prettyTechnicalRecipe(value: TechnicalRecipeValue): string {
  if (typeof value !== "string") return JSON.stringify(value, null, 2);
  try {
    return JSON.stringify(JSON.parse(value), null, 2);
  } catch {
    return value;
  }
}
