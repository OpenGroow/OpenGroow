"use client";

import * as React from "react";
import Link from "next/link";
import { useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import { BookOpen } from "lucide-react";
import { SearchField } from "@/components/opengroow/filter-bar";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { NativeSelect } from "@/components/ui/native-select";
import { AgentImage } from "@/src/components/agent-image";
import type { RecipeTarget } from "@/src/lib/production-recipe-form";
import { recipeOriginLabel, type RecipeOrigin } from "@/src/lib/recipe-origin";

// The Project's Production Recipes as a gallery, on the Recipes page (issue #143, ADR-088).

type RecipeRow = {
  _id: string;
  createdAt: number;
  templateId: string;
  missionType: string;
  name: string;
  description: string;
  /** Bundled Recipes are read-only. */
  origin?: RecipeOrigin;
  /** The Bundled Recipe's Presentation image (ADR-096). */
  imageUrl?: string;
};
type RecipeStats = { recipeId: string; publications: number };
type Sort = "recent" | "name" | "posts";

/** A stable hue per recipe, so the default covers differ from one card to the next. */
const hueOf = (id: string): number => [...id].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) % 360, 7);

/** The recipe's image; without one (or when it cannot load), a default cover (a gradient and a book). */
export function RecipeCover({ recipeId, imageUrl, className }: { recipeId: string; imageUrl?: string; className?: string }) {
  const [failed, setFailed] = React.useState<string | null>(null);
  if (imageUrl && failed !== imageUrl) {
    return <img data-testid="recipe-image" src={imageUrl} alt="" onError={() => setFailed(imageUrl)} className={cn("object-cover", className)} />;
  }
  const hue = hueOf(recipeId);
  return (
    <div
      data-testid="recipe-cover"
      aria-hidden="true"
      className={`flex items-center justify-center overflow-hidden text-white/80 ${className ?? ""}`}
      style={{ backgroundImage: `linear-gradient(145deg, hsl(${hue} 55% 38%), hsl(${(hue + 50) % 360} 60% 22%))` }}
    >
      <BookOpen className="size-10" />
    </div>
  );
}

/** Origin badge used on the recipe detail page. Recipe cards omit badges for a cleaner gallery. */
export function RecipeOriginBadge({ recipe }: { recipe: { origin?: RecipeOrigin } }) {
  return <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs font-semibold text-foreground">{recipeOriginLabel(recipe.origin)}</span>;
}

function RecipeCard({ recipe, instanceId }: { recipe: RecipeRow; instanceId: string }) {
  const href = `/projects/${encodeURIComponent(instanceId)}/recipes/${encodeURIComponent(recipe._id)}`;
  return (
    <li className="w-52 min-w-0 max-w-full">
      <Card className="relative flex h-full min-w-0 flex-col overflow-hidden p-0 transition-colors hover:bg-surface-raised has-[a:focus-visible]:ring-2 has-[a:focus-visible]:ring-ring">
        <RecipeCover recipeId={recipe._id} imageUrl={recipe.imageUrl} className="aspect-square w-full shrink-0 rounded-none" />
        <div className="grid min-w-0 flex-1 content-start gap-2 p-3">
          <div className="flex min-w-0 items-start gap-2">
            <Link href={href} className="min-w-0 flex-1 truncate text-lg font-semibold text-foreground outline-none after:absolute after:inset-0 after:content-['']">
              {recipe.name}
            </Link>
          </div>
          <p className="m-0 line-clamp-2 text-sm text-muted-foreground">{recipe.description}</p>
        </div>
      </Card>
    </li>
  );
}

export function RecipeList({ instanceId }: { instanceId: string }) {
  const recipes = useQuery(api.production_recipes.list, { instanceId }) as RecipeRow[] | undefined;
  const targets = useQuery(api.production_recipes.listTargets, { instanceId }) as RecipeTarget[] | undefined;
  // Published posts per recipe over the last year, from the Analytics read; absent until it arrives.
  const agentImages = useQuery(api.template_images.agentImages, { projectId: instanceId }) as Record<string, string> | undefined;
  const summary = useQuery(api.analytics_summary.summaryForProject, { instanceId, days: 365, groupBy: "recipe" }) as { recipes?: RecipeStats[] } | null | undefined;
  const [search, setSearch] = React.useState("");
  const [type, setType] = React.useState("all");
  const [sort, setSort] = React.useState<Sort>("recent");
  const [expandedFamilies, setExpandedFamilies] = React.useState<Set<string>>(() => new Set());

  const targetByKey = React.useMemo(() => new Map((targets ?? []).map((t) => [`${t.templateId}::${t.missionType}`, t])), [targets]);
  const postsById = React.useMemo(() => new Map((summary?.recipes ?? []).map((r) => [r.recipeId, r.publications])), [summary]);
  const typeKey = (recipe: RecipeRow) => `${recipe.templateId}::${recipe.missionType}`;
  const targetOf = (recipe: RecipeRow) => targetByKey.get(typeKey(recipe));
  const postsOf = (recipe: RecipeRow): number | undefined => (summary === undefined ? undefined : (postsById.get(recipe._id) ?? 0));
  const types = [...new Map((recipes ?? []).map((recipe) => [typeKey(recipe), targetOf(recipe)?.label ?? recipe.missionType])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const needle = search.trim().toLowerCase();
  const visible = (recipes ?? [])
    .filter((recipe) => (type === "all" || typeKey(recipe) === type) && (needle === "" || `${recipe.name} ${recipe.description}`.toLowerCase().includes(needle)))
    .sort((a, b) => (sort === "name" ? a.name.localeCompare(b.name) : sort === "posts" ? (postsOf(b) ?? 0) - (postsOf(a) ?? 0) : b.createdAt - a.createdAt));
  const families = [...new Set(visible.map((recipe) => recipe.templateId))]
    .map((templateId) => ({
      templateId,
      name: targetByKey.get(`${templateId}::${visible.find((recipe) => recipe.templateId === templateId)?.missionType}`)?.templateName ?? templateId,
      recipes: visible.filter((recipe) => recipe.templateId === templateId),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return (
    <section aria-label="Production Recipes" className="grid grid-cols-[minmax(0,1fr)] gap-5">
      <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
        <h2 className="m-0 flex items-center gap-3 text-2xl font-bold text-foreground">
          Production Recipes
          {recipes ? <span className="rounded-full bg-muted px-3 py-0.5 text-sm font-semibold tabular-nums text-muted-foreground">{recipes.length}</span> : null}
        </h2>
        <div className="flex flex-col gap-3 sm:flex-row">
          <SearchField value={search} onChange={setSearch} label="Search recipes" placeholder="Search recipes…" className="lg:w-56" />
          <NativeSelect aria-label="Filter by type" className="h-11 sm:w-44" value={type} onChange={(event) => setType(event.target.value)}>
            <option value="all">All types</option>
            {types.map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect aria-label="Sort recipes" className="h-11 sm:w-40" value={sort} onChange={(event) => setSort(event.target.value === "name" ? "name" : event.target.value === "posts" ? "posts" : "recent")}>
            <option value="recent">Recent</option>
            <option value="name">Name</option>
            <option value="posts">Most posts</option>
          </NativeSelect>
        </div>
      </div>
      {recipes === undefined ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : recipes.length === 0 ? (
        <p className="text-sm text-muted-foreground">No recipes yet. Create one, or generate one from an idea.</p>
      ) : visible.length === 0 ? (
        <p className="text-sm text-muted-foreground">No recipe matches these filters.</p>
      ) : (
        // Families flow side by side: a family with few recipes does not take a whole row.
        <div className="flex flex-wrap items-start gap-x-10 gap-y-8">
          {families.map((family) => {
            const expanded = expandedFamilies.has(family.templateId);
            const shown = expanded ? family.recipes : family.recipes.slice(0, 6);
            return (
              <section key={family.templateId} aria-label={`Recipes for ${family.name}`} className="grid min-w-0 max-w-full gap-4">
                <header className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-4">
                    <AgentImage src={agentImages?.[family.templateId]} name={family.name} className="size-20 rounded-2xl text-xl shadow-md sm:size-20 sm:rounded-2xl" />
                    <div className="grid min-w-0 gap-1.5">
                      <h3 className="m-0 truncate text-xl font-bold text-foreground">{family.name}</h3>
                      <span className="w-fit rounded-full bg-muted px-2.5 py-0.5 text-xs font-semibold tabular-nums text-muted-foreground">{family.recipes.length} {family.recipes.length === 1 ? "recipe" : "recipes"}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                    {family.recipes.length > 6 ? (
                      <Button type="button" variant="ghost" size="sm" aria-expanded={expanded} onClick={() => setExpandedFamilies((current) => {
                        const next = new Set(current);
                        if (next.has(family.templateId)) next.delete(family.templateId);
                        else next.add(family.templateId);
                        return next;
                      })}>
                        {expanded ? "Show fewer" : "View all recipes"}
                      </Button>
                    ) : null}
                  </div>
                </header>
                <ul className="m-0 flex list-none flex-wrap gap-3 p-0">
                  {shown.map((recipe) => (
                    <RecipeCard key={recipe._id} recipe={recipe} instanceId={instanceId} />
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      )}
    </section>
  );
}
