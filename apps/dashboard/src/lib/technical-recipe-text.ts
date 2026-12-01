// A Technical Recipe is stored and returned by Convex as JSON text (ADR-094): its native keys (`_meta`, `$ref`) are not
// ours to choose. The Dashboard shows it indented and sends it back as text.

/** The stored text, indented for reading or editing; the text itself when it is not valid JSON. */
export function prettyTechnicalRecipe(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}
