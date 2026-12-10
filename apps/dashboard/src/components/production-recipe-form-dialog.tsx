"use client";

import * as React from "react";
import { Braces, CheckCircle2, ChevronDown, ListChecks, ListOrdered, ScrollText, Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { extractConvexErrorMessage } from "@/src/lib/convex-error";
import { contentFromDraft, draftFromVersion, emptyDraft, recipeTargetLabel, type RecipeDraft, type RecipeTarget, type RecipeVersionContent } from "@/src/lib/production-recipe-form";
import { parseTechnicalRecipe, readTechnicalRecipe, technicalRecipeText, type TechnicalRecipe } from "@/src/lib/technical-recipe-json";

// Edit a Production Recipe (an edit saves the next version), or review a Recipe Proposal before creating the recipe
// from it: there is no creation by hand (ADR-104). Server refusals are shown as is.

type Review = {
  subtitle: string;
  aside: React.ReactNode;
  technicalRecipe?: TechnicalRecipe;
  changes?: (current: ReviewedRecipe, technicalUnreadable: boolean) => React.ReactNode;
};

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initial?: RecipeVersionContent;
  /** Replaces the default dialog title. */
  title?: string;
  onSubmit: (fields: { name: string; description: string; templateId: string; missionType: string; technicalRecipe?: TechnicalRecipe } & RecipeVersionContent) => void | Promise<void>;
} & (
  | { mode: "edit" }
  | {
      /**
       * Review of a Recipe Proposal: a wide two-column layout (the form on the left, read-only `aside` insights on the
       * right), opened with the proposal's values, every field editable but the target. `technicalRecipe` opens an
       * editable Technical Recipe (JSON), checked on save and given to `onSubmit`. `changes` renders above the form
       * from its current values, so it follows the user's edits (`technicalUnreadable` while the edited Technical
       * Recipe is not a JSON object).
       */
      mode: "create";
      /** The proposal's values. Its target is its Starting Recipe's, shown, not chosen (ADR-104). */
      prefill: { name: string; description: string; templateId: string; missionType: string };
      /** The Mission types a recipe can be written for: the proposal's target must still be one of them. */
      targets?: RecipeTarget[];
      review: Review;
    }
);

type ReviewedRecipe = { name: string; description: string; technicalRecipe?: TechnicalRecipe } & RecipeVersionContent;

/** A collapsed-by-default section of the production guidelines; its field stays mounted so the form keeps its value. */
export function GuidelineRow({ icon: Icon, label, summary, defaultOpen = false, children }: { icon: React.ComponentType<{ className?: string }>; label: string; summary: string; defaultOpen?: boolean; children: React.ReactNode }) {
  const [open, setOpen] = React.useState(defaultOpen);
  return (
    <div className="border-b border-border last:border-b-0">
      <Button type="button" variant="ghost" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="h-auto w-full justify-start gap-3 rounded-none px-4 py-3 text-sm">
        <Icon className="size-4 text-muted-foreground" />
        <span className="font-medium text-foreground">{label}</span>
        <span className="ml-auto text-muted-foreground">{summary}</span>
        <ChevronDown className={cn("size-4 text-muted-foreground transition-transform", open && "rotate-180")} />
      </Button>
      <div hidden={!open} className="grid gap-2 px-4 pb-4">
        {children}
      </div>
    </div>
  );
}

export function ProductionRecipeFormDialog(props: Props) {
  const { mode, open, onOpenChange, initial, title, onSubmit } = props;
  const prefill = props.mode === "create" ? props.prefill : undefined;
  const review = props.mode === "create" ? props.review : undefined;
  const target = props.mode === "create" ? props.targets?.find((t) => t.templateId === props.prefill.templateId && t.missionType === props.prefill.missionType) : undefined;
  const [name, setName] = React.useState(prefill?.name ?? "");
  const [description, setDescription] = React.useState(prefill?.description ?? "");
  const [draft, setDraft] = React.useState<RecipeDraft>(() => (initial ? draftFromVersion(initial) : emptyDraft()));
  const [technical, setTechnical] = React.useState(() => technicalRecipeText(review?.technicalRecipe));
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const wasOpen = React.useRef(open);

  React.useEffect(() => {
    if (open && !wasOpen.current) {
      setName(prefill?.name ?? "");
      setDescription(prefill?.description ?? "");
      setDraft(initial ? draftFromVersion(initial) : emptyDraft());
      setTechnical(technicalRecipeText(review?.technicalRecipe));
      setError(null);
    }
    wasOpen.current = open;
  }, [open, initial, prefill, review?.technicalRecipe]);

  const set = (patch: Partial<RecipeDraft>) => setDraft((d) => ({ ...d, ...patch }));

  const disabled = submitting || draft.instructions.trim() === "" || (mode === "create" && (name.trim() === "" || description.trim() === "" || !target));

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    const parsed = review?.technicalRecipe ? parseTechnicalRecipe(technical) : undefined;
    if (parsed && !parsed.ok) {
      setError(parsed.message);
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit({
        name: name.trim().replace(/\s+/g, " "), description: description.trim(), templateId: target?.templateId ?? "", missionType: target?.missionType ?? "",
        ...(parsed?.ok ? { technicalRecipe: parsed.technicalRecipe } : {}), ...contentFromDraft(draft),
      });
      onOpenChange(false);
    } catch (submitError: unknown) {
      setError(extractConvexErrorMessage(submitError, "Failed to save the Production Recipe"));
    } finally {
      setSubmitting(false);
    }
  }

  if (review) {
    const steps = draft.instructions.split("\n").filter((l) => l.trim() !== "").length;
    const rules = draft.constraints.split("\n").filter((l) => l.trim() !== "").length;
    const edited = review.technicalRecipe ? readTechnicalRecipe(technical) : undefined;
    const technicalUnreadable = review.technicalRecipe !== undefined && edited === undefined;
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-h-[92vh] w-[min(94vw,64rem)] overflow-x-hidden overflow-y-auto">
          <form className="grid gap-5" noValidate onSubmit={handleSubmit}>
            <DialogHeader className="flex items-center gap-3">
              <span className="flex size-10 items-center justify-center rounded-lg bg-primary/15 text-primary">
                <Sparkles className="size-5" />
              </span>
              <div className="grid gap-0.5">
                <DialogTitle>{title ?? "Review recipe"}</DialogTitle>
                <DialogDescription>{review.subtitle}</DialogDescription>
              </div>
              <Button type="button" variant="ghost" size="icon" aria-label="Close" className="ml-auto" onClick={() => onOpenChange(false)}>
                <X className="size-4" />
              </Button>
            </DialogHeader>
            {review.changes ? <div className="border-t border-border pt-5">{review.changes({ name, description, ...(edited ? { technicalRecipe: edited } : {}), ...contentFromDraft(draft) }, technicalUnreadable)}</div> : null}
            <div className="grid gap-6 border-t border-border pt-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
              <div className="grid min-w-0 content-start gap-5">
                <h3 className="m-0 text-base font-semibold text-foreground">Recipe details</h3>
                <div className="grid gap-2">
                  <Label htmlFor="recipe-name">Name</Label>
                  <Input id="recipe-name" value={name} required onChange={(e) => setName(e.target.value)} />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="recipe-description">Description</Label>
                  <Textarea id="recipe-description" value={description} required rows={3} onChange={(e) => setDescription(e.target.value)} />
                </div>
                <div className="grid gap-2">
                  <span className="text-sm font-medium text-foreground">Mission type</span>
                  <p className="m-0 text-sm text-muted-foreground">{target ? recipeTargetLabel(target) : prefill?.missionType}</p>
                </div>
                <h3 className="m-0 mt-2 text-base font-semibold text-foreground">Production guidelines</h3>
                <div className="rounded-lg border border-border">
                  <GuidelineRow icon={ScrollText} label="Prompt" summary={draft.prompt.trim() ? "Set" : "Optional"}>
                    <Textarea id="recipe-prompt" aria-label="Prompt" value={draft.prompt} rows={4} onChange={(e) => set({ prompt: e.target.value })} />
                    <p className="m-0 text-xs text-muted-foreground">Optional. The text the Production Agent starts from; explain any {"{PLACEHOLDER}"} in the instructions.</p>
                  </GuidelineRow>
                  <GuidelineRow icon={ListOrdered} label="Instructions" summary={`${steps} ${steps === 1 ? "step" : "steps"}`} defaultOpen={draft.instructions.trim() === ""}>
                    <Textarea id="recipe-instructions" aria-label="Instructions" value={draft.instructions} required rows={8} onChange={(e) => set({ instructions: e.target.value })} />
                  </GuidelineRow>
                  <GuidelineRow icon={ListChecks} label="Constraints" summary={`${rules} ${rules === 1 ? "rule" : "rules"}`}>
                    <Textarea id="recipe-constraints" aria-label="Constraints" value={draft.constraints} rows={6} onChange={(e) => set({ constraints: e.target.value })} />
                    <p className="m-0 text-xs text-muted-foreground">One constraint per line.</p>
                  </GuidelineRow>
                  {review.technicalRecipe ? (
                    <GuidelineRow icon={Braces} label="Technical Recipe" summary={technicalUnreadable ? "Invalid JSON" : "JSON"}>
                      <Textarea id="recipe-technical" aria-label="Technical Recipe" className="font-mono text-xs" value={technical} rows={14} spellCheck={false} onChange={(e) => setTechnical(e.target.value)} />
                      <p className="m-0 text-xs text-muted-foreground">The production tool’s arguments. Saving validates them against its input schema.</p>
                    </GuidelineRow>
                  ) : null}
                </div>
              </div>
              <aside className="min-w-0 content-start rounded-xl bg-background/60 p-4">{review.aside}</aside>
            </div>
            {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
            <div className="flex items-center gap-3 border-t border-border pt-4">
              {target ? (
                <span className="flex items-center gap-2 text-sm text-muted-foreground">
                  <CheckCircle2 className="size-4 text-status-success" /> Production target validated
                </span>
              ) : null}
              <DialogFooter className="ml-auto">
                <Button type="button" variant="outline" disabled={submitting} onClick={() => onOpenChange(false)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={disabled}>
                  Create recipe
                </Button>
              </DialogFooter>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{title ?? "Edit Production Recipe"}</DialogTitle>
          <DialogDescription>Saving appends a new version. Earlier versions are never changed.</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={handleSubmit}>
          <div className="grid gap-2">
            <Label htmlFor="recipe-prompt">Prompt</Label>
            <Textarea id="recipe-prompt" value={draft.prompt} rows={4} onChange={(e) => set({ prompt: e.target.value })} />
            <p className="m-0 text-xs text-muted-foreground">Optional. The text the Production Agent starts from; explain any {"{PLACEHOLDER}"} in the instructions.</p>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="recipe-instructions">Instructions</Label>
            <Textarea id="recipe-instructions" value={draft.instructions} required rows={4} onChange={(e) => set({ instructions: e.target.value })} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="recipe-constraints">Constraints</Label>
            <Textarea id="recipe-constraints" value={draft.constraints} rows={3} onChange={(e) => set({ constraints: e.target.value })} />
            <p className="m-0 text-xs text-muted-foreground">One constraint per line.</p>
          </div>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={submitting} onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={disabled}>
              Save new version
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
