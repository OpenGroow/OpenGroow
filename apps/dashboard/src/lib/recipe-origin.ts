import { RECIPE_WITHDRAWN } from "@convex/schedule_reasons";

// How the Dashboard names where a Production Recipe comes from and why a Schedule was paused (ADR-093).

export type RecipeOrigin = "bundled" | "custom" | "provided";

/** The user-facing origin of a recipe; an absent origin is Custom. */
export function recipeOriginLabel(origin: RecipeOrigin | undefined): string {
  return origin === "bundled" ? "Bundled" : origin === "provided" ? "Provided" : "Custom";
}

/** Bundled and Provided Recipes come from elsewhere: read-only, duplicated into a Custom Recipe to be changed. */
export const isReadOnlyRecipe = (origin: RecipeOrigin | undefined): boolean => origin === "bundled" || origin === "provided";

/** The user-facing reason a Schedule is paused by the system. */
export function pausedReasonLabel(reason: string): string {
  return reason === RECIPE_WITHDRAWN ? "recipe withdrawn from the catalogue" : reason;
}

/** What one Refresh changed, in a sentence. */
export function refreshSummary(r: { created: number; versionsAdded: number; withdrawn: number; restored: number; updated: number }): string {
  const parts = [
    r.created > 0 ? `${r.created} added` : null,
    r.versionsAdded > 0 ? `${r.versionsAdded} new ${r.versionsAdded === 1 ? "version" : "versions"}` : null,
    r.updated > 0 ? `${r.updated} updated` : null,
    r.withdrawn > 0 ? `${r.withdrawn} withdrawn` : null,
    r.restored > 0 ? `${r.restored} restored` : null,
  ].filter((p) => p !== null);
  return parts.length === 0 ? "Already up to date." : `Updated: ${parts.join(", ")}.`;
}
