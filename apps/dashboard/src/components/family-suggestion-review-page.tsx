"use client";

import { use, useState } from "react";
import Link from "next/link";
import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import type { FunctionReturnType } from "convex/server";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/opengroow/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { sourceTitle } from "@/src/lib/creative-library";
import { refusalMessage } from "@/src/lib/convex-error";
import { SourceThumbnail, useThumbnailRequests } from "@/src/components/source-visuals";

// The review page of the waiting Classification Proposal (ADR-103): every Source checked in the family the Agent
// proposed, existing families first. The user unchecks, moves, renames, refuses or merges, then applies once; nothing
// is written before. "Mark as reviewed" applies an empty review.

type Proposal = NonNullable<FunctionReturnType<typeof api.family_suggestion_status.proposal>>;
type ProposalSource = Proposal["sources"][number];
type Outcome = { kind: "applied"; created: number; classified: number; skipped: { sources: number; families: number } } | { kind: "reviewed" };

/** Where a Source goes: an existing family, or a new family of the proposal (its index). */
type Target = { kind: "existing"; familyId: string } | { kind: "new"; index: number };
type SourceReview = { checked: boolean; target: Target };
type NewFamilyReview = { name: string; description: string; refused: boolean; mergeInto: string };
type FieldError = { index: number; field: "name" | "description"; message: string };

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const encodeTarget = (target: Target) => (target.kind === "existing" ? `family:${target.familyId}` : `new:${target.index}`);
const decodeTarget = (value: string): Target =>
  value.startsWith("new:") ? { kind: "new", index: Number(value.slice(4)) } : { kind: "existing", familyId: value.slice("family:".length) };
const newFamilyLabel = (family: NewFamilyReview, index: number) => family.name.trim() || `New family ${index + 1}`;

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
  const assignments: { sourceId: Id<"sources">; familyId: Id<"creativeFamilies"> }[] = [];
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
      <div className="grid gap-4">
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
        <Card className="grid gap-2 px-5 py-4">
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
        <ProposalReview key={proposal.runId} proposal={proposal} onDone={setOutcome} instanceId={instanceId} />
      )}
    </div>
  );
}

function OutcomeSummary({ outcome, instanceId }: { outcome: Outcome; instanceId: string }) {
  const project = `/projects/${encodeURIComponent(instanceId)}`;
  return (
    <Card role="status" className="grid gap-3 px-5 py-4">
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

  const sourceRow = (source: ProposalSource) => {
    const review = sources[source._id]!;
    const title = sourceTitle(source);
    const current = review.target;
    return (
      <li key={source._id}>
        <Card className="flex flex-col gap-4 px-5 py-3 lg:flex-row lg:items-center">
          <div className="flex min-w-0 flex-1 items-center gap-4">
            <Checkbox aria-label={`Keep ${title}`} checked={review.checked} onCheckedChange={(checked) => setSource(source._id, { checked: Boolean(checked) })} />
            <SourceThumbnail source={source} className="size-16" />
            <Link
              href={`/projects/${encodeURIComponent(instanceId)}/sources/${encodeURIComponent(source._id)}`}
              className="min-w-0 truncate text-base font-semibold text-foreground"
            >
              {title}
            </Link>
          </div>
          <NativeSelect
            aria-label={`Family for ${title}`}
            className="h-11 lg:w-64"
            value={encodeTarget(current)}
            onChange={(event) => setSource(source._id, { target: decodeTarget(event.target.value) })}
          >
            {proposal.families.map((family) => (
              <option key={family._id} value={`family:${family._id}`}>
                {family.name}
              </option>
            ))}
            {current.kind === "existing" && !familyName.has(current.familyId) ? <option value={encodeTarget(current)}>A family no longer active</option> : null}
            {newFamilies.map((family, index) =>
              family.refused && !(current.kind === "new" && current.index === index) ? null : (
                <option key={`new-${index}`} value={`new:${index}`}>
                  {`New: ${newFamilyLabel(family, index)}${family.refused ? " (refused)" : ""}`}
                </option>
              ),
            )}
          </NativeSelect>
        </Card>
      </li>
    );
  };

  if (empty) {
    return (
      <div className="grid gap-4">
        <Card className="grid gap-2 px-5 py-4">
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
    <div className="grid gap-8">
      {proposal.rationale || proposal.unproposedCount > 0 ? (
        <Card className="grid gap-2 px-5 py-4">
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
          <section key={familyId} className="grid gap-3">
            <div className="grid gap-1">
              <h2 className="m-0 text-xl font-semibold text-foreground">{familyName.get(familyId) ?? "A family no longer active"}</h2>
              {description ? <p className="m-0 text-sm text-muted-foreground">{description}</p> : null}
            </div>
            <ul className="grid gap-3">{proposal.sources.filter(inGroup({ kind: "existing", familyId })).map(sourceRow)}</ul>
          </section>
        );
      })}

      {newFamilies.map((family, index) => {
        const members = proposal.sources.filter(inGroup({ kind: "new", index }));
        const n = index + 1;
        const locked = family.refused || family.mergeInto !== "";
        const errorOf = (field: FieldError["field"]) => (fieldError?.index === index && fieldError.field === field ? fieldError.message : null);
        return (
          <section key={`new-${index}`} className="grid gap-3">
            <Card className="grid gap-3 px-5 py-4">
              <h2 className="m-0 text-xl font-semibold text-foreground">{`New family: ${newFamilyLabel(family, index)}`}</h2>
              <div className="grid gap-1">
                <Input aria-label={`Name of new family ${n}`} value={family.name} disabled={locked} onChange={(event) => setFamily(index, { name: event.target.value })} />
                {errorOf("name") ? <p role="alert" className="m-0 text-sm text-destructive">{errorOf("name")}</p> : null}
              </div>
              <div className="grid gap-1">
                <Textarea
                  aria-label={`Description of new family ${n}`}
                  rows={2}
                  value={family.description}
                  disabled={locked}
                  onChange={(event) => setFamily(index, { description: event.target.value })}
                />
                {errorOf("description") ? <p role="alert" className="m-0 text-sm text-destructive">{errorOf("description")}</p> : null}
              </div>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                <NativeSelect
                  aria-label={`Merge new family ${n} into`}
                  className="h-11 sm:w-64"
                  value={family.mergeInto}
                  disabled={family.refused}
                  onChange={(event) => setFamily(index, { mergeInto: event.target.value })}
                >
                  <option value="">Keep as a new family</option>
                  {proposal.families.map((existing) => (
                    <option key={existing._id} value={existing._id}>
                      {`Merge into ${existing.name}`}
                    </option>
                  ))}
                </NativeSelect>
                <Button type="button" variant="outline" className="w-fit" aria-label={`${family.refused ? "Keep" : "Refuse"} new family ${n}`} onClick={() => setFamily(index, { refused: !family.refused })}>
                  {family.refused ? "Keep" : "Refuse"}
                </Button>
              </div>
              {family.refused ? <p className="m-0 text-sm text-muted-foreground">Refused: its Sources stay unclassified.</p> : null}
              {!family.refused && family.mergeInto ? (
                <p className="m-0 text-sm text-muted-foreground">{`Its Sources go to ${familyName.get(family.mergeInto) ?? "that family"}; no new family is created.`}</p>
              ) : null}
              {members.length === 0 ? <p className="m-0 text-sm text-muted-foreground">No Source left: this family will not be created.</p> : null}
            </Card>
            {members.length > 0 ? <ul className="grid gap-3">{members.map(sourceRow)}</ul> : null}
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
