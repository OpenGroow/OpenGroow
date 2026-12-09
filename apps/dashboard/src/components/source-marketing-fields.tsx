"use client";

import { useState } from "react";
import { useMutation } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { Pencil } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { humanizeKey, SchemaValue } from "@/src/components/schema-value";
import { refusalMessage } from "@/src/lib/convex-error";

/**
 * Fields of a Source's marketing representation, each one correctable in place by the owner (ADR-101). Any field
 * shown is editable: a list is edited one item per line, prose as text. A corrected field carries an Edited marker.
 */
export function MarketingFields({
  sourceId,
  marketing,
  corrected,
  titles = {},
}: {
  sourceId: Id<"sources">;
  marketing: Record<string, unknown>;
  corrected: readonly string[];
  titles?: Record<string, string>;
}) {
  return (
    <dl className="m-0 grid gap-4">
      {Object.entries(marketing).map(([field, value]) => (
        <MarketingField
          key={field}
          sourceId={sourceId}
          field={field}
          label={titles[field] ?? humanizeKey(field)}
          value={value}
          edited={corrected.includes(field)}
        />
      ))}
    </dl>
  );
}

function MarketingField({
  sourceId,
  field,
  label,
  value,
  edited,
}: {
  sourceId: Id<"sources">;
  field: string;
  label: string;
  value: unknown;
  edited: boolean;
}) {
  const correct = useMutation(api.sources.correctMarketing);
  const isList = Array.isArray(value);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function save(text: string): Promise<void> {
    const items = text.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
    const corrected = isList ? items : text.trim();
    setSaving(true);
    try {
      await correct({ sourceId, field, value: corrected.length > 0 ? corrected : undefined });
      setDraft(null);
      setError(null);
    } catch (refusal: unknown) {
      setError(refusalMessage(refusal, "Failed to save the correction."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="grid gap-1" data-field={field}>
      <dt className="flex items-center gap-2 text-xs font-semibold text-muted-foreground">
        {label}
        {edited ? <Badge data-edited variant="outline">Edited</Badge> : null}
        {draft === null ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={`Edit ${label}`}
            onClick={() => setDraft(isList ? (value as unknown[]).join("\n") : String(value))}
          >
            <Pencil aria-hidden="true" />
          </Button>
        ) : null}
      </dt>
      <dd className="m-0 text-sm leading-relaxed text-foreground">
        {draft === null ? (
          <SchemaValue value={value} />
        ) : (
          <form
            className="grid gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void save(draft);
            }}
          >
            <Textarea aria-label={label} value={draft} onChange={(event) => setDraft(event.target.value)} />
            {isList ? <p className="m-0 text-xs text-muted-foreground">One item per line.</p> : null}
            {error ? <p role="alert" className="m-0 text-sm text-destructive">{error}</p> : null}
            <div className="flex gap-2">
              <Button type="submit" size="sm" disabled={saving}>Save</Button>
              <Button type="button" variant="outline" size="sm" onClick={() => { setDraft(null); setError(null); }}>Cancel</Button>
            </div>
          </form>
        )}
      </dd>
    </div>
  );
}
