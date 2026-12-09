"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import { Plus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/native-select";
import { SchemaValue } from "@/src/components/schema-value";
import { refusalMessage } from "@/src/lib/convex-error";

type SourceMarketing = Doc<"sources">["marketing"];
export type MarketingKey = keyof SourceMarketing;

const FIELDS = {
  summary: { label: "Summary", list: false },
  audiences: { label: "Audiences", list: true },
  problem: { label: "Problem", list: false },
  intent: { label: "Intent", list: false },
  emotions: { label: "Emotions", list: true },
  topics: { label: "Topics", list: true },
  performanceHypothesis: { label: "Performance hypothesis", list: false },
  contentPatterns: { label: "Content patterns", list: true },
  reproducibleElements: { label: "Reusable creative principles", list: true },
  topicSpecificElements: { label: "Topic-specific elements, must not be reused", list: true },
} satisfies Record<MarketingKey, { label: string; list: boolean }>;

const FIELD_KEYS = Object.keys(FIELDS) as MarketingKey[];

export function hasMarketingValue(marketing: SourceMarketing, field: MarketingKey): boolean {
  return Boolean(marketing[field]?.length);
}

/** Fields of a Source's marketing representation, correctable in place by the owner (ADR-101). */
export function MarketingFields({
  sourceId,
  marketing,
  fields,
  corrected,
  editing = false,
  onPendingChange,
}: {
  sourceId: Id<"sources">;
  marketing: SourceMarketing;
  fields: readonly MarketingKey[];
  corrected: readonly string[];
  editing?: boolean;
  onPendingChange?: (field: MarketingKey, pending: boolean) => void;
}) {
  return (
    <dl className="m-0 grid gap-4">
      {fields.map((field) => (
        <MarketingField
          key={field}
          sourceId={sourceId}
          field={field}
          value={marketing[field]}
          edited={corrected.includes(field)}
          editable={editing}
          onPendingChange={onPendingChange}
        />
      ))}
    </dl>
  );
}

export function AddMarketingField({ sourceId, marketing }: { sourceId: Id<"sources">; marketing: SourceMarketing }) {
  const missing = FIELD_KEYS.filter((field) => !hasMarketingValue(marketing, field));
  const [open, setOpen] = useState(false);
  const [field, setField] = useState<MarketingKey>();

  function changeOpen(next: boolean) {
    setOpen(next);
    if (!next) setField(undefined);
  }

  if (missing.length === 0 && !open) return null;
  return (
    <>
      <Button type="button" size="sm" variant="outline" onClick={() => changeOpen(true)}>
        <Plus aria-hidden="true" /> Add marketing field
      </Button>
      <Dialog open={open} onOpenChange={changeOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add marketing field</DialogTitle>
            <DialogDescription>Choose a field to add to this Source.</DialogDescription>
          </DialogHeader>
          <NativeSelect
            aria-label="Marketing field"
            value={field ?? ""}
            onChange={(event) => setField(missing.find((key) => key === event.target.value))}
          >
            <option value="" disabled>Choose a field</option>
            {missing.map((key) => <option key={key} value={key}>{FIELDS[key].label}</option>)}
          </NativeSelect>
          {field ? (
            <dl className="m-0">
              <MarketingField key={field} sourceId={sourceId} field={field} onFinish={() => changeOpen(false)} />
            </dl>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

function MarketingField({
  sourceId,
  field,
  value,
  edited,
  editable = false,
  onPendingChange,
  onFinish,
}: {
  sourceId: Id<"sources">;
  field: MarketingKey;
  value?: string | string[];
  edited?: boolean;
  editable?: boolean;
  onPendingChange?: (field: MarketingKey, pending: boolean) => void;
  onFinish?: () => void;
}) {
  const correct = useMutation(api.sources.correctMarketing);
  const { label, list: isList } = FIELDS[field];
  const [draft, setDraft] = useState<string | null>(onFinish ? "" : null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const latestDraft = useRef("");
  const currentValue = useRef(value);
  currentValue.current = value;
  const isAdding = Boolean(onFinish);

  useEffect(() => {
    if (isAdding) return;
    if (editable) {
      const current = currentValue.current;
      const initial = Array.isArray(current) ? current.join("\n") : current ?? "";
      latestDraft.current = initial;
      setDraft(initial);
      setDirty(false);
      setError(null);
    } else {
      setDraft(null);
      setDirty(false);
      setError(null);
    }
  }, [editable, isAdding]);

  useEffect(() => {
    onPendingChange?.(field, editable && (dirty || saving || Boolean(error)));
  }, [dirty, editable, error, field, onPendingChange, saving]);

  const save = useCallback(async (text: string, autosave = false): Promise<void> => {
    const items = text.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
    const corrected = isList ? items : text.trim();
    setSaving(true);
    try {
      await correct({ sourceId, field, value: corrected.length > 0 ? corrected : undefined });
      setError(null);
      if (autosave) {
        if (latestDraft.current === text) setDirty(false);
      } else {
        setDraft(null);
        onFinish?.();
      }
    } catch (refusal: unknown) {
      setError(refusalMessage(refusal, "Failed to save the correction."));
    } finally {
      setSaving(false);
    }
  }, [correct, field, isList, onFinish, sourceId]);

  useEffect(() => {
    if (!editable || draft === null || !dirty || saving || error) return;
    const timer = window.setTimeout(() => void save(draft, true), 500);
    return () => window.clearTimeout(timer);
  }, [dirty, draft, editable, error, save, saving]);

  return (
    <div className="grid gap-1" data-field={field}>
      <dt className="flex items-center gap-2 text-xs font-semibold text-muted-foreground">
        {label}
        {edited ? <Badge data-edited variant="outline">Edited</Badge> : null}
      </dt>
      <dd className="m-0 text-sm leading-relaxed text-foreground">
        {editable && draft !== null ? (
          <div className="grid gap-2">
            <Textarea
              aria-label={label}
              value={draft}
              onChange={(event) => {
                latestDraft.current = event.target.value;
                setDraft(event.target.value);
                setDirty(true);
                setError(null);
              }}
              onBlur={() => {
                if (dirty && !saving) void save(draft, true);
              }}
              disabled={saving}
            />
            {isList ? <p className="m-0 text-xs text-muted-foreground">One item per line.</p> : null}
            {error ? <p role="alert" className="m-0 text-sm text-destructive">{error}</p> : null}
            {saving || dirty ? <p role="status" className="m-0 text-xs text-muted-foreground">{saving ? "Saving…" : "Changes will save automatically."}</p> : null}
          </div>
        ) : draft === null ? (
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
              <Button type="submit" size="sm" disabled={saving || Boolean(onFinish && draft.trim() === "")}>Save</Button>
              <Button type="button" variant="outline" size="sm" onClick={() => { setDraft(null); setError(null); onFinish?.(); }}>Cancel</Button>
            </div>
          </form>
        )}
      </dd>
    </div>
  );
}
