"use client";

import type { LoopCoverage } from "@opengroow/protocol/loop-view";
import { ChartColumn } from "lucide-react";
import { LOOP_PHASE_LOOK } from "@/components/opengroow/loop-phase-presentation";
import { COVERAGE_STATUS } from "@/components/opengroow/mission-status";
import { StatusBadge } from "@/components/opengroow/status-badge";
import { formatInstant } from "@/src/components/loop-item";
import { SetupLink } from "@/src/components/marketing-loop-panel";

// Feedback coverage (PRD marketing-loop-v1 §7, strategic-cycles §8): whether the results of each format and destination are
// measured, by the latest reading tried, always dated so an old success never reads as a collection still working.

type Props = { instanceId: string; coverage: LoopCoverage[]; partial: boolean };

export function MarketingLoopCoverage({ instanceId, coverage, partial }: Props) {
  // Coverage is read target by target: without one there is nothing to list yet.
  if (coverage.length === 0 && !partial) {
    return (
      <SetupLink
        instanceId={instanceId}
        path="jobs"
        icon={ChartColumn}
        title="Feedback coverage"
        detail="Add a target to see what is measured."
        className={LOOP_PHASE_LOOK.measure.action}
      />
    );
  }
  return (
    <div className="grid gap-2">
      <p className="m-0 text-sm font-semibold">Feedback coverage</p>
      <ul className="m-0 grid list-none gap-1 p-0 text-sm">
        {coverage.map(({ format, target, destination, state, lastAttemptAt }) => (
          <li key={`${format} ${target}`} className="flex flex-wrap items-center gap-2 break-words">
            <span>
              {format} on {destination}
            </span>
            <StatusBadge {...COVERAGE_STATUS[state]} />
            {state === "not_measurable" ? null : (
              <span className="text-muted-foreground">{lastAttemptAt === undefined ? "Never measured" : `Latest reading ${formatInstant(lastAttemptAt)}`}</span>
            )}
          </li>
        ))}
      </ul>
      {partial ? <p className="m-0 text-sm text-status-warning">Too many publications or readings to check them all: this coverage is partial.</p> : null}
    </div>
  );
}
