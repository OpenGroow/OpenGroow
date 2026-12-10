"use client";

import * as React from "react";
import { useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { recipeDifference, type ComparedRecipe, type TextChange } from "@opengroow/agent-templates/recipe-changes";
import { schemaPathLabels, type JsonSchema } from "@/src/components/schema-value";

// What a Recipe Proposal changes (ADR-104, #400): computed by the shared pure difference between the Starting Recipe at
// its pinned version and the review form as the user edits it, so it always matches what will be saved. Nothing stored.

type Props = {
  before: ComparedRecipe;
  after: ComparedRecipe;
  /** The production tool's input schema: its titles label the technical values. */
  schema?: JsonSchema;
  /** The edited Technical Recipe is not a valid JSON object: its changes are not listed until it is. */
  technicalUnreadable?: boolean;
};

const formatValue = (value: unknown): string => (typeof value === "string" ? value : JSON.stringify(value));

function Change({ label, before, after }: { label: string; before?: React.ReactNode; after?: React.ReactNode }) {
  return (
    <li className="grid gap-1 border-b border-border py-2 last:border-b-0">
      <span data-label className="text-sm font-medium text-foreground">
        {label}
      </span>
      <div className="grid gap-1 text-sm sm:grid-cols-2 sm:gap-3">
        {before !== undefined ? (
          <p className="m-0 whitespace-pre-wrap break-words text-muted-foreground line-through">{before}</p>
        ) : null}
        {after !== undefined ? <p className="m-0 whitespace-pre-wrap break-words text-foreground">{after}</p> : null}
      </div>
    </li>
  );
}

const textChange = (label: string, change: TextChange | undefined) =>
  change ? <Change key={label} label={label} before={change.before || "Empty"} after={change.after || "Empty"} /> : null;

/** The "What changes" panel: every changed field in plain words, the raw JSON Pointers in a collapsed Advanced section. */
export function RecipeChanges({ before, after, schema, technicalUnreadable = false }: Props) {
  const difference = recipeDifference(before, technicalUnreadable ? { ...after, technicalRecipe: before.technicalRecipe } : after);
  const technical = difference.technicalRecipe;
  const { added, removed } = difference.constraints;
  const none = technical.length === 0 && !difference.name && !difference.description && !difference.instructions && added.length === 0 && removed.length === 0;
  return (
    <section aria-label="What changes" className="grid gap-2 rounded-lg border border-border bg-card p-4">
      <h3 className="m-0 text-base font-semibold text-foreground">What changes</h3>
      {technicalUnreadable ? <p className="m-0 text-sm text-muted-foreground">The Technical Recipe is not a valid JSON object: its changes show once it is.</p> : null}
      {none ? (
        <p className="m-0 text-sm text-muted-foreground">No change from the Starting Recipe.</p>
      ) : (
        <ul className="m-0 grid list-none p-0">
          {technical.map((change) => (
            <Change
              key={change.pointer}
              label={schemaPathLabels(change.pointer, schema, after.technicalRecipe ?? before.technicalRecipe).join(" › ") || "Technical Recipe"}
              before={change.before !== undefined ? formatValue(change.before) : "Added"}
              after={change.after !== undefined ? formatValue(change.after) : "Removed"}
            />
          ))}
          {textChange("Name", difference.name)}
          {textChange("Description", difference.description)}
          {textChange("Creative Instructions", difference.instructions)}
          {added.map((line) => (
            <Change key={`added:${line}`} label="Constraint added" after={line} />
          ))}
          {removed.map((line) => (
            <Change key={`removed:${line}`} label="Constraint removed" before={line} />
          ))}
        </ul>
      )}
      {technical.length > 0 ? (
        <details>
          <summary className="cursor-pointer text-sm text-muted-foreground">Advanced</summary>
          <ul className="m-0 mt-2 grid list-none gap-1 p-0 font-mono text-xs">
            {technical.map((change) => (
              <li key={change.pointer} className="break-all">
                <code>{change.pointer}</code>
                {`: ${change.before === undefined ? "(absent)" : JSON.stringify(change.before)} → ${change.after === undefined ? "(absent)" : JSON.stringify(change.after)}`}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}

const parseSchema = (schemaJson: string | undefined): JsonSchema | undefined => {
  if (!schemaJson) return undefined;
  try {
    return JSON.parse(schemaJson) as JsonSchema;
  } catch {
    return undefined;
  }
};

/** The panel for a proposal's Run: fetches the Starting Recipe at the version pinned on the Run and the input schema. */
export function StartingRecipeChanges({
  instanceId,
  runId,
  templateId,
  missionType,
  after,
  technicalUnreadable,
}: {
  instanceId: string;
  runId: string;
  templateId: string;
  missionType: string;
  after: ComparedRecipe;
  technicalUnreadable?: boolean;
}) {
  const starting = useQuery(api.recipe_generation_views.startingRecipeVersion, { instanceId, runId: runId as Id<"runs"> }) as ComparedRecipe | null | undefined;
  const schema = useQuery(api.mcp_tool_schemas.effectiveInputSchema, { instanceId, templateId, missionType }) as { schemaJson: string } | null | undefined;
  const parsed = React.useMemo(() => parseSchema(schema?.schemaJson), [schema?.schemaJson]);
  if (starting === undefined) return null;
  if (starting === null) {
    return (
      <section aria-label="What changes" className="rounded-lg border border-border bg-card p-4">
        <p className="m-0 text-sm text-muted-foreground">The Starting Recipe was deleted: there is nothing to compare with.</p>
      </section>
    );
  }
  return <RecipeChanges before={starting} after={after} schema={parsed} technicalUnreadable={technicalUnreadable} />;
}
