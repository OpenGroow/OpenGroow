"use client";

import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import type { LoopPhaseView, LoopRecurrence } from "@opengroow/protocol/loop-view";
import { pad2, WEEKDAYS } from "@/src/components/instance-schedules-page";
import { formatDay } from "@/src/components/marketing-loop-metrics";
import { projectPagePath } from "@/src/lib/project-paths";

const UNITS = { daily: "Daily", weekly: "Weekly", monthly: "Monthly" };

function cadence({ unit, dayOfWeek, dayOfMonth, hour, minute }: LoopRecurrence) {
  const at = `at ${pad2(hour)}:${pad2(minute)}`;
  if (unit === "weekly") return `Every ${WEEKDAYS[dayOfWeek ?? 0]} ${at}`;
  return unit === "monthly" ? `Every month on day ${dayOfMonth ?? 1} ${at}` : `Every day ${at}`;
}

/**
 * When the Strategic Review runs and when the next one is: it has no recurrence of its own, a Strategic Cycle's
 * preparation runs it (ADR-108); a recurrence is still shown if a Job declares one.
 */
export function StrategicReviewSchedule({ instanceId, learn, nextReviewAt }: { instanceId: string; learn: LoopPhaseView; nextReviewAt: number | null }) {
  const review = learn.operations.find((operation) => operation.job);
  const recurrence = review && "recurrence" in review.trigger ? review.trigger.recurrence : null;
  const when = review && "when" in review.trigger ? review.trigger.when : null;
  return (
    <div className="grid gap-2">
      <h3 className="m-0 text-xs font-semibold tracking-wide text-muted-foreground uppercase">Strategic Review</h3>
      <div className="flex items-center justify-between gap-3">
        <p className="m-0 grid text-sm">
          <span className="text-base font-semibold">{recurrence ? UNITS[recurrence.unit] : (when ?? "Not scheduled")}</span>
          {recurrence ? <span className="text-muted-foreground">{cadence(recurrence)}</span> : null}
          {review?.job?.state === "paused" ? <span className="text-muted-foreground">Paused</span> : null}
          {nextReviewAt !== null ? <span className="text-muted-foreground">Next review {formatDay(nextReviewAt)}</span> : null}
        </p>
        <Link href={projectPagePath(instanceId, "jobs")} className="flex shrink-0 items-center gap-1 text-sm text-muted-foreground hover:underline">
          View job
          <ArrowUpRight aria-hidden="true" className="size-4" />
        </Link>
      </div>
    </div>
  );
}
