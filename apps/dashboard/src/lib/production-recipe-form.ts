// Form state of a Production Recipe version (issue #143) and its conversion
// to the arguments of `production_recipes.create` / `saveVersion`.

export type RecipeVersionContent = {
  prompt?: string;
  instructions: string;
  constraints: string[];
};

export type RecipeDraft = { prompt: string; instructions: string; constraints: string };

const lines = (text: string): string[] => text.split("\n").map((l) => l.trim()).filter((l) => l !== "");

export const emptyDraft = (): RecipeDraft => ({ prompt: "", instructions: "", constraints: "" });

export function draftFromVersion(version: RecipeVersionContent): RecipeDraft {
  return {
    prompt: version.prompt ?? "",
    instructions: version.instructions,
    constraints: version.constraints.join("\n"),
  };
}

/** Server arguments of a draft; blank prompt and blank default are omitted. */
export function contentFromDraft(draft: RecipeDraft): RecipeVersionContent {
  const prompt = draft.prompt.trim();
  return {
    ...(prompt ? { prompt } : {}),
    instructions: draft.instructions.trim(),
    constraints: lines(draft.constraints),
  };
}

/** A Mission type a recipe can be written for (`production_recipes.listTargets`). */
export type RecipeTarget = { templateId: string; templateName: string; missionType: string; label: string };

/** The confirmation before deleting a recipe: what goes with it (its Planned Contents not produced yet) and what stays. */
/** What deleting a recipe does to its Planned Contents (`production_recipes.deletionImpact`). */
export type RecipeDeletionImpact = { draftContents: number; unstartedContents: number };

export function recipeDeletionMessage(impact: RecipeDeletionImpact, options: { bundled?: boolean } = {}): string {
  const { draftContents: drafts, unstartedContents: unstarted } = impact;
  const draft = drafts === 0
    ? ""
    : ` ${drafts} proposed ${drafts === 1 ? "content" : "contents"} of a draft Content Plan will also be deleted.`;
  // Approved contents are cycle history (ADR-108): kept, but they cannot run without their recipe.
  const approved = unstarted === 0
    ? ""
    : ` ${unstarted} approved planned ${unstarted === 1 ? "content not started yet is" : "contents not started yet are"} kept but can no longer be produced: ${unstarted === 1 ? "it" : "they"} will count as ${unstarted === 1 ? "an Unmet target" : "Unmet targets"} of ${unstarted === 1 ? "its" : "their"} cycle.`;
  // A deleted Bundled Recipe is never provisioned again (ADR-105).
  const bundled = options.bundled ? " It will not be recreated automatically, even if its Agent is updated or added again." : "";
  return `Permanently delete this Production Recipe and its versions?${draft}${approved}${bundled} Missions already created with it, their Publications and their performance are kept.`;
}

export const recipeTargetLabel = (t: RecipeTarget): string => `${t.templateName} · ${t.label}`;
