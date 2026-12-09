"use client";

import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import type { LoopPhaseView, LoopRecurrence } from "@opengroow/protocol/loop-view";
import { pad2, WEEKDAYS } from "@/src/components/instance-schedules-page";
import { formatDay } from "@/src/components/marketing-loop-metrics";
import { projectPagePath } from "@/src/lib/project-paths";

const UNITS = { daily: "Daily", weekly: "Weekly", monthly: "Monthly" };

function when({ unit, dayOfWeek, dayOfMonth, hour, minute }: LoopRecurrence) {
  const at = `at ${pad2(hour)}:${pad2(minute)}`;
  if (unit === "weekly") return `Every ${WEEKDAYS[dayOfWeek ?? 0]} ${at}`;
  return unit === "monthly" ? `Every month on day ${dayOfMonth ?? 1} ${at}` : `Every day ${at}`;
}

/** How often the Strategic Review opens a cycle and when the next one is; both are changed on its Job. */
export function StrategicReviewSchedule({ instanceId, learn, nextReviewAt }: { instanceId: string; learn: LoopPhaseView; nextReviewAt: number | null }) {
  const review = learn.operations.find((operation) => operation.job && "recurrence" in operation.trigger);
  const recurrence = review && "recurrence" in review.trigger ? review.trigger.recurrence : null;
  return (
    <div className="grid gap-2">
      <h3 className="m-0 text-xs font-semibold tracking-wide text-muted-foreground uppercase">Strategic Review</h3>
      <div className="flex items-center justify-between gap-3">
        <p className="m-0 grid text-sm">
          <span className="text-base font-semibold">{recurrence ? UNITS[recurrence.unit] : "Not scheduled"}</span>
          {recurrence ? (
            <span className="text-muted-foreground">
              {when(recurrence)}
              {review?.job?.state === "paused" ? " · paused" : ""}
            </span>
          ) : null}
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
