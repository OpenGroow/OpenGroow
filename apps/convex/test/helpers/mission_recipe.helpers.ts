import type { MutationCtx } from "../../_generated/server";
import { insertCustomRecipe } from "./starting_recipe.helpers";

type Runner = { run: <T>(fn: (ctx: MutationCtx) => Promise<T>) => Promise<T> };

/**
 * A Custom Production Recipe for a creative Mission type of an installed Template, in the explicit form
 * `missions.create` requires (ADR-091). For tests whose subject is not the recipe.
 */
export async function recipeFor(as: unknown, instanceId: string, templateId: string, missionType: string) {
  const recipeId = await (as as Runner).run((ctx) =>
    insertCustomRecipe(ctx, instanceId, { templateId, missionType, name: "Plain", instructions: "Follow the Mission Brief." }),
  );
  return { recipeId } as never;
}
