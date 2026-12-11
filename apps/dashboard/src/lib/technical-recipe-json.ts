import { technicalRecipeKeyProblem } from "@opengroow/agent-templates/technical-recipe-keys";

// A Technical Recipe (ADR-092) edited as JSON text, in the Recipe Editor and in the review of a Recipe Proposal.

export type TechnicalRecipe = Record<string, unknown>;

/** The text a Technical Recipe is edited as. */
export const technicalRecipeText = (technicalRecipe: TechnicalRecipe | undefined): string => JSON.stringify(technicalRecipe ?? {}, null, 2);

const isObject = (value: unknown): value is TechnicalRecipe => typeof value === "object" && value !== null && !Array.isArray(value);

/** The edited text as a JSON object, or undefined while it is not one (what a changes panel compares). */
export function readTechnicalRecipe(text: string): TechnicalRecipe | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return isObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The edited text as a Technical Recipe to save, or why it cannot be: not JSON, not an object, or a key Convex cannot
 * store (MVP limitation of the storage), refused here before it crosses a Convex call. The schema validation is the server's.
 */
export function parseTechnicalRecipe(text: string): { ok: true; technicalRecipe: TechnicalRecipe } | { ok: false; message: string } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return { ok: false, message: `The Technical Recipe is not valid JSON: ${error instanceof Error ? error.message : "parse error"}` };
  }
  if (!isObject(value)) return { ok: false, message: "The Technical Recipe must be a JSON object." };
  const keyProblem = technicalRecipeKeyProblem(value);
  return keyProblem ? { ok: false, message: keyProblem } : { ok: true, technicalRecipe: value };
}
