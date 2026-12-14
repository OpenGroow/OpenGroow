// What the schema check of a Recipe reports, shared by the Node actions that run it and by their callers (ADR-110).

export type RecipeIssue = { path: string; problem: string };

export type SaveRefusal =
  | { ok: false; kind: "rejected"; message: string; issues: RecipeIssue[] }
  /** The schema is not known or cannot be read: nothing is concluded about the Recipe. */
  | { ok: false; kind: "unavailable" | "error"; message: string };
