"use client";

import { useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { STATUS_DOTS } from "@/components/opengroow/status-badge";
import { cn } from "@/lib/utils";
import { formatDay } from "@/src/components/marketing-loop-metrics";

// The current and the next Strategic Cycle of the Project (ADR-108, issue #430), read from its persisted cycles.

type CycleDates = { startedAt?: number; expectedEndAt?: number };
export type EngineCycle = CycleDates & { _id: string; number: number; status: string; hasDraft?: boolean };
export type EngineCycles = { active: EngineCycle | null; next: EngineCycle | null } | null | undefined;

/** Days of the calendar between two instants, in the browser's timezone. */
const daysBetween = (from: number, to: number) => Math.round((new Date(to).setHours(0, 0, 0, 0) - new Date(from).setHours(0, 0, 0, 0)) / 86_400_000);

/** How far the active cycle is, from 0 to 1; null outside a cycle, or while its dates are not fixed. */
export function cycleProgress(cycle: CycleDates | null | undefined, now = Date.now()): number | null {
  if (cycle?.startedAt === undefined || cycle.expectedEndAt === undefined || cycle.expectedEndAt <= cycle.startedAt) return null;
  return Math.min(Math.max((now - cycle.startedAt) / (cycle.expectedEndAt - cycle.startedAt), 0), 1);
}

/** What the next cycle is waiting for. */
function nextState(next: EngineCycle): string {
  if (next.status === "scheduled") return next.startedAt === undefined ? "approved" : `starts ${formatDay(next.startedAt)}`;
  return next.hasDraft ? "draft waiting for approval" : "being prepared";
}

/** The current cycle as the page header shows it, in a ring on its day, then its execution, then the next cycle. */
export function CycleHeader({ cycles }: { cycles: EngineCycles }) {
  const execution = useQuery(api.strategic_cycles.execution, cycles?.active ? { cycleId: cycles.active._id as Id<"strategicCycles"> } : "skip") as { planned: number; published: number } | null | undefined;
  if (!cycles) return null;
  const { active, next } = cycles;
  const nextLine = next ? <p className="m-0 text-xs text-muted-foreground">Next cycle #{next.number} · {nextState(next)}</p> : null;
  if (!active) {
    // Between cycles the badge says where the next one stands, not that nothing exists.
    const label = next ? `Cycle #${next.number} · ${nextState(next)}` : "No cycle yet";
    const tone = !next ? "neutral" : next.status === "scheduled" ? "active" : next.hasDraft ? "info" : "progress";
    return (
      <p className="m-0 flex w-fit items-center gap-2.5 rounded-full border border-border bg-card/60 px-4 py-2 text-sm">
        <span aria-hidden="true" className={cn("size-2.5 rounded-full", STATUS_DOTS[tone])} />
        {label}
      </p>
    );
  }
  const { startedAt, expectedEndAt } = active;
  const dated = startedAt !== undefined && expectedEndAt !== undefined;
  const length = dated ? daysBetween(startedAt, expectedEndAt) : 0;
  // The first day is day 1; a cycle past its end stays on its last day until it closes.
  const day = dated ? Math.min(daysBetween(startedAt, Date.now()) + 1, length) : 0;
  return (
    <div className="grid gap-1">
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
          <span className="font-semibold">Current cycle #{active.number}</span>
          {dated ? <span className="text-muted-foreground">{formatDay(startedAt)} – {formatDay(expectedEndAt)}</span> : null}
          {execution && execution.planned > 0 ? <span className="text-muted-foreground">{execution.published} of {execution.planned} published</span> : null}
        </p>
      </div>
      {nextLine}
    </div>
  );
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
