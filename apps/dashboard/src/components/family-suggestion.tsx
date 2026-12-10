"use client";

import { useState } from "react";
import Link from "next/link";
import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { MAX_FAMILY_SUGGESTION_SOURCES } from "@convex/family_suggestion_limits";
import { ArrowRight, LoaderCircle, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { extractConvexErrorMessage } from "@/src/lib/convex-error";

// Family Suggestion (ADR-103) on the Unclassified Sources page: the Suggest families button and the banner of a
// suggestion running or a Classification Proposal waiting. The review page itself is /library/suggestion.

/** "1 Source", "2 Sources": the counts of the Family Suggestion pages. */
export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

const tooManyMessage = (selected: number, max = MAX_FAMILY_SUGGESTION_SOURCES) =>
  `${selected} Sources are selected, a Family Suggestion reads at most ${max}: unselect some.`;

/** The page's text for a refused start: the server's code picks it, anything else keeps the server's message. */
export function suggestionRefusalMessage(error: unknown): string {
  const data = error instanceof ConvexError ? (error.data as Record<string, unknown> | string | null) : null;
  if (typeof data === "string") return data;
  switch (data?.code) {
    case "agent_busy":
      return "The Source Agent is busy with another Run: try again when it is done.";
    case "too_many_sources":
      return tooManyMessage(Number(data.selected), Number(data.max));
    case "nothing_eligible":
      return "No unclassified Source is ready to classify: wait for the Sources being processed, or select others.";
    case "no_source_agent":
      return "No active Source Agent in this Project can run a Family Suggestion: activate the Source Agent.";
    case "source_agent_outdated":
      return "The Source Agent's Template is too old to run a Family Suggestion: update it to source@1.6.0 or later.";
    case "not_project_source":
      return "A selected Source is no longer a Source of this Project: refresh the page and select again.";
  }
  if (typeof data?.message === "string") return data.message;
  return extractConvexErrorMessage(error, "The Family Suggestion could not start.");
}

/** The Project's Family Suggestion state (`undefined` while loading, `null` when not readable). */
export function useFamilySuggestionStatus(instanceId: string) {
  return useQuery(api.family_suggestion_status.get, { instanceId });
}

/** Where the waiting Classification Proposal is reviewed. */
export const suggestionReviewHref = (instanceId: string) => `/projects/${encodeURIComponent(instanceId)}/library/suggestion`;

/** "Suggest families": the selection when there is one, otherwise the default batch; `onStarted` clears the selection. */
export function SuggestFamiliesButton({ instanceId, selected, onStarted }: { instanceId: string; selected: string[]; onStarted: () => void }) {
  const suggest = useMutation(api.family_suggestion.suggestFamilies);
  const status = useFamilySuggestionStatus(instanceId);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const tooMany = selected.length > MAX_FAMILY_SUGGESTION_SOURCES;
  const running = Boolean(status?.running);

  const start = async () => {
    setPending(true);
    setError(null);
    setNotice(null);
    try {
      const args = selected.length > 0 ? { instanceId, sourceIds: selected as Id<"sources">[] } : { instanceId };
      const { sourceCount, leftOut } = await suggest(args);
      const left = leftOut > 0 ? ` ${plural(leftOut, "selected Source")} ${leftOut === 1 ? "was" : "were"} left out: still processing, excluded or already classified.` : "";
      setNotice(`Family Suggestion started on ${plural(sourceCount, "Source")}.${left}`);
      onStarted();
    } catch (err) {
      setError(suggestionRefusalMessage(err));
    } finally {
      setPending(false);
    }
  };

  const shownError = tooMany ? tooManyMessage(selected.length) : error;
  return (
    <div className="grid justify-items-start gap-2 lg:justify-items-end">
      <Button type="button" loading={pending} disabled={tooMany || running} onClick={() => void start()}>
        <Sparkles className="size-4" />
        {selected.length > 0 ? `Suggest families (${selected.length} selected)` : "Suggest families"}
      </Button>
      <p className="m-0 text-xs text-muted-foreground">
        {selected.length > 0
          ? `The Agent reads the ${plural(selected.length, "selected Source")}.`
          : `The Agent reads up to ${MAX_FAMILY_SUGGESTION_SOURCES} unclassified Sources, the ones never reviewed first.`}
      </p>
      {shownError ? <p role="alert" className="m-0 text-sm text-destructive">{shownError}</p> : null}
      {notice ? <p role="status" className="m-0 text-sm text-muted-foreground">{notice}</p> : null}
    </div>
  );
}

/** A suggestion running and the proposal waiting, each on its own line, and a newer "no suggestion" pending beside the
 * proposal (the review page shows both); nothing when there is neither. */
export function FamilySuggestionBanner({ instanceId }: { instanceId: string }) {
  const status = useFamilySuggestionStatus(instanceId);
  if (!status || (!status.running && !status.waiting)) return null;
  return (
    <Card className="grid gap-3 px-5 py-4">
      {status.running ? (
        <p className="m-0 flex items-center gap-2 text-sm text-foreground">
          <LoaderCircle aria-hidden="true" className="size-4 animate-spin text-muted-foreground" />
          {`A Family Suggestion is running on ${plural(status.running.sourceCount, "Source")}.`}
        </p>
      ) : null}
      {status.waiting ? (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <p className="m-0 flex items-center gap-2 text-sm text-foreground">
            <Sparkles aria-hidden="true" className="size-4 text-primary" />
            {`A Classification Proposal for ${plural(status.waiting.sourceCount, "Source")} is waiting for your review.`}
          </p>
          <Link href={suggestionReviewHref(instanceId)} className="flex w-fit items-center gap-1 text-sm font-medium text-primary hover:underline">
            Review the proposal
            <ArrowRight aria-hidden="true" className="size-4" />
          </Link>
        </div>
      ) : null}
      {status.pendingNoSuggestion ? (
        <p className="m-0 text-sm text-muted-foreground">
          {`A newer Family Suggestion on ${plural(status.pendingNoSuggestion.sourceCount, "Source")} found no family to suggest.`}
        </p>
      ) : null}
    </Card>
  );
}
