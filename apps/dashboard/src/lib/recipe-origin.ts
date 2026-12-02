import type { RecipeOrigin } from "@convex/recipe_origin";
import { LEGACY_VIDEO_MIGRATION_REASON, MIGRATED_TO_GENERIC_VIDEO, RECIPE_UNAVAILABLE, RECIPE_WITHDRAWN } from "@convex/schedule_reasons";

// How the Dashboard names where a Production Recipe comes from and why a Schedule was paused (ADR-093).

export type { RecipeOrigin };

/** The user-facing origin of a recipe; an absent origin is Custom. */
export function recipeOriginLabel(origin: RecipeOrigin | undefined): string {
  return origin === "bundled" ? "Bundled" : origin === "provided" ? "Provided" : "Custom";
}

/** Bundled and Provided Recipes come from elsewhere: read-only, duplicated into a Custom Recipe to be changed. */
export const isReadOnlyRecipe = (origin: RecipeOrigin | undefined): boolean => origin === "bundled" || origin === "provided";

type PausedReason = typeof RECIPE_WITHDRAWN | typeof RECIPE_UNAVAILABLE | typeof MIGRATED_TO_GENERIC_VIDEO | typeof LEGACY_VIDEO_MIGRATION_REASON;

/** The user-facing reason a Schedule is paused by the system. */
export function pausedReasonLabel(reason: PausedReason): string {
  switch (reason) {
    case RECIPE_WITHDRAWN:
      return "recipe withdrawn from the catalogue";
    case RECIPE_UNAVAILABLE:
      return "recipe unavailable";
    case LEGACY_VIDEO_MIGRATION_REASON:
    case MIGRATED_TO_GENERIC_VIDEO:
      return "moved to the Video Agent";
  }
}
