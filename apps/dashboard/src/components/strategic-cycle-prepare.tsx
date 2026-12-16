"use client";

import { useState } from "react";
import { CalendarPlus, RotateCcw } from "lucide-react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { refusalMessage } from "@/src/lib/convex-error";

// "Prepare next cycle" in The Engine's Plan panel (ADR-108, issues #416, #417): opens the preparation of the next
// Strategic Cycle, which runs the Strategic Review then Content Planning. Offered while no next cycle has a draft
// waiting, a Review running or is already scheduled. When the Review of the preparation failed, "Retry review" and
// "Plan without review" take its place.

type NextCycle = {
  _id: string;
  number: number;
  status: string;
  hasDraft: boolean;
  /** Its plan is not shown yet: its contents are under Feasibility Check (ADR-111). */
  checking?: boolean;
  review?: { status: "running" | "succeeded" | "failed" | "skipped"; error?: string };
  plannedWithoutReviewAt?: number;
};
type Cycles = { active: { number: number } | null; next: NextCycle | null } | null | undefined;

/** The pending name and the refusal of the cycle actions of The Engine, shared by the Plan panel and the next action. */
export function useCycleAction() {
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function run(name: string, action: () => Promise<unknown>, fallback: string) {
    setError(null);
    setPending(name);
    try {
      await action();
    } catch (reason: unknown) {
      setError(refusalMessage(reason, fallback));
    } finally {
      setPending(null);
    }
  }
  return { pending, error, run };
}

/** "Retry review" and "Plan without review", the two ways out of a failed Strategic Review of a preparation. */
export function ReviewFailedButtons({ cycleId, pending, run, retryLabel = "Retry review" }: {
  cycleId: Id<"strategicCycles">;
  pending: string | null;
  run: (name: string, action: () => Promise<unknown>, fallback: string) => Promise<void>;
  retryLabel?: string;
}) {
  const retryReview = useMutation(api.strategic_cycles.retryReview);
  const planWithoutReview = useMutation(api.strategic_cycles.planWithoutReview);
  return (
    <>
      <Button type="button" variant="accent" loading={pending === "retry"} onClick={() => void run("retry", () => retryReview({ cycleId }), "The review could not be retried.")}>
        <RotateCcw aria-hidden="true" />
        {retryLabel}
      </Button>
      <Button type="button" variant="outline" loading={pending === "plan"} onClick={() => void run("plan", () => planWithoutReview({ cycleId }), "The cycle could not be planned.")}>
        Plan without review
      </Button>
    </>
  );
}

/** What The Engine's next action already offers: the Plan panel then offers none of it a second time. */
const OFFERED_BY_NEXT_ACTION = new Set(["first_plan", "prepare_next", "retry_planning", "retry_review"]);

/**
 * Prepares the next cycle ahead of time, while the active one runs. Whatever The Engine's next action offers
 * (prepare, retry planning, retry review) is shown there, never twice.
 */
export function PrepareCycleButton({ instanceId }: { instanceId: string }) {
  const cycles = useQuery(api.strategic_cycles.current, { instanceId }) as Cycles;
  const prepare = useMutation(api.strategic_cycles.prepare);
  const control = useQuery(api.engine_control.get, { instanceId }) as { nextAction: { kind: string } | null } | null | undefined;
  const { pending, error, run } = useCycleAction();
  if (!cycles) return null;
  const offeredElsewhere = control?.nextAction ? OFFERED_BY_NEXT_ACTION.has(control.nextAction.kind) : false;
  const next = cycles.next;
  if (next && (next.status !== "preparing" || next.hasDraft)) return null;
  const alert = error ? <p role="alert" className="m-0 text-sm text-destructive">{error}</p> : null;

  if (next?.checking) {
    return <p className="m-0 text-sm text-muted-foreground">Cycle #{next.number}: its contents are being checked.</p>;
  }
  if (next?.review?.status === "running") {
    return <p className="m-0 text-sm text-muted-foreground">Cycle #{next.number}: the Strategic Review is running.</p>;
  }
  if (next?.review?.status === "failed" && next.plannedWithoutReviewAt === undefined) {
    const cycleId = next._id as Id<"strategicCycles">;
    return (
      <div className="grid gap-2">
        <p className="m-0 text-sm">
          The Strategic Review of Cycle #{next.number} failed{next.review.error ? `: ${next.review.error}` : "."}
        </p>
        {offeredElsewhere ? null : (
          <div className="flex flex-wrap gap-2">
            <ReviewFailedButtons cycleId={cycleId} pending={pending} run={run} />
          </div>
        )}
        {alert}
      </div>
    );
  }

  if (offeredElsewhere) return null;
  return (
    <div className="grid gap-2">
      <Button type="button" variant="accent" className="w-fit" loading={pending === "prepare"} onClick={() => void run("prepare", () => prepare({ instanceId }), "The next cycle could not be prepared.")}>
        <CalendarPlus aria-hidden="true" />
        Prepare next cycle
      </Button>
      {alert}
    </div>
  );
}
