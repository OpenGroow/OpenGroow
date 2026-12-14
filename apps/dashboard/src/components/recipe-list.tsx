"use client";

import * as React from "react";
import Link from "next/link";
import { useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import { BookOpen, ChevronRight, Layers } from "lucide-react";
import { SearchField } from "@/components/opengroow/filter-bar";
import { Badge } from "@/components/ui/badge";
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

/**
 * The inside of a square recipe card, the same on the Recipes page and in Create Mission: the cover fills it, the name
 * and description sit at its foot. The card carries `group/tile`: hovered or focused, the whole text is shown.
 */
export function RecipeCardFace({ recipeId, imageUrl, name, description, children }: { recipeId: string; imageUrl?: string; name: string; description?: string; children?: React.ReactNode }) {
  const whole = "group-hover/tile:whitespace-normal group-focus-within/tile:whitespace-normal";
  return (
    <>
      <RecipeCover recipeId={recipeId} imageUrl={imageUrl} className="size-full" />
      <span className="absolute inset-x-0 bottom-0 grid max-h-full justify-items-start overflow-y-auto bg-gradient-to-t from-background via-background/85 to-transparent px-3 pt-8 pb-2 group-hover/tile:via-background/95 group-hover/tile:to-background/80">
        <span data-testid="recipe-name" className={cn("w-full truncate text-sm font-semibold text-foreground", whole)}>{name}</span>
        {description ? <span className={cn("w-full truncate text-xs text-muted-foreground", whole)}>{description}</span> : null}
        {children}
      </span>
    </>
  );
}

/** Origin badge used on the recipe detail page. Recipe cards omit badges for a cleaner gallery. */
export function RecipeOriginBadge({ recipe }: { recipe: { origin?: RecipeOrigin } }) {
  return <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs font-semibold text-foreground">{recipeOriginLabel(recipe.origin)}</span>;
}

/** `incompatible`: no installed Agent offers the recipe's Mission type, so it cannot be used (it is kept, ADR-091). */
function RecipeCard({ recipe, instanceId, incompatible }: { recipe: RecipeRow; instanceId: string; incompatible: boolean }) {
  const href = `/projects/${encodeURIComponent(instanceId)}/recipes/${encodeURIComponent(recipe._id)}`;
  return (
    <li className="min-w-0">
      <Link href={href} className="group/tile block rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <Card className="relative aspect-square overflow-hidden p-0">
          <RecipeCardFace recipeId={recipe._id} imageUrl={recipe.imageUrl} name={recipe.name} description={recipe.description}>
            {incompatible ? <Badge variant="outline" size="xs" className="w-fit">No compatible Agent</Badge> : null}
          </RecipeCardFace>
        </Card>
      </Link>
    </li>
  );
}

const FIRST_RECIPES = 6;

function AgentFilter({ label, count, selected, onSelect, icon }: { label: string; count: number; selected: boolean; onSelect: () => void; icon: React.ReactNode }) {
  return (
    <li className="shrink-0">
      <button
        type="button"
        aria-pressed={selected}
        onClick={onSelect}
        className={cn(
          "flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-base text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          selected && "bg-muted font-semibold text-foreground",
        )}
      >
        {icon}
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span className="tabular-nums">{count}</span>
      </button>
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
  // The Agent picked in the sidebar; null shows every Agent's first recipes.
  const [agent, setAgent] = React.useState<string | null>(null);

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
  // An Agent whose recipes the filters hide falls back to every Agent.
  const selected = families.find((family) => family.templateId === agent) ?? null;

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
        <div className="grid gap-6 lg:grid-cols-[18rem_minmax(0,1fr)]">
          <nav aria-label="Agents" className="lg:sticky lg:top-4 lg:self-start">
            <ul className="m-0 flex list-none gap-1 overflow-x-auto p-0 lg:grid lg:overflow-visible">
              <AgentFilter label="All recipes" count={visible.length} selected={selected === null} onSelect={() => setAgent(null)} icon={<Layers aria-hidden="true" className="size-9 p-1.5 text-muted-foreground" />} />
              {families.map((family) => (
                <AgentFilter
                  key={family.templateId}
                  label={family.name}
                  count={family.recipes.length}
                  selected={selected?.templateId === family.templateId}
                  onSelect={() => setAgent(family.templateId)}
                  icon={<AgentImage src={agentImages?.[family.templateId]} name={family.name} className="size-9 rounded-lg text-xs sm:size-9 sm:rounded-lg" />}
                />
              ))}
            </ul>
          </nav>
          <div className="grid min-w-0 content-start gap-8">
            {(selected ? [selected] : families).map((family) => {
              const shown = selected ? family.recipes : family.recipes.slice(0, FIRST_RECIPES);
              return (
                <section key={family.templateId} aria-label={`Recipes for ${family.name}`} className="grid min-w-0 gap-3">
                  <header className="flex items-center justify-between gap-3">
                    <h3 className="m-0 flex min-w-0 items-baseline gap-2 text-lg font-semibold text-foreground">
                      <span className="truncate">{family.name}</span>
                      <span className="shrink-0 text-sm font-normal tabular-nums text-muted-foreground">{family.recipes.length} {family.recipes.length === 1 ? "recipe" : "recipes"}</span>
                    </h3>
                    {!selected && family.recipes.length > FIRST_RECIPES ? (
                      <Button type="button" variant="ghost" size="sm" onClick={() => setAgent(family.templateId)}>
                        View all
                        <ChevronRight className="size-4" />
                      </Button>
                    ) : null}
                  </header>
                  <ul className="m-0 grid list-none grid-cols-2 gap-3 p-0 sm:grid-cols-[repeat(auto-fill,11rem)]">
                    {shown.map((recipe) => (
                      <RecipeCard key={recipe._id} recipe={recipe} instanceId={instanceId} incompatible={targets !== undefined && targetOf(recipe) === undefined} />
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
