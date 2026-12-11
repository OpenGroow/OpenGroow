"use client";

import { useMemo, useState, type ReactNode } from "react";
import { Check, ChevronDown, ChevronsDownUp, ChevronsUpDown, Copy, Link2, Sparkles } from "lucide-react";
import { findMarkers, markerKind } from "@opengroow/agent-templates/recipe-markers";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { humanizeKey, itemTitle, SchemaDisplay, SchemaFields, type JsonSchema } from "@/src/components/schema-value";

// Read-only view of a Technical Recipe (ADR-094): the argument tree, labelled from the Effective Tool Schema when it
// can tell, with its generated values and recipe references shown for what they are. Value-driven: every key of the
// recipe is shown, nothing is added. The JSON view is the recipe as stored.

/** A generate marker or a recipe reference; `undefined` for any other value. */
function renderMarker(value: unknown): ReactNode | undefined {
  const kind = markerKind(value);
  if (!kind) return undefined;
  const marker = value as { prompt?: string; ref?: string };
  return kind === "generate" ? (
    <span data-marker="generate" className="grid gap-1">
      <Badge variant="default" size="xs" className="w-fit">
        <Sparkles aria-hidden="true" />
        Generated
      </Badge>
      <span className="whitespace-pre-wrap break-words text-sm text-foreground">{marker.prompt}</span>
    </span>
  ) : (
    <span data-marker="recipeRef" className="inline-flex flex-wrap items-center gap-2">
      <Badge variant="tag" size="xs" className="w-fit">
        <Link2 aria-hidden="true" />
        Recipe reference
      </Badge>
      <span className="font-mono text-xs">{marker.ref}</span>
    </span>
  );
}

/** Where a value sits, readably: `Scenes › Item 1 › Elements › text › Content`, from its JSON Pointer. */
function locationOf(recipe: unknown, pointer: string): string {
  const parts: string[] = [];
  let current: unknown = recipe;
  for (const raw of pointer.split("/").slice(1)) {
    const token = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (Array.isArray(current)) {
      const index = Number(token);
      parts.push(itemTitle(current[index], index));
      current = current[index];
    } else {
      parts.push(humanizeKey(token));
      current = typeof current === "object" && current !== null ? (current as Record<string, unknown>)[token] : undefined;
    }
  }
  return parts.join(" › ");
}

export function TechnicalRecipeViewer({
  technicalRecipe,
  schema,
  expanded: initiallyExpanded = false,
}: {
  technicalRecipe: Record<string, unknown>;
  /** The Effective Tool Schema, for labels only; without it the recipe still reads from its keys. */
  schema?: JsonSchema | null;
  expanded?: boolean;
}) {
  const [mode, setMode] = useState<"structured" | "json">("structured");
  const [expanded, setExpanded] = useState(initiallyExpanded);
  const [copied, setCopied] = useState(false);
  const json = useMemo(() => JSON.stringify(technicalRecipe, null, 2), [technicalRecipe]);
  const generated = useMemo(
    () =>
      findMarkers(technicalRecipe)
        .filter((m) => m.kind === "generate")
        .map((m) => ({ pointer: m.pointer, location: locationOf(technicalRecipe, m.pointer), prompt: String(m.value.prompt) })),
    [technicalRecipe],
  );
  const [listOpen, setListOpen] = useState(false);

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-auto">
          {generated.length > 0 ? (
            <Button type="button" variant="ghost" size="sm" aria-expanded={listOpen} onClick={() => setListOpen((v) => !v)}>
              <Sparkles aria-hidden="true" className="text-primary" />
              {`${generated.length} generated ${generated.length === 1 ? "value" : "values"}`}
              <ChevronDown aria-hidden="true" className={cn("transition-transform", listOpen && "rotate-180")} />
            </Button>
          ) : (
            <span className="text-sm text-muted-foreground">No generated value</span>
          )}
        </span>
        <div role="group" aria-label="View" className="inline-flex rounded-lg border border-border p-0.5">
          {(["structured", "json"] as const).map((m) => (
            <Button key={m} type="button" variant={mode === m ? "secondary" : "ghost"} size="xs" aria-pressed={mode === m} onClick={() => setMode(m)}>
              {m === "structured" ? "Structured" : "JSON"}
            </Button>
          ))}
        </div>
        {mode === "structured" ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => setExpanded((v) => !v)}>
            {expanded ? <ChevronsDownUp /> : <ChevronsUpDown />}
            {expanded ? "Collapse all" : "Expand all"}
          </Button>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Copy technical recipe"
          onClick={() => {
            void navigator.clipboard?.writeText(json);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? <Check /> : <Copy />}
        </Button>
      </div>
      {listOpen ? (
        <ol aria-label="Generated values" className="m-0 grid list-none gap-2 p-0">
          {generated.map((g) => (
            <li key={g.pointer} className="grid gap-1 rounded-lg bg-surface-raised px-3 py-2">
              <span data-location title={g.pointer} className="text-xs font-semibold text-muted-foreground">{g.location}</span>
              <span data-prompt className="whitespace-pre-wrap break-words text-sm text-foreground">{g.prompt}</span>
            </li>
          ))}
        </ol>
      ) : null}
      {mode === "structured" ? (
        <SchemaDisplay key={String(expanded)} renderValue={renderMarker} expanded={expanded} inlineFlatObjects>
          <SchemaFields value={technicalRecipe} schema={schema} />
        </SchemaDisplay>
      ) : (
        <pre aria-label="Technical Recipe JSON" className="m-0 max-h-96 overflow-auto rounded-lg bg-surface-raised p-3 text-xs">
          {json}
        </pre>
      )}
    </div>
  );
}
