"use client";

import * as React from "react";
import { useMutation } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { extractConvexErrorMessage } from "@/src/lib/convex-error";

// The name and description of a Custom Recipe (issue #395, ADR-104): metadata, not versioned content, so saving them
// writes no Recipe Version.

type Props = {
  instanceId: string;
  recipeId: string;
  initial: { name: string; description: string };
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

export function RecipeDetailsDialog({ instanceId, recipeId, initial, open, onOpenChange }: Props) {
  const update = useMutation(api.production_recipe_details.update);
  const [name, setName] = React.useState(initial.name);
  const [description, setDescription] = React.useState(initial.description);
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const wasOpen = React.useRef(open);

  React.useEffect(() => {
    if (open && !wasOpen.current) {
      setName(initial.name);
      setDescription(initial.description);
      setError(null);
    }
    wasOpen.current = open;
  }, [open, initial.name, initial.description]);

  const disabled = submitting || name.trim() === "";

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    setSubmitting(true);
    setError(null);
    try {
      await update({ instanceId, recipeId: recipeId as Id<"productionRecipes">, name, description });
      onOpenChange(false);
    } catch (submitError: unknown) {
      setError(extractConvexErrorMessage(submitError, "Could not rename the recipe."));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Rename recipe</DialogTitle>
          <DialogDescription>Change its name and description. Its versions, Missions and performance stay as they are.</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={handleSubmit}>
          <div className="grid gap-2">
            <Label htmlFor="recipe-details-name">Name</Label>
            <Input id="recipe-details-name" value={name} required autoFocus onChange={(event) => setName(event.target.value)} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="recipe-details-description">Description</Label>
            <Textarea id="recipe-details-description" value={description} rows={3} onChange={(event) => setDescription(event.target.value)} />
          </div>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={submitting} onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={disabled} loading={submitting}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
