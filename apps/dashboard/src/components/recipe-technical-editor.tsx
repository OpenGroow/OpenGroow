"use client";

import * as React from "react";
import { useAction, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { technicalRecipeKeyProblem } from "@opengroow/agent-templates/technical-recipe-keys";
import { extractConvexErrorMessage } from "@/src/lib/convex-error";
import { RecipeAiModification } from "@/src/components/recipe-ai-modification";

// The Recipe Editor of a recipe whose Mission type is produced through an MCP (ADR-092, #238): the Technical Recipe as
// JSON, the Creative Instructions as text. Saving asks the production server to validate; its issues are shown as it
// reported them. No graphical editor, no form generated from the schema, no preview: OpenGroow stores, validates through
// the MCP and submits.

export type Issue = { path?: string; problem?: string; expected?: string; allowedValues?: unknown[] };

export type EditableVersion = { technicalRecipe?: Record<string, unknown>; instructions: string; constraints: string[] };

type Connection = "checking" | "online" | "offline";

type Props = {
  instanceId: string;
  recipeId: string;
  templateId: string;
  missionType: string;
  initial: EditableVersion | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called with the new version number once the production server accepted the recipe. */
  onSaved: (version: number) => void;
};

const lines = (text: string): string[] => text.split("\n").map((l) => l.trim()).filter((l) => l !== "");

export function IssueList({ issues }: { issues: Issue[] }) {
  if (issues.length === 0) return null;
  return (
    <ul aria-label="Issues" className="m-0 grid list-none gap-1 p-0 text-sm text-destructive">
      {issues.map((issue, i) => (
        <li key={i}>
          {issue.path ? <code className="font-mono">{issue.path}</code> : null}
          {issue.path && issue.problem ? ": " : null}
          {issue.problem}
          {issue.expected ? ` (expected ${issue.expected})` : ""}
          {issue.allowedValues ? ` (allowed: ${issue.allowedValues.map(String).join(", ")})` : ""}
        </li>
      ))}
    </ul>
  );
}

export function TechnicalRecipeEditorDialog({ instanceId, recipeId, templateId, missionType, initial, open, onOpenChange, onSaved }: Props) {
  const saveVersion = useAction(api.recipe_validation_node.saveVersion);
  const refreshSchema = useAction(api.recipe_validation_node.refreshSchema);
  const cached = useQuery(api.recipe_validation.cachedSchema, open ? { instanceId, templateId, missionType } : "skip") as
    | { schemaVersion: string; schema: unknown; fetchedAt: number }
    | null
    | undefined;
  // A recipe written before the Technical Recipe existed copies a Bundled Recipe's, to edit it here (#245).
  const legacy = initial !== undefined && initial.technicalRecipe === undefined;
  const sources = useQuery(api.production_recipes.listBundledTechnicalRecipes, open && legacy ? { instanceId, recipeId: recipeId as Id<"productionRecipes"> } : "skip") as
    | { recipeId: string; name: string; version: number; technicalRecipe: Record<string, unknown> }[]
    | undefined;
  const [source, setSource] = React.useState("");
  const [technical, setTechnical] = React.useState("");
  const [instructions, setInstructions] = React.useState("");
  const [constraints, setConstraints] = React.useState("");
  const [connection, setConnection] = React.useState<Connection>("checking");
  const [submitting, setSubmitting] = React.useState(false);
  const [message, setMessage] = React.useState<string | null>(null);
  const [issues, setIssues] = React.useState<Issue[]>([]);

  // Opening the editor refreshes the Recipe Schema; when the MCP cannot be reached the cache is shown and Save is off.
  React.useEffect(() => {
    if (!open) return;
    setTechnical(JSON.stringify(initial?.technicalRecipe ?? {}, null, 2));
    setInstructions(initial?.instructions ?? "");
    setConstraints((initial?.constraints ?? []).join("\n"));
    setMessage(null);
    setIssues([]);
    setSource("");
    setConnection("checking");
    let current = true;
    refreshSchema({ instanceId, templateId, missionType })
      .then((result) => current && setConnection(result.ok ? "online" : "offline"))
      .catch(() => current && setConnection("offline"));
    return () => {
      current = false;
    };
    // The editor reloads from the version only when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const disabled = submitting || connection !== "online" || instructions.trim() === "";

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    setMessage(null);
    setIssues([]);
    let parsed: unknown;
    try {
      parsed = JSON.parse(technical);
    } catch (e) {
      setMessage(`The Technical Recipe is not valid JSON: ${e instanceof Error ? e.message : "parse error"}`);
      return;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      setMessage("The Technical Recipe must be a JSON object.");
      return;
    }
    // A key Convex cannot store (MVP limitation of the storage) is refused here, before it crosses a Convex call.
    const keyProblem = technicalRecipeKeyProblem(parsed);
    if (keyProblem) {
      setMessage(keyProblem);
      return;
    }
    setSubmitting(true);
    try {
      const result = await saveVersion({
        instanceId,
        recipeId: recipeId as Id<"productionRecipes">,
        technicalRecipe: parsed as Record<string, unknown>,
        instructions: instructions.trim(),
        constraints: lines(constraints),
      });
      if (result.ok) {
        onSaved(result.version);
        onOpenChange(false);
      } else if (result.kind === "rejected") {
        setMessage(`The production server refused the recipe: ${result.message}`);
        setIssues(result.issues);
      } else if (result.kind === "stale") {
        setMessage(`The production server no longer supports this schema version: ${result.message}`);
      } else if (result.kind === "unavailable") {
        setConnection("offline");
        setMessage(`The production server cannot be reached, nothing was saved: ${result.message}`);
      } else {
        setMessage(result.message);
      }
    } catch (error: unknown) {
      setMessage(extractConvexErrorMessage(error, "Failed to save the Production Recipe"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] w-[min(94vw,56rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Edit Production Recipe</DialogTitle>
          <DialogDescription>
            The production server validates the Technical Recipe before a version is saved. Earlier versions are never changed.
          </DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" noValidate onSubmit={handleSubmit}>
          {connection === "offline" ? (
            <p role="status" className="m-0 rounded-lg border border-border bg-surface-raised px-3 py-2 text-sm text-muted-foreground">
              The production server cannot be reached. The last known Recipe Schema is shown for reading
              {cached ? ` (schema version ${cached.schemaVersion})` : ""}; saving is disabled until it answers.
            </p>
          ) : null}
          {legacy ? (
            <div className="grid gap-2">
              <Label htmlFor="recipe-bundled-source">Start from a Bundled Recipe</Label>
              {sources && sources.length > 0 ? (
                <div className="flex gap-2">
                  <select
                    id="recipe-bundled-source"
                    className="h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-sm"
                    value={source}
                    onChange={(e) => setSource(e.target.value)}
                  >
                    <option value="">Choose a Bundled Recipe</option>
                    {sources.map((s) => (
                      <option key={s.recipeId} value={s.recipeId}>{`${s.name} (v${s.version})`}</option>
                    ))}
                  </select>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={source === "" || connection === "offline"}
                    onClick={() => {
                      const chosen = sources.find((s) => s.recipeId === source);
                      if (chosen) setTechnical(JSON.stringify(chosen.technicalRecipe, null, 2));
                    }}
                  >
                    Copy its Technical Recipe
                  </Button>
                </div>
              ) : (
                <p className="m-0 text-xs text-muted-foreground">
                  No Bundled Recipe of this Template and Mission type has a Technical Recipe to copy. Write one below.
                </p>
              )}
            </div>
          ) : null}
          {connection === "offline" ? null : (
            <RecipeAiModification
              instanceId={instanceId}
              recipeId={recipeId}
              onApply={(proposal) => {
                setTechnical(JSON.stringify(proposal.technicalRecipe ?? {}, null, 2));
                setInstructions(proposal.instructions);
                setConstraints(proposal.constraints.join("\n"));
                setMessage(null);
                setIssues([]);
              }}
            />
          )}
          <div className="grid gap-2">
            <Label htmlFor="recipe-technical">Technical Recipe (JSON)</Label>
            <Textarea
              id="recipe-technical"
              className="font-mono text-xs"
              value={technical}
              rows={14}
              spellCheck={false}
              readOnly={connection === "offline"}
              onChange={(e) => setTechnical(e.target.value)}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="recipe-instructions">Creative Instructions</Label>
            <Textarea id="recipe-instructions" value={instructions} rows={5} readOnly={connection === "offline"} onChange={(e) => setInstructions(e.target.value)} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="recipe-constraints">Constraints</Label>
            <Textarea id="recipe-constraints" value={constraints} rows={3} readOnly={connection === "offline"} onChange={(e) => setConstraints(e.target.value)} />
            <p className="m-0 text-xs text-muted-foreground">One constraint per line.</p>
          </div>
          {cached ? (
            <details>
              <summary className="cursor-pointer text-sm text-muted-foreground">{`Recipe Schema (version ${cached.schemaVersion})`}</summary>
              <pre aria-label="Recipe Schema" className="m-0 mt-2 max-h-64 overflow-auto rounded-lg bg-surface-raised p-3 text-xs">
                {JSON.stringify(cached.schema, null, 2)}
              </pre>
            </details>
          ) : null}
          {message ? <p role="alert" className="m-0 text-sm text-destructive">{message}</p> : null}
          <IssueList issues={issues} />
          <DialogFooter>
            <Button type="button" variant="outline" disabled={submitting} onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={disabled}>
              Validate and save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
