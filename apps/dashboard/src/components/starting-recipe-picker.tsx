"use client";

import { useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import { NativeSelect } from "@/components/ui/native-select";

type RecipeChoice = { _id: string; name: string; origin: string; latestVersion: number };

/** The recipe to adapt, among the Project's recipes that have a version (Bundled or Custom). */
export function StartingRecipePicker({ instanceId, value, onChange }: { instanceId: string; value: string; onChange: (id: string) => void }) {
  const recipes = useQuery(api.production_recipes.list, { instanceId }) as RecipeChoice[] | undefined;
  const choices = (recipes ?? []).filter((recipe) => recipe.latestVersion > 0);
  return (
    <NativeSelect id="generation-starting-recipe" aria-label="Starting Recipe" value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">{recipes === undefined ? "Loading…" : "Choose a recipe"}</option>
      {choices.map((recipe) => (
        <option key={recipe._id} value={recipe._id}>
          {recipe.origin === "bundled" ? `${recipe.name} (Bundled)` : recipe.name}
        </option>
      ))}
    </NativeSelect>
  );
}
