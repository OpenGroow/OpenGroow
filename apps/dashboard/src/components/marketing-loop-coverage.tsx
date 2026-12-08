"use client";

import type { LoopCoverage } from "@opengroow/protocol/loop-view";
import { COVERAGE_STATUS } from "@/components/opengroow/mission-status";
import { StatusBadge } from "@/components/opengroow/status-badge";
import { formatInstant, PageLink } from "@/src/components/loop-item";

// Feedback coverage (PRD marketing-loop-v1 §7): whether the results of each format and destination are measured.

export function MarketingLoopCoverage({ instanceId, coverage, days, partial }: { instanceId: string; coverage: LoopCoverage[]; days: number; partial: boolean }) {
  return (
    <div className="grid gap-2">
      <p className="m-0 text-sm font-semibold">Feedback coverage, last {days} days</p>
      {coverage.length === 0 ? <p className="m-0 text-sm text-muted-foreground">Add a Production target to see whether its results are measured.</p> : null}
      <ul className="m-0 grid list-none gap-1 p-0 text-sm">
        {coverage.map(({ format, target, destination, state, lastMeasuredAt }) => (
          <li key={`${format} ${target}`} className="flex flex-wrap items-center gap-2 break-words">
            <span>
              {format} on {destination}
            </span>
            <StatusBadge {...COVERAGE_STATUS[state]} />
            {state === "failing" ? (
              <>
                <span className="text-muted-foreground">{lastMeasuredAt === undefined ? "Never measured" : `Last measured ${formatInstant(lastMeasuredAt)}`}</span>
                <PageLink instanceId={instanceId} path="analytics" />
              </>
            ) : null}
          </li>
        ))}
      </ul>
      {partial ? <p className="m-0 text-sm text-status-warning">Too many publications or readings to check them all: the loop is not called closed.</p> : null}
    </div>
  );
}
