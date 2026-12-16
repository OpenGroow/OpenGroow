"use client";

import { useState, type ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
import type { LoopCoverage, LoopItem, LoopPhaseView } from "@opengroow/protocol/loop-view";
import type { PlanningOptions } from "@opengroow/protocol/strategic-configuration";
import { LOOP_PHASE_LABELS, type LoopPhase } from "@opengroow/protocol/marketing-loop";
import { phaseIssues } from "@/components/opengroow/loop-phase-presentation";
import { STATUS_DOTS, type StatusTone } from "@/components/opengroow/status-badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import type { PlannedContentView } from "@/src/components/content-plan-types";

/** What `loop_phases.get` returns: derived on read (ADR-097). */
export type LoopOverview = {
  projectName?: string;
  readiness: "ready" | "incomplete";
  readyCount: number;
  requiredCount: number;
  phases: LoopPhaseView[];
  /** Configured, nothing blocked and every Production target and destination measured. */
  closed: boolean;
  coverage: LoopCoverage[];
  coveragePartial: boolean;
  nextReviewAt: number | null;
  /** Why nothing will be planned automatically: the Review of the preparation failed (ADR-108). */
  planningStopped: LoopItem | null;
  unavailableFormats: NonNullable<PlanningOptions["unavailable"]>;
  /** Approved contents not produced yet. */
  contents: PlannedContentView[];
};

export type LoopIssue = { phase: LoopPhase; message: string; tone: StatusTone };

/** What stops or limits the loop. Waiting for an approval is not an issue. */
export function loopIssues({ planningStopped, phases }: LoopOverview): LoopIssue[] {
  const issues = [
    // Said first, under Learn.
    ...(planningStopped ? [{ phase: "learn" as const, message: planningStopped.message, tone: "warning" as const }] : []),
    ...phases.flatMap((view) => phaseIssues(view, null).map(({ message, tone }) => ({ phase: view.phase, message, tone }))),
  ];
  return issues.filter((issue, index) => issues.findIndex((other) => other.phase === issue.phase && other.message === issue.message) === index);
}

type Props = { period: ReactNode; configuration?: ReactNode; issues: LoopIssue[]; notice: string | null; onSelect: (phase: LoopPhase) => void };

/** The page header's actions: the current cycle, and the issues opened on demand. */
export function MarketingLoopHeader({ period, configuration, issues, notice, onSelect }: Props) {
  const [open, setOpen] = useState(false);
  const count = issues.length + (notice ? 1 : 0);
  return (
    <div className="flex flex-wrap items-center gap-2">
      {period ? <div className="mr-4">{period}</div> : null}
      {count > 0 ? (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger render={<Button variant="ghost" />}>
            <TriangleAlert aria-hidden="true" className="text-status-warning" />
            {count} {count === 1 ? "issue" : "issues"}
          </PopoverTrigger>
          <PopoverContent align="end" className="max-h-[70vh] w-[32rem] max-w-[calc(100vw-2rem)] overflow-x-hidden overflow-y-auto">
            <ul className="m-0 grid list-none grid-cols-1 gap-1 p-0 wrap-anywhere">
              {notice ? <li className="p-2 text-sm text-muted-foreground">{notice}</li> : null}
              {issues.map(({ phase, message, tone }, index) => (
                <li key={`${index}-${message}`}>
                  <Button
                    type="button"
                    variant="ghost"
                    className="h-auto w-full items-start justify-start gap-2 py-2 text-left whitespace-normal"
                    onClick={() => {
                      onSelect(phase);
                      setOpen(false);
                    }}
                  >
                    <span aria-hidden="true" className={cn("mt-1.5 size-2 shrink-0 rounded-full", STATUS_DOTS[tone])} />
                    <span className="min-w-0">
                      <span className="block font-medium">{LOOP_PHASE_LABELS[phase]}</span>
                      <span className="block font-normal text-muted-foreground">{message}</span>
                    </span>
                  </Button>
                </li>
              ))}
            </ul>
          </PopoverContent>
        </Popover>
      ) : null}
      {configuration}
    </div>
  );
}
