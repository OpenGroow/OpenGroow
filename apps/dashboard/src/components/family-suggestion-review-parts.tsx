"use client";

import Link from "next/link";
import type { FunctionReturnType } from "convex/server";
import type { api } from "@convex/_generated/api";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { postUrlOf, sourceTitle } from "@/src/lib/creative-library";
import { isWebUrl } from "@/src/lib/web-url";
import { SourceThumbnail } from "@/src/components/source-visuals";

// The pieces of the Classification Proposal review page (family-suggestion-review-page.tsx): a Source row, with its
// checkbox and family selector, and the card of a proposed new family, with its name, description, merge and refuse.

export type Proposal = NonNullable<FunctionReturnType<typeof api.family_suggestion_status.proposal>>;
export type ProposalSource = Proposal["sources"][number];

/** Where a Source goes: an existing family, or a new family of the proposal (its index). */
export type Target = { kind: "existing"; familyId: string } | { kind: "new"; index: number };
export type SourceReview = { checked: boolean; target: Target };
export type NewFamilyReview = { name: string; description: string; refused: boolean; mergeInto: string };
export type FieldError = { index: number; field: "name" | "description"; message: string };

export const encodeTarget = (target: Target) => (target.kind === "existing" ? `family:${target.familyId}` : `new:${target.index}`);
const decodeTarget = (value: string): Target =>
  value.startsWith("new:") ? { kind: "new", index: Number(value.slice(4)) } : { kind: "existing", familyId: value.slice("family:".length) };
const newFamilyLabel = (family: NewFamilyReview, index: number) => family.name.trim() || `New family ${index + 1}`;

type SourceRowProps = {
  source: ProposalSource;
  review: SourceReview;
  families: Proposal["families"];
  newFamilies: NewFamilyReview[];
  instanceId: string;
  onChange: (change: Partial<SourceReview>) => void;
};

/** One Source of the proposal: kept or not, and the family it goes to. */
export function ProposalSourceRow({ source, review, families, newFamilies, instanceId, onChange }: SourceRowProps) {
  const title = sourceTitle(source);
  const postUrl = postUrlOf(source);
  const current = review.target;
  const known = current.kind !== "existing" || families.some((family) => family._id === current.familyId);
  return (
    <li className="min-w-0">
      <Card className="flex flex-col gap-4 px-5 py-3 lg:flex-row lg:items-center">
        <div className="flex min-w-0 flex-1 items-center gap-4">
          <Checkbox aria-label={`Keep ${title}`} checked={review.checked} onCheckedChange={(checked) => onChange({ checked: Boolean(checked) })} />
          {isWebUrl(postUrl) ? (
            <a
              href={postUrl}
              target="_blank"
              rel="noreferrer noopener"
              aria-label={`Open original post of ${title}`}
              className="shrink-0 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            >
              <SourceThumbnail source={source} className="size-16" />
            </a>
          ) : (
            <SourceThumbnail source={source} className="size-16" />
          )}
          <Link
            href={`/projects/${encodeURIComponent(instanceId)}/sources/${encodeURIComponent(source._id)}`}
            className="min-w-0 truncate text-base font-semibold text-foreground"
          >
            {title}
          </Link>
        </div>
        <NativeSelect
          aria-label={`Family for ${title}`}
          className="h-11 lg:w-64 lg:shrink-0"
          value={encodeTarget(current)}
          onChange={(event) => onChange({ target: decodeTarget(event.target.value) })}
        >
          {families.map((family) => (
            <option key={family._id} value={`family:${family._id}`}>
              {family.name}
            </option>
          ))}
          {known ? null : <option value={encodeTarget(current)}>A family no longer active</option>}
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
}

type NewFamilyCardProps = {
  family: NewFamilyReview;
  index: number;
  families: Proposal["families"];
  memberCount: number;
  fieldError: FieldError | null;
  onChange: (change: Partial<NewFamilyReview>) => void;
};

/** A proposed new family: its editable name and description, Merge into an existing family, and Refuse or Keep. */
export function NewFamilyCard({ family, index, families, memberCount, fieldError, onChange }: NewFamilyCardProps) {
  const n = index + 1;
  const locked = family.refused || family.mergeInto !== "";
  const errorOf = (field: FieldError["field"]) => (fieldError?.index === index && fieldError.field === field ? fieldError.message : null);
  const mergedName = families.find((existing) => existing._id === family.mergeInto)?.name;
  return (
    <Card className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 px-5 py-4">
      <h2 className="m-0 text-xl font-semibold text-foreground">{`New family: ${newFamilyLabel(family, index)}`}</h2>
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1">
        <Input aria-label={`Name of new family ${n}`} value={family.name} disabled={locked} onChange={(event) => onChange({ name: event.target.value })} />
        {errorOf("name") ? <p role="alert" className="m-0 text-sm text-destructive">{errorOf("name")}</p> : null}
      </div>
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1">
        <Textarea
          aria-label={`Description of new family ${n}`}
          rows={2}
          value={family.description}
          disabled={locked}
          onChange={(event) => onChange({ description: event.target.value })}
        />
        {errorOf("description") ? <p role="alert" className="m-0 text-sm text-destructive">{errorOf("description")}</p> : null}
      </div>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <NativeSelect
          aria-label={`Merge new family ${n} into`}
          className="h-11 sm:w-64"
          value={family.mergeInto}
          disabled={family.refused}
          onChange={(event) => onChange({ mergeInto: event.target.value })}
        >
          <option value="">Keep as a new family</option>
          {families.map((existing) => (
            <option key={existing._id} value={existing._id}>
              {`Merge into ${existing.name}`}
            </option>
          ))}
        </NativeSelect>
        <Button type="button" variant="outline" className="w-fit" aria-label={`${family.refused ? "Keep" : "Refuse"} new family ${n}`} onClick={() => onChange({ refused: !family.refused })}>
          {family.refused ? "Keep" : "Refuse"}
        </Button>
      </div>
      {family.refused ? <p className="m-0 text-sm text-muted-foreground">Refused: its Sources stay unclassified.</p> : null}
      {!family.refused && family.mergeInto ? (
        <p className="m-0 text-sm text-muted-foreground">{`Its Sources go to ${mergedName ?? "that family"}; no new family is created.`}</p>
      ) : null}
      {memberCount === 0 ? <p className="m-0 text-sm text-muted-foreground">No Source left: this family will not be created.</p> : null}
    </Card>
  );
}
