"use client";

import { useState } from "react";
import { useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { NativeSelect } from "@/components/ui/native-select";
import { Card } from "@/components/ui/card";
import { RadioCard, RadioCardMark, RadioGroup } from "@/components/ui/radio-group";
import { RecipeCardFace } from "@/src/components/recipe-list";

type RecipeId = Id<"productionRecipes">;
type OfferedRecipe = { _id: RecipeId; name: string; latestVersion?: number; description?: string; imageUrl?: string };

/**
 * The `<option>`s of a recipe list: a version is shown when the list carries it. A function, not a component:
 * NativeSelect reads its <option> children directly.
 */
export function recipeOptions(recipes: readonly OfferedRecipe[]) {
  return recipes.map((r) => (
    <option key={r._id} value={r._id}>
      {r.name}
      {r.latestVersion !== undefined ? ` (v${r.latestVersion})` : ""}
    </option>
  ));
}

/**
 * The recipe choice of a creative Mission type (ADR-091, ADR-092): the recipes written for the Template and Mission
 * type, with nothing preselected. A choice that no longer belongs to the offered list (the type changed, the recipe
 * was deleted) falls back to no choice, never to another recipe.
 * `chosenRecipeId` is "" while the user still has to choose, which `recipeMissing` reports.
 */
export function useRecipeChoice(args: { instanceId: string; templateId: string; type: string; isCreative: boolean; enabled: boolean }) {
  const { instanceId, templateId, type, isCreative, enabled } = args;
  const [recipeId, setRecipeId] = useState<RecipeId | "">("");
  const offeredRecipes = useQuery(
    api.production_recipes.listForMissionType,
    enabled && isCreative && templateId && type ? { instanceId, templateId, missionType: type } : "skip",
  );
  const chosenRecipeId: RecipeId | "" = isCreative && offeredRecipes?.some((r) => r._id === recipeId) ? recipeId : "";
  return { offeredRecipes, chosenRecipeId, setRecipeId, recipeMissing: isCreative && chosenRecipeId === "" };
}

/** The recipe field of a create form: a select to choose from, or the reason none can be chosen. */
export function RecipeField(props: {
  recipes: readonly OfferedRecipe[] | undefined;
  value: RecipeId | "";
  onChange: (id: RecipeId) => void;
  testId?: string;
}) {
  const { recipes, value, onChange, testId } = props;
  if (!recipes) return null;
  if (recipes.length === 0) {
    return (
      <Card className="px-4 py-3 text-muted-foreground">
        This Mission type needs a Production Recipe and none is available. Update the Template or create a recipe first.
      </Card>
    );
  }
  return (
    <label className="grid gap-1.5">
      <span className="text-sm font-semibold text-muted-foreground">Production Recipe</span>
      <NativeSelect {...(testId ? { "data-testid": testId } : {})} value={value} onChange={(e) => onChange(e.target.value as RecipeId)}>
        {value === "" ? (
          <option value="" disabled>
            Choose a recipe...
          </option>
        ) : null}
        {recipeOptions(recipes)}
      </NativeSelect>
    </label>
  );
}

/** The recipe choice of Create Mission: one card per recipe, or the reason none can be chosen. */
export function RecipeCards(props: {
  recipes: readonly OfferedRecipe[] | undefined;
  value: RecipeId | "";
  onChange: (id: RecipeId) => void;
  title: React.ReactNode;
}) {
  const { recipes, value, onChange, title } = props;
  return (
    <section className="grid gap-3">
      <h3 className="m-0">{title}</h3>
      <div className="grid gap-3 sm:pl-9">
        {!recipes ? (
          <p className="m-0 text-sm text-muted-foreground">Loading recipes…</p>
        ) : recipes.length === 0 ? (
          <Card className="px-4 py-3 text-muted-foreground">
            This Mission type needs a Production Recipe and none is available. Update the Template or create a recipe first.
          </Card>
        ) : (
          <RadioGroup
            aria-label="Production recipe"
            value={value}
            onValueChange={(next) => onChange(next as RecipeId)}
            className="grid-cols-2 sm:grid-cols-[repeat(auto-fill,11rem)]"
          >
            {recipes.map((r) => (
              <RadioCard key={r._id} value={r._id} data-testid={`recipe-card-${r._id}`} className="group/tile aspect-square overflow-hidden">
                <RecipeCardFace recipeId={r._id} imageUrl={r.imageUrl} name={r.name} description={r.description} />
              <RadioCardMark className="absolute top-2 right-2" />
            </RadioCard>
            ))}
          </RadioGroup>
        )}
      </div>
    </section>
  );
}
