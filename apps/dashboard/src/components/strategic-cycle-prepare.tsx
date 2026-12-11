"use client";

import { useState } from "react";
import { CalendarPlus } from "lucide-react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import { Button } from "@/components/ui/button";
import { refusalMessage } from "@/src/lib/convex-error";

// "Prepare next cycle" in The Engine's Plan panel (ADR-108, issue #416): opens the preparation of the next Strategic
// Cycle and runs Content Planning for it. Offered while no next cycle has a draft waiting or is already scheduled.

type Cycles = { active: { number: number } | null; next: { number: number; status: string; hasDraft: boolean } | null } | null | undefined;

export function PrepareCycleButton({ instanceId }: { instanceId: string }) {
  const cycles = useQuery(api.strategic_cycles.current, { instanceId }) as Cycles;
  const prepare = useMutation(api.strategic_cycles.prepare);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!cycles || (cycles.next && (cycles.next.status !== "preparing" || cycles.next.hasDraft))) return null;

  async function start() {
    setError(null);
    setPending(true);
    try {
      await prepare({ instanceId });
    } catch (reason: unknown) {
      setError(refusalMessage(reason, "The next cycle could not be prepared."));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="grid gap-2">
      <Button type="button" variant="accent" className="w-fit" loading={pending} onClick={() => void start()}>
        <CalendarPlus aria-hidden="true" />
        Prepare next cycle
      </Button>
      {error ? <p role="alert" className="m-0 text-sm text-destructive">{error}</p> : null}
    </div>
  );
}
