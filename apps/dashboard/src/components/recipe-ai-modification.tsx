"use client";

import * as React from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { generationRefusalMessage } from "@/src/components/recipe-generation";

// "Modify with AI" in the Recipe Editor (ADR-092, #244): the owner describes a change, Recipe Generation returns a
// complete proposal built from the existing recipe, and the editor's fields can be filled with it for review. Nothing is
// saved here: saving is the editor's own "Validate and save", which appends the next Version. A Version is never changed.

export type AiProposal = {
  technicalRecipe?: Record<string, unknown>;
  instructions: string;
  constraints: string[];
  rationale?: string;
  // ADR-104: the recipe the generation started from, and whether it adapts or modifies it.
  startingRecipe?: { recipeId: string; use: "adapt" | "modify" };
};

type Generation = { generationId: string; runId: string; state: "in_progress" | "ready_to_review" | "no_opportunity" | "failed" | "created" | "recipe_deleted"; reason?: string; details?: string; proposal?: unknown };

const proposalOf = (generation: Generation): AiProposal | undefined => {
  const p = generation.proposal as Partial<AiProposal> | undefined;
  return p && typeof p.instructions === "string" ? { ...p, instructions: p.instructions, constraints: p.constraints ?? [] } : undefined;
};

export function RecipeAiModification({ instanceId, recipeId, onApply }: { instanceId: string; recipeId: string; onApply: (proposal: AiProposal) => void }) {
  const start = useMutation(api.recipe_generation.generateRecipe);
  const listed = useQuery(api.recipe_generation_views.listGenerations, { instanceId }) as { generations: Generation[] } | undefined;
  const [request, setRequest] = React.useState("");
  const [started, setStarted] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);
  const [applied, setApplied] = React.useState<string | null>(null);

  // The generation this editor started, else the newest proposal waiting for review that changes this recipe.
  const generations = listed?.generations ?? [];
  const current =
    generations.find((g) => g.generationId === started) ??
    generations.find((g) => {
      const starting = (g.proposal as Pick<AiProposal, "startingRecipe"> | undefined)?.startingRecipe;
      return g.state === "ready_to_review" && starting?.use === "modify" && starting.recipeId === recipeId;
    });
  const proposal = current?.state === "ready_to_review" ? proposalOf(current) : undefined;

  async function handleStart() {
    setError(null);
    setSubmitting(true);
    try {
      const { runId } = (await start({ instanceId, idea: request.trim(), modifyRecipeId: recipeId as Id<"productionRecipes"> })) as { runId: string };
      setStarted(runId);
      setApplied(null);
      setRequest("");
    } catch (e: unknown) {
      setError(generationRefusalMessage(e, "Failed to start the AI modification"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section aria-label="Modify with AI" className="grid gap-2 rounded-lg border border-border bg-surface-raised p-3">
      <Label htmlFor="recipe-ai-request" className="flex items-center gap-2">
        <Sparkles className="size-4 text-primary" /> Modify with AI
      </Label>
      <Textarea id="recipe-ai-request" value={request} rows={2} placeholder="Describe the change, for example: make the scenes shorter" onChange={(e) => setRequest(e.target.value)} />
      <div className="flex items-center gap-3">
        <Button type="button" variant="outline" disabled={submitting || request.trim() === "" || current?.state === "in_progress"} onClick={handleStart}>
          Propose a change
        </Button>
        <p className="m-0 text-xs text-muted-foreground">The proposal is shown here for review. It is saved only when you press Validate and save, as the next version.</p>
      </div>
      {error ? <p role="alert" className="m-0 text-sm text-destructive">{error}</p> : null}
      {current?.state === "in_progress" ? <p role="status" className="m-0 text-sm text-muted-foreground">The AI is preparing a proposal…</p> : null}
      {current && (current.state === "failed" || current.state === "no_opportunity") ? (
        <p role="status" className="m-0 text-sm text-destructive">{`No proposal: ${current.reason ?? "the generation failed"}${current.details ? ` ${current.details}` : ""}`}</p>
      ) : null}
      {proposal ? (
        <div role="status" className="grid gap-2 text-sm">
          <p className="m-0 text-foreground">A proposal is ready. It changes nothing until you save it.</p>
          {proposal.rationale ? <p className="m-0 whitespace-pre-wrap text-muted-foreground">{proposal.rationale}</p> : null}
          <div>
            <Button
              type="button"
              disabled={applied === current!.runId}
              onClick={() => {
                onApply(proposal);
                setApplied(current!.runId);
              }}
            >
              Load the proposal into the editor
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
