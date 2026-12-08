"use client";

import { useState } from "react";
import { useMutation } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { Card } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { useConfirmedChange, type Confirmation } from "@/src/components/automation-preview";
import type { LoopSettingsView } from "@/src/components/marketing-loop-settings";
import { refusalMessage } from "@/src/lib/convex-error";

// The automation switch of the Marketing Loop (ADR-100): off until the user turns it on.

export function MarketingLoopAutomation({ instanceId, settings }: { instanceId: string; settings: LoopSettingsView }) {
  const turnOn = useMutation(api.marketing_loop.turnAutomationOn);
  const turnOff = useMutation(api.marketing_loop.turnAutomationOff);
  const [error, setError] = useState<string | null>(null);
  const change = useConfirmedChange(
    ({ seen, exclude }: Confirmation) =>
      turnOn({
        instanceId,
        ...(seen ? { seen: seen as Id<"plannedContents">[] } : {}),
        ...(exclude ? { exclude: exclude as Id<"plannedContents">[] } : {}),
      }),
    { onRefused: setError },
  );
  const unsaved = !settings.automation && settings.timezone === null;

  async function toggle(on: boolean): Promise<void> {
    setError(null);
    if (on) return await change.submit();
    try {
      await turnOff({ instanceId });
    } catch (caught: unknown) {
      setError(refusalMessage(caught, "Automation could not be turned off."));
    }
  }

  return (
    <Card className="grid gap-2 p-6">
      <label className="flex items-center gap-3 text-base font-semibold">
        <Switch checked={settings.automation} disabled={unsaved || change.pending} onCheckedChange={(on) => void toggle(on)} />
        Automation: {settings.automation ? "On" : "Off"}
      </label>
      <p className="m-0 text-sm text-muted-foreground">
        {unsaved
          ? "Save the settings first: publication dates are computed in your timezone."
          : "When on, each approved content starts its production the lead time before its publication."}
      </p>
      {error ? <p role="alert" className="m-0 text-sm text-destructive">{error}</p> : null}
      {change.dialog}
    </Card>
  );
}
