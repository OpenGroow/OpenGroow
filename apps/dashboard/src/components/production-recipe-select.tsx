"use client";

import { useState } from "react";
import { useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { NativeSelect } from "@/components/ui/native-select";
import { Card } from "@/components/ui/card";
import { RadioCard, RadioCardMark, RadioGroup } from "@/components/ui/radio-group";
import { RecipeCardFace } from "@/src/components/recipe-list";
import { StatusBadge } from "@/components/opengroow/status-badge";
import { IssueList, type Issue } from "@/src/components/recipe-technical-editor";

type RecipeId = Id<"productionRecipes">;
type OfferedRecipe = { _id: RecipeId; name: string; latestVersion?: number; selectable?: boolean; description?: string; imageUrl?: string };

/** A recipe listed by the server but not selectable: its latest version lacks a current validation. */
const isSelectable = (r: OfferedRecipe): boolean => r.selectable !== false;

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
  // Only selectable recipes can be chosen; the others are reported beside the choice, with their reason.
  const selectableRecipes = offeredRecipes?.filter(isSelectable);
  const unavailableRecipes = offeredRecipes?.filter((r) => !isSelectable(r)) ?? [];
  const chosenRecipeId: RecipeId | "" = !isCreative
    ? ""
    : selectableRecipes?.some((r) => r._id === recipeId)
      ? recipeId
      : "";
  return { offeredRecipes: selectableRecipes, unavailableRecipes, chosenRecipeId, setRecipeId, recipeMissing: isCreative && chosenRecipeId === "" };
}

/** The recipe field of a create form: a select to choose from, or the reason none can be chosen. */
export function RecipeField(props: {
  instanceId: string;
  recipes: readonly OfferedRecipe[] | undefined;
  value: RecipeId | "";
  onChange: (id: RecipeId) => void;
  testId?: string;
  /** Recipes written for this Mission type that cannot be chosen, listed with the reason. */
  unavailable?: readonly OfferedRecipe[];
}) {
  const { recipes, value, onChange, testId, unavailable = [] } = props;
  if (!recipes) return null;
  if (recipes.length === 0) {
    return (
      <div className="grid gap-3">
        <Card className="px-4 py-3 text-muted-foreground">
          This Mission type needs a Production Recipe and none is available. Update the Template or create a recipe first.
        </Card>
        <UnavailableRecipes instanceId={props.instanceId} recipes={unavailable} />
      </div>
    );
  }
  return (
    <div className="grid gap-3">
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
      <UnavailableRecipes instanceId={props.instanceId} recipes={unavailable} />
    </div>
  );
}

/** The recipe choice of Create Mission: one card per selectable recipe, or the reason none can be chosen. */
export function RecipeCards(props: {
  instanceId: string;
  recipes: readonly OfferedRecipe[] | undefined;
  unavailable: readonly OfferedRecipe[];
  value: RecipeId | "";
  onChange: (id: RecipeId) => void;
  title: React.ReactNode;
}) {
  const { recipes, value, onChange, unavailable, title } = props;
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
        <UnavailableRecipes instanceId={props.instanceId} recipes={unavailable} />
      </div>
    </section>
  );
}

/** The recipes that cannot be chosen, and why: their latest validation issues. */
function UnavailableRecipes({ instanceId, recipes }: { instanceId: string; recipes: readonly OfferedRecipe[] }) {
  if (recipes.length === 0) return null;
  return (
    <ul data-testid="unavailable-recipes" aria-label="Recipes that cannot be chosen" className="m-0 grid list-none gap-2 p-0 text-sm">
      {recipes.map((r) => (
        <li key={r._id} className="grid gap-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-foreground">{r.name}</span>
            <StatusBadge tone="warning" label="Needs validation" />
          </span>
          <RecipeIssues instanceId={instanceId} recipeId={r._id} />
        </li>
      ))}
    </ul>
  );
}

/** The latest validation issues of a recipe. */
function RecipeIssues({ instanceId, recipeId }: { instanceId: string; recipeId: RecipeId }) {
  const recipe = useQuery(api.production_recipes.get, { instanceId, recipeId }) as { latest: { validation?: { issues?: Issue[] } | null } | null } | null | undefined;
  return <IssueList issues={recipe?.latest?.validation?.issues ?? []} />;
}
