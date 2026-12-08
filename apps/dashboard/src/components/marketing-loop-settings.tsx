"use client";

import { useState } from "react";
import { useMutation } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { MAX_LEAD_TIME_HOURS, MIN_LEAD_TIME_HOURS } from "@opengroow/protocol/marketing-loop";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useConfirmedChange, type Confirmation } from "@/src/components/automation-preview";

export type LoopSettingsView = {
  automation: boolean;
  /** Null until the settings are first saved. */
  timezone: string | null;
  publicationTime: string;
  leadTimeHours: number;
};

export function MarketingLoopSettings({ instanceId, settings }: { instanceId: string; settings: LoopSettingsView }) {
  const configure = useMutation(api.marketing_loop.configure);
  const [timezone, setTimezone] = useState(settings.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [publicationTime, setPublicationTime] = useState(settings.publicationTime);
  const [leadTime, setLeadTime] = useState(String(settings.leadTimeHours));
  const [status, setStatus] = useState<{ error: string } | "saved" | null>(null);

  // While automation is on, a change that would start contents is confirmed first (ADR-100).
  const change = useConfirmedChange(
    ({ seen, exclude }: Confirmation) =>
      configure({
        instanceId,
        timezone: timezone.trim(),
        publicationTime,
        leadTimeHours: leadTime.trim() === "" ? NaN : Number(leadTime),
        ...(seen ? { seen: seen as Id<"plannedContents">[] } : {}),
        ...(exclude ? { exclude: exclude as Id<"plannedContents">[] } : {}),
      }),
    { onApplied: () => setStatus("saved"), onRefused: (error) => setStatus({ error }) },
  );

  async function save(): Promise<void> {
    setStatus(null);
    await change.submit();
  }

  return (
    <Card className="grid gap-4 p-6">
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid gap-1 text-xs font-semibold text-muted-foreground">
          Timezone
          <Input name="timezone" list="loop-timezones" value={timezone} onChange={(e) => setTimezone(e.target.value)} className="w-56" />
          <datalist id="loop-timezones">
            {Intl.supportedValuesOf("timeZone").map((zone) => (
              <option key={zone} value={zone} />
            ))}
          </datalist>
        </label>
        <label className="grid gap-1 text-xs font-semibold text-muted-foreground">
          Publication time
          <Input name="publicationTime" type="time" value={publicationTime} onChange={(e) => setPublicationTime(e.target.value)} className="w-32" />
        </label>
        <label className="grid gap-1 text-xs font-semibold text-muted-foreground">
          Lead time (hours)
          <Input
            name="leadTimeHours"
            type="number"
            min={MIN_LEAD_TIME_HOURS}
            max={MAX_LEAD_TIME_HOURS}
            step={1}
            value={leadTime}
            onChange={(e) => setLeadTime(e.target.value)}
            className="w-28"
          />
        </label>
        <Button type="button" disabled={change.pending} onClick={() => void save()}>
          Save settings
        </Button>
      </div>
      {status === "saved" ? <p role="status" className="m-0 text-sm text-muted-foreground">Settings saved.</p> : null}
      {status !== null && status !== "saved" ? <p role="alert" className="m-0 text-sm text-destructive">{status.error}</p> : null}
      {change.dialog}
    </Card>
  );
}
