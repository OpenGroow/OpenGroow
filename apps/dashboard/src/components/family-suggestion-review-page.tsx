"use client";

import { use, useState } from "react";
import Link from "next/link";
import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { FamilyAssignment } from "@convex/classification_proposal";
import type { FunctionReturnType } from "convex/server";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/opengroow/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { refusalMessage } from "@/src/lib/convex-error";
import { useThumbnailRequests } from "@/src/components/source-visuals";
import { plural } from "@/src/components/family-suggestion";
import {
  encodeTarget,
  NewFamilyCard,
  ProposalSourceRow,
  type FieldError,
  type NewFamilyReview,
  type Proposal,
  type ProposalSource,
  type SourceReview,
  type Target,
} from "@/src/components/family-suggestion-review-parts";

// The review page of the waiting Classification Proposal (ADR-103): every Source checked in the family the Agent
// proposed, existing families first. The user unchecks, moves, renames, refuses or merges, then applies once; nothing
// is written before. "Mark as reviewed" applies an empty review. A newer "no suggestion" result does not replace the
// waiting proposal: it is shown above it, with its own "Mark as reviewed", which writes that Run and its batch only.

/** What Apply returned (ApplyClassificationResult), or a "Mark as reviewed". */
type Outcome = ({ kind: "applied" } & FunctionReturnType<typeof api.family_suggestion_apply.applyClassification>) | { kind: "reviewed" };

/** Every cited Source checked in the family the Agent proposed. */
function initialSources(proposal: Proposal): Record<string, SourceReview> {
  const review: Record<string, SourceReview> = {};
  for (const { sourceId, familyId } of proposal.assignments) review[sourceId] = { checked: true, target: { kind: "existing", familyId } };
  proposal.newFamilies.forEach((family, index) => {
    for (const sourceId of family.sourceIds) review[sourceId] = { checked: true, target: { kind: "new", index } };
  });
  return review;
}

/**
 * The review `applyClassification` takes: checked Sources only; a refused new family sends nothing, a merged one sends
 * its Sources as assignments. `indexes[i]` is the proposal index of `review.newFamilies[i]`, to place a field error.
 */
function reviewPayload(sourceIds: string[], sources: Record<string, SourceReview>, newFamilies: NewFamilyReview[]) {
  const assignments: FamilyAssignment[] = [];
  const kept = newFamilies.map(() => [] as Id<"sources">[]);
  for (const sourceId of sourceIds) {
    const review = sources[sourceId];
    if (!review?.checked) continue;
    const id = sourceId as Id<"sources">;
    if (review.target.kind === "existing") {
      assignments.push({ sourceId: id, familyId: review.target.familyId as Id<"creativeFamilies"> });
      continue;
    }
    const family = newFamilies[review.target.index];
    if (!family || family.refused) continue;
    if (family.mergeInto) assignments.push({ sourceId: id, familyId: family.mergeInto as Id<"creativeFamilies"> });
    else kept[review.target.index]!.push(id);
  }
  const indexes = newFamilies.map((family, index) => ({ family, index })).filter(({ family }) => !family.refused && !family.mergeInto).map(({ index }) => index);
  return {
    review: { assignments, newFamilies: indexes.map((index) => ({ name: newFamilies[index]!.name, description: newFamilies[index]!.description, sourceIds: kept[index]! })) },
    indexes,
  };
}

type Props = { params: Promise<{ instanceId: string }> };

export function FamilySuggestionReviewPage({ params }: Props) {
  const { instanceId } = use(params);
  return <FamilySuggestionReviewContent instanceId={decodeURIComponent(instanceId)} />;
}

export function FamilySuggestionReviewContent({ instanceId }: { instanceId: string }) {
  const proposal = useQuery(api.family_suggestion_status.proposal, { instanceId });
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  useThumbnailRequests(instanceId, proposal?.sources ?? []);
  const unclassifiedHref = `/projects/${encodeURIComponent(instanceId)}/library/unclassified`;

  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-8">
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
        <Link href={unclassifiedHref} className="flex w-fit items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4" />
          Unclassified Sources
        </Link>
        <PageHeader title="Family Suggestion" description="Review the families the Strategy Agent proposes. Nothing changes until you apply." />
      </div>
      {outcome ? (
        <OutcomeSummary outcome={outcome} instanceId={instanceId} />
      ) : proposal === undefined ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : proposal === null ? (
        <Card className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 px-5 py-4">
          <p className="m-0 text-sm text-foreground">No Classification Proposal is waiting for your review.</p>
          <p className="m-0 text-sm text-muted-foreground">
            Start a Family Suggestion from the{" "}
            <Link href={unclassifiedHref} className="font-medium text-primary hover:underline">
              Unclassified Sources
            </Link>{" "}
            page.
          </p>
        </Card>
      ) : (
        <>
          {proposal.pendingNoSuggestion ? <PendingNoSuggestion key={proposal.pendingNoSuggestion.runId} pending={proposal.pendingNoSuggestion} /> : null}
          <ProposalReview key={proposal.runId} proposal={proposal} onDone={setOutcome} instanceId={instanceId} />
        </>
      )}
    </div>
  );
}

/** A "no suggestion" result newer than the waiting proposal: marked as reviewed on its own, the proposal stays. */
function PendingNoSuggestion({ pending }: { pending: NonNullable<Proposal["pendingNoSuggestion"]> }) {
  const apply = useMutation(api.family_suggestion_apply.applyClassification);
  const [state, setState] = useState<"idle" | "pending" | "done">("idle");
  const [error, setError] = useState<string | null>(null);
  const markReviewed = async () => {
    setState("pending");
    setError(null);
    try {
      await apply({ runId: pending.runId, review: { assignments: [], newFamilies: [] } });
      setState("done");
    } catch (err) {
      setError(refusalMessage(err, "The result could not be marked as reviewed."));
      setState("idle");
    }
  };
  return (
    <Card aria-label="Newer Family Suggestion without a proposal" className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 px-5 py-4">
      <p className="m-0 text-sm text-foreground">{`A newer Family Suggestion on ${plural(pending.sourceCount, "Source")} found no family to suggest.`}</p>
      {pending.rationale ? <p className="m-0 text-sm text-muted-foreground">{pending.rationale}</p> : null}
      {error ? <p role="alert" className="m-0 text-sm text-destructive">{error}</p> : null}
      {state === "done" ? (
        <p role="status" className="m-0 text-sm text-muted-foreground">Marked as reviewed: its Sources come after the others in the next suggestion.</p>
      ) : (
        <Button type="button" variant="outline" className="w-fit" loading={state === "pending"} disabled={state === "pending"} onClick={() => void markReviewed()}>
          Mark as reviewed
        </Button>
      )}
    </Card>
  );
}

function OutcomeSummary({ outcome, instanceId }: { outcome: Outcome; instanceId: string }) {
  const project = `/projects/${encodeURIComponent(instanceId)}`;
  return (
    <Card role="status" className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 px-5 py-4">
      {outcome.kind === "reviewed" ? (
        <p className="m-0 text-sm text-foreground">The proposal is marked as reviewed: its Sources stay unclassified and come after the others in the next suggestion.</p>
      ) : (
        <>
          <p className="m-0 text-sm text-foreground">
            {`${outcome.created} ${outcome.created === 1 ? "new family" : "new families"} created, ${plural(outcome.classified, "Source")} classified.`}
          </p>
          {outcome.skipped.sources > 0 ? (
            <p className="m-0 text-sm text-muted-foreground">{`${plural(outcome.skipped.sources, "Source")} skipped: classified, excluded or changed since the suggestion.`}</p>
          ) : null}
          {outcome.skipped.families > 0 ? (
            <p className="m-0 text-sm text-muted-foreground">
              {`${outcome.skipped.families} ${outcome.skipped.families === 1 ? "family" : "families"} skipped: archived or deleted since the suggestion.`}
            </p>
          ) : null}
        </>
      )}
      <div className="flex flex-wrap gap-4">
        <Link href={`${project}/library`} className="text-sm font-medium text-primary hover:underline">
          Creative Library
        </Link>
        <Link href={`${project}/library/unclassified`} className="text-sm font-medium text-primary hover:underline">
          Unclassified Sources
        </Link>
      </div>
    </Card>
  );
}

function ProposalReview({ proposal, onDone, instanceId }: { proposal: Proposal; onDone: (outcome: Outcome) => void; instanceId: string }) {
  const apply = useMutation(api.family_suggestion_apply.applyClassification);
  const [sources, setSources] = useState(() => initialSources(proposal));
  const [newFamilies, setNewFamilies] = useState<NewFamilyReview[]>(() =>
    proposal.newFamilies.map((family) => ({ name: family.name, description: family.description, refused: false, mergeInto: "" })),
  );
  const [pending, setPending] = useState<"apply" | "review" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<FieldError | null>(null);

  const familyName = new Map(proposal.families.map((family) => [family._id as string, family.name]));
  const sourceIds = proposal.sources.map((source) => source._id as string);
  const empty = proposal.assignments.length === 0 && proposal.newFamilies.length === 0;

  const setSource = (sourceId: string, change: Partial<SourceReview>) => setSources((all) => ({ ...all, [sourceId]: { ...all[sourceId]!, ...change } }));
  const setFamily = (index: number, change: Partial<NewFamilyReview>) => {
    setNewFamilies((all) => all.map((family, i) => (i === index ? { ...family, ...change } : family)));
    if (fieldError?.index === index) setFieldError(null);
  };

  const submit = async (kind: "apply" | "review") => {
    setPending(kind);
    setError(null);
    setFieldError(null);
    const { review, indexes } = kind === "apply" ? reviewPayload(sourceIds, sources, newFamilies) : { review: { assignments: [], newFamilies: [] }, indexes: [] };
    try {
      const result = await apply({ runId: proposal.runId, review });
      onDone(kind === "apply" ? { kind: "applied", ...result } : { kind: "reviewed" });
    } catch (err) {
      const data = err instanceof ConvexError ? (err.data as Partial<FieldError> & { code?: string }) : null;
      if (data?.code === "invalid_new_family" && typeof data.index === "number" && indexes[data.index] !== undefined) {
        setFieldError({ index: indexes[data.index]!, field: data.field === "description" ? "description" : "name", message: String(data.message) });
      } else {
        setError(refusalMessage(err, "The proposal could not be applied."));
      }
    } finally {
      setPending(null);
    }
  };

  // Existing families with a Source in them, in the Library's order, then any family no longer active; then the new ones.
  const existingIds = [...new Set(sourceIds.map((id) => sources[id]!.target).flatMap((t) => (t.kind === "existing" ? [t.familyId] : [])))];
  existingIds.sort((a, b) => order(a) - order(b));
  function order(familyId: string) {
    const index = proposal.families.findIndex((family) => family._id === familyId);
    return index === -1 ? Number.MAX_SAFE_INTEGER : index;
  }
  const inGroup = (target: Target) => (source: ProposalSource) => encodeTarget(sources[source._id]!.target) === encodeTarget(target);

  const sourceRow = (source: ProposalSource) => (
    <ProposalSourceRow
      key={source._id}
      source={source}
      review={sources[source._id]!}
      families={proposal.families}
      newFamilies={newFamilies}
      instanceId={instanceId}
      onChange={(change) => setSource(source._id, change)}
    />
  );

  if (empty) {
    return (
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
        <Card className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 px-5 py-4">
          <p className="m-0 text-sm text-foreground">The Agent found no family to suggest for these Sources.</p>
          {proposal.rationale ? <p className="m-0 text-sm text-muted-foreground">{proposal.rationale}</p> : null}
        </Card>
        {error ? <p role="alert" className="m-0 text-sm text-destructive">{error}</p> : null}
        <Button type="button" variant="outline" className="w-fit" loading={pending === "review"} disabled={pending !== null} onClick={() => void submit("review")}>
          Mark as reviewed
        </Button>
      </div>
    );
  }

  const preview = reviewPayload(sourceIds, sources, newFamilies).review;
  const willClassify = preview.assignments.length + preview.newFamilies.reduce((n, f) => n + f.sourceIds.length, 0);

  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-8">
      {proposal.rationale || proposal.unproposedCount > 0 ? (
        <Card className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 px-5 py-4">
          {proposal.rationale ? <p className="m-0 text-sm text-foreground">{proposal.rationale}</p> : null}
          {proposal.unproposedCount > 0 ? (
            <p className="m-0 text-sm text-muted-foreground">
              {`${plural(proposal.unproposedCount, "Source")} of the batch ${proposal.unproposedCount === 1 ? "was" : "were"} not proposed: ${proposal.unproposedCount === 1 ? "it stays" : "they stay"} unclassified.`}
            </p>
          ) : null}
        </Card>
      ) : null}

      {existingIds.map((familyId) => {
        const description = proposal.families.find((family) => family._id === familyId)?.description;
        return (
          <section key={familyId} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">
            <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1">
              <h2 className="m-0 text-xl font-semibold text-foreground">{familyName.get(familyId) ?? "A family no longer active"}</h2>
              {description ? <p className="m-0 text-sm text-muted-foreground">{description}</p> : null}
            </div>
            <ul className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">{proposal.sources.filter(inGroup({ kind: "existing", familyId })).map(sourceRow)}</ul>
          </section>
        );
      })}

      {newFamilies.map((family, index) => {
        const members = proposal.sources.filter(inGroup({ kind: "new", index }));
        return (
          <section key={`new-${index}`} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">
            <NewFamilyCard
              family={family}
              index={index}
              families={proposal.families}
              memberCount={members.length}
              fieldError={fieldError}
              onChange={(change) => setFamily(index, change)}
            />
            {members.length > 0 ? <ul className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">{members.map(sourceRow)}</ul> : null}
          </section>
        );
      })}

      {error ? <p role="alert" className="m-0 text-sm text-destructive">{error}</p> : null}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-end">
        <p className="m-0 text-sm text-muted-foreground sm:mr-auto">{`${plural(willClassify, "Source")} will be classified.`}</p>
        <Button type="button" variant="outline" loading={pending === "review"} disabled={pending !== null} onClick={() => void submit("review")}>
          Mark as reviewed
        </Button>
        <Button type="button" loading={pending === "apply"} disabled={pending !== null} onClick={() => void submit("apply")}>
          Apply
        </Button>
      </div>
    </div>
  );
}
