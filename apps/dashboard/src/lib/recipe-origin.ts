import type { RecipeOrigin } from "@convex/recipe_origin";
import { LEGACY_VIDEO_MIGRATION_REASON, MIGRATED_TO_GENERIC_VIDEO, RECIPE_INCOMPATIBLE, RECIPE_UNAVAILABLE, RECIPE_WITHDRAWN } from "@convex/schedule_reasons";

// How the Dashboard names where a Production Recipe comes from and why a Schedule was paused.

export type { RecipeOrigin };

/** The user-facing origin of a recipe; an absent origin is Custom. */
export function recipeOriginLabel(origin: RecipeOrigin | undefined): string {
  return origin === "bundled" ? "Bundled" : "Custom";
}

/** Duplicate a Bundled Recipe to edit it as a Custom Recipe. */
export const isReadOnlyRecipe = (origin: RecipeOrigin | undefined): boolean => origin === "bundled";

type PausedReason = typeof RECIPE_INCOMPATIBLE | typeof RECIPE_WITHDRAWN | typeof RECIPE_UNAVAILABLE | typeof MIGRATED_TO_GENERIC_VIDEO | typeof LEGACY_VIDEO_MIGRATION_REASON;

/** The user-facing reason a Schedule is paused by the system. */
export function pausedReasonLabel(reason: PausedReason): string {
  switch (reason) {
    case RECIPE_INCOMPATIBLE:
      return RECIPE_INCOMPATIBLE;
    case RECIPE_WITHDRAWN:
    case RECIPE_UNAVAILABLE:
      return "recipe unavailable";
    case LEGACY_VIDEO_MIGRATION_REASON:
    case MIGRATED_TO_GENERIC_VIDEO:
      return "moved to the Video Agent";
  }
}

/**
 * Whether the Schedule can only be resumed with another recipe. One paused for an incompatibility is resumed by
 * the user as soon as the recipe, or the service, is fixed: the next Run checks again.
 */
export const needsAnotherRecipe = (reason: PausedReason | undefined): boolean => reason !== undefined && reason !== RECIPE_INCOMPATIBLE;
