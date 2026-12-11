"use client";

import Link from "next/link";
import type { LoopOutcomes } from "@opengroow/protocol/loop-view";
import { projectPagePath } from "@/src/lib/project-paths";
import { formatDay } from "@/src/components/marketing-loop-metrics";

// The current Strategic Cycle: from the scheduled Strategic Review that opened it to the next one.

/** Days of the calendar between two instants, in the browser's timezone. */
const daysBetween = (from: number, to: number) => Math.round((new Date(to).setHours(0, 0, 0, 0) - new Date(from).setHours(0, 0, 0, 0)) / 86_400_000);

/** The reporting window as the page header shows it: for a cycle with an end, the day it is at, in a ring. */
export function CyclePeriod({ instanceId, window: { from, days }, nextReviewAt }: { instanceId: string; window: LoopOutcomes["window"]; nextReviewAt: number | null }) {
  // No scheduled Review has run yet (one run by hand opens no cycle): the rolling period, then when the first cycle opens.
  // The Strategic Review is a Job: its recurrence is set on the Jobs page.
  if (days !== undefined)
    return (
      <p className="m-0 text-sm text-muted-foreground">
        Last {days} days ·{" "}
        <Link href={projectPagePath(instanceId, "jobs")} className="underline-offset-4 hover:text-foreground hover:underline">
          {nextReviewAt === null ? "no review scheduled" : `first cycle starts ${formatDay(nextReviewAt)}`}
        </Link>
      </p>
    );
  const length = nextReviewAt === null ? 0 : daysBetween(from, nextReviewAt);
  // The first day is day 1; an overdue Review leaves the cycle on its last day.
  const day = Math.min(daysBetween(from, Date.now()) + 1, length);
  return (
    <div className="flex items-center gap-3">
      {length > 0 ? (
        <div className="relative size-12 shrink-0">
          <svg aria-hidden="true" viewBox="0 0 100 100" className="size-full -rotate-90" fill="none" strokeWidth={9}>
            <circle cx="50" cy="50" r="45" stroke="currentColor" className="text-muted" />
            <circle cx="50" cy="50" r="45" pathLength={100} stroke="currentColor" strokeLinecap="round" strokeDasharray={`${(day / length) * 100} 100`} className="text-tone-blue" />
          </svg>
          <p className="absolute inset-0 m-0 grid place-content-center text-xs font-semibold tabular-nums">
            {day}/{length}
          </p>
        </div>
      ) : null}
      <p className="m-0 grid text-sm tabular-nums">
        <span className="font-semibold">Current cycle</span>
        <span className="text-muted-foreground">{nextReviewAt === null ? `Since ${formatDay(from)}` : `${formatDay(from)} – ${formatDay(nextReviewAt)}`}</span>
      </p>
    </div>
  );
}

/** How far the current Strategic Cycle is, from 0 to 1; null outside a cycle (no scheduled Review has opened one, or none is scheduled). */
export function cycleProgress(openedAt: number | undefined, nextReviewAt: number | null, now = Date.now()): number | null {
  if (openedAt === undefined || nextReviewAt === null || nextReviewAt <= openedAt) return null;
  return Math.min(Math.max((now - openedAt) / (nextReviewAt - openedAt), 0), 1);
}

/**
 * The current cycle drawn on a round node's border, clockwise from the top. Placed in the node (which must be
 * `relative`), it sits on the middle of a 3px border.
 */
export function CycleRing({ progress, label }: { progress: number; label: string }) {
  const percent = Math.round(progress * 100);
  return (
    <svg
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      viewBox="0 0 100 100"
      className="pointer-events-none absolute -inset-[1.5px] -rotate-90 overflow-visible text-foreground"
      fill="none"
    >
      <circle cx="50" cy="50" r="50" pathLength={100} stroke="currentColor" strokeWidth={3} vectorEffect="non-scaling-stroke" strokeLinecap="round" strokeDasharray={`${percent} 100`} />
    </svg>
  );
}
