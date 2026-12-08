"use client";

import type { LoopCoverage, LoopItem, LoopPhaseView } from "@opengroow/protocol/loop-view";
import type { PlanningOptions } from "@opengroow/protocol/content-planning-config";
import { LOOP_PHASE_LABELS } from "@opengroow/protocol/marketing-loop";
import { StatusBadge } from "@/components/opengroow/status-badge";
import { Card } from "@/components/ui/card";
import type { PlannedContentView } from "@/src/components/content-plan-types";
import { formatInstant, LoopItemList } from "@/src/components/loop-item";
import { MarketingLoopAutomation } from "@/src/components/marketing-loop-automation";
import { MarketingLoopCoverage } from "@/src/components/marketing-loop-coverage";
import type { LoopSettingsView } from "@/src/components/marketing-loop-settings";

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
  /** The analysis period the coverage is read over. */
  coverageDays: number;
  coveragePartial: boolean;
  nextReviewAt: number | null;
  /** Why, with automation on, no Strategic Review will lead to a plan (ADR-099). */
  planningStopped: LoopItem | null;
  unavailableFormats: NonNullable<PlanningOptions["unavailable"]>;
  /** Approved contents not produced yet. */
  contents: PlannedContentView[];
};

/** The state of the loop: readiness, whether it is closed, automation, what blocks it and when it is next reviewed. */
export function MarketingLoopHeader({ instanceId, overview, settings }: { instanceId: string; overview: LoopOverview; settings: LoopSettingsView }) {
  const { projectName, readiness, readyCount, requiredCount, phases, nextReviewAt, planningStopped } = overview;
  const blockers = phases.flatMap((view) =>
    [...view.blockers, ...(view.required ? view.missing : [])].map((item) => ({ ...item, prefix: LOOP_PHASE_LABELS[view.phase] })),
  );
  return (
    <section aria-label="Loop status">
      <Card className="grid gap-4 p-6">
        <div className="flex flex-wrap items-center gap-3">
          {projectName ? <span className="text-lg font-semibold">{projectName}</span> : null}
          <StatusBadge tone={readiness === "ready" ? "active" : "warning"} label={readiness === "ready" ? "Ready" : "Incomplete"} />
          <span className="text-sm text-muted-foreground">
            {readyCount} of {requiredCount} required phases ready
          </span>
          <StatusBadge tone={overview.closed ? "active" : "neutral"} label={overview.closed ? "Closed loop" : "Loop not closed"} />
        </div>
        <MarketingLoopAutomation instanceId={instanceId} settings={settings} />
        <p className="m-0 text-sm">Next Strategic Review: {nextReviewAt === null ? "none scheduled" : formatInstant(nextReviewAt)}</p>
        {planningStopped ? (
          <div role="alert" className="text-status-warning">
            <LoopItemList instanceId={instanceId} items={[planningStopped]} />
          </div>
        ) : null}
        {blockers.length > 0 ? (
          <div className="grid gap-2">
            <p className="m-0 text-sm font-semibold">What blocks the loop</p>
            <LoopItemList instanceId={instanceId} items={blockers} />
          </div>
        ) : null}
        <MarketingLoopCoverage instanceId={instanceId} coverage={overview.coverage} days={overview.coverageDays} partial={overview.coveragePartial} />
      </Card>
    </section>
  );
}
