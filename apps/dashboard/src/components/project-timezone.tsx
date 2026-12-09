"use client";

import { use, useEffect, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Globe, Save } from "lucide-react";
import { api } from "@convex/_generated/api";
import { SettingsCard } from "@/components/opengroow/settings-panel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { refusalMessage } from "@/src/lib/convex-error";

const browserTimezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** A Project created without a browser, or before it had a timezone, takes the browser's on its first visit. */
export function DefaultProjectTimezone({ params }: { params: Promise<{ projectId: string }> }) {
  const instanceId = decodeURIComponent(use(params).projectId);
  const saved = useQuery(api.project_timezone.get, { instanceId });
  const set = useMutation(api.project_timezone.set);
  const missing = saved?.timezone === null;
  useEffect(() => {
    // A refusal leaves UTC in force: the next visit tries again.
    if (missing) void Promise.resolve(set({ instanceId, timezone: browserTimezone() })).catch(() => {});
  }, [instanceId, missing, set]);
  return null;
}

export function ProjectTimezoneCard({ instanceId }: { instanceId: string }) {
  const saved = useQuery(api.project_timezone.get, { instanceId });
  const set = useMutation(api.project_timezone.set);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timezone = draft ?? saved?.timezone ?? "";

  async function save(): Promise<void> {
    setError(null);
    try {
      await set({ instanceId, timezone: timezone.trim() });
      setDraft(null);
    } catch (caught: unknown) {
      setError(refusalMessage(caught, "The timezone could not be saved."));
    }
  }

  return (
    <SettingsCard
      icon={Globe}
      tone="blue"
      title="Timezone"
      description="The days and times of your Content Plans are read in it. Approved contents and scheduled publications keep their instant."
    >
      <form
        className="flex flex-wrap gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Label htmlFor="project-timezone" className="sr-only">
          Timezone
        </Label>
        <Input id="project-timezone" list="project-timezones" value={timezone} onChange={(event) => setDraft(event.target.value)} className="w-64" />
        <datalist id="project-timezones">
          {Intl.supportedValuesOf("timeZone").map((zone) => (
            <option key={zone} value={zone} />
          ))}
        </datalist>
        <Button type="submit" disabled={draft === null || timezone.trim() === saved?.timezone}>
          <Save aria-hidden="true" />
          Save
        </Button>
      </form>
      {error ? <p role="alert" className="m-0 text-sm text-destructive">{error}</p> : null}
    </SettingsCard>
  );
}
