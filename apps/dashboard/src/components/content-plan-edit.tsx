"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { extractConvexErrorMessage } from "@/src/lib/convex-error";

// The edit form of one proposal of a draft Content Plan (ADR-086): title, brief, day of the cycle (ADR-108), time,
// another Recipe of the same Mission type, fewer Publish targets. The server revalidates every edit;
// its refusal is shown as is.

export type EditableContent = {
  _id: string;
  title: string;
  brief: string;
  cycleDay: number;
  plannedTime: string;
  recipe: { id: string; name: string } | null;
  publishTargets: Array<{ target: string }>;
};

type Changes = { title?: string; brief?: string; cycleDay?: number; plannedTime?: string; recipeId?: Id<"productionRecipes">; publishTargets?: string[] };

const messageOf = (caught: unknown) => extractConvexErrorMessage(caught, "The change was refused.");

/** The edit form of one proposal, opened from its actions menu; it closes once the server accepts the changes. */
export function ContentEditForm({ content, durationDays, onClose }: { content: EditableContent; durationDays: number; onClose: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const update = useMutation(api.content_plan_edit.update);
  const contentId = content._id as Id<"plannedContents">;
  const alert = error ? <p role="alert" className="m-0 text-sm text-destructive">{error}</p> : null;
  return (
    <EditForm
      content={content}
      durationDays={durationDays}
      alert={alert}
      onCancel={onClose}
      onSave={async (changes) => {
        if (Object.keys(changes).length === 0) return onClose();
        setError(null);
        try {
          await update({ contentId, ...changes });
          onClose();
        } catch (caught) {
          setError(messageOf(caught));
        }
      }}
    />
  );
}

function EditForm({ content, durationDays, alert, onCancel, onSave }: {
  content: EditableContent;
  durationDays: number;
  alert: React.ReactNode;
  onCancel: () => void;
  onSave: (changes: Changes) => Promise<void>;
}) {
  const contentId = content._id as Id<"plannedContents">;
  const recipes = useQuery(api.content_plan_edit.recipeOptions, { contentId }) as Array<{ id: string; name: string }> | undefined;
  const [title, setTitle] = useState(content.title);
  const [brief, setBrief] = useState(content.brief);
  const [cycleDay, setCycleDay] = useState(String(content.cycleDay));
  const [plannedTime, setPlannedTime] = useState(content.plannedTime);
  const [recipeId, setRecipeId] = useState(content.recipe?.id ?? "");
  const [kept, setKept] = useState(() => content.publishTargets.map((entry) => entry.target));

  const save = () => {
    const changes: Changes = {};
    if (title !== content.title) changes.title = title;
    if (brief !== content.brief) changes.brief = brief;
    if (Number(cycleDay) !== content.cycleDay) changes.cycleDay = Number(cycleDay);
    if (plannedTime !== content.plannedTime) changes.plannedTime = plannedTime;
    if (recipeId !== (content.recipe?.id ?? "")) changes.recipeId = recipeId as Id<"productionRecipes">;
    if (kept.length !== content.publishTargets.length) changes.publishTargets = kept;
    void onSave(changes);
  };

  return (
    <form noValidate className="grid gap-3" onSubmit={(event) => { event.preventDefault(); save(); }}>
      <Input aria-label="Title" value={title} onChange={(event) => setTitle(event.target.value)} />
      <Textarea aria-label="Brief" value={brief} onChange={(event) => setBrief(event.target.value)} />
      <Input
        aria-label="Day of the cycle" type="number" step={1} value={cycleDay} min={1} max={durationDays}
        onChange={(event) => setCycleDay(event.target.value)}
      />
      <Input aria-label="Time" type="time" value={plannedTime} onChange={(event) => setPlannedTime(event.target.value)} />
      <NativeSelect aria-label="Recipe" value={recipeId} onChange={(event) => setRecipeId(event.target.value)}>
        {content.recipe && !(recipes ?? []).some((recipe) => recipe.id === content.recipe!.id) ? <option value={content.recipe.id}>{content.recipe.name}</option> : null}
        {(recipes ?? []).map((recipe) => <option key={recipe.id} value={recipe.id}>{recipe.name}</option>)}
      </NativeSelect>
      <fieldset className="m-0 flex flex-wrap gap-3 border-0 p-0">
        <legend className="text-sm text-muted-foreground">Publish targets (uncheck to remove)</legend>
        {content.publishTargets.map(({ target }) => (
          <label key={target} className="flex items-center gap-2 text-sm">
            <Checkbox
              aria-label={`Keep ${target}`} checked={kept.includes(target)}
              onCheckedChange={(checked) => setKept((current) => (checked ? content.publishTargets.map((entry) => entry.target).filter((name) => name === target || current.includes(name)) : current.filter((name) => name !== target)))}
            />
            {target}
          </label>
        ))}
      </fieldset>
      {alert}
      <div className="flex gap-2">
        <Button type="submit" size="sm">Save</Button>
        <Button type="button" size="sm" variant="outline" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
