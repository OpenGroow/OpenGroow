"use client";

import { Textarea } from "@/components/ui/textarea";

/** The Mission Brief limit, the same as a Planned Content brief (mirrors the Convex rule). */
export const MISSION_BRIEF_MAX_CHARS = 4000;

/** The optional Brief text area of the Mission and Schedule forms. */
export function MissionBriefField(props: { value: string; onChange: (value: string) => void }) {
  const { value, onChange } = props;
  return (
    <label className="grid gap-1.5">
      <span className="text-sm font-semibold text-muted-foreground">Brief (optional)</span>
      <Textarea
        aria-label="Brief"
        value={value}
        maxLength={MISSION_BRIEF_MAX_CHARS}
        rows={3}
        placeholder="Guidance for this Mission, in your own words"
        onChange={(event) => onChange(event.target.value)}
      />
      <span className="text-xs text-muted-foreground">
        {value.length} / {MISSION_BRIEF_MAX_CHARS}
      </span>
    </label>
  );
}
