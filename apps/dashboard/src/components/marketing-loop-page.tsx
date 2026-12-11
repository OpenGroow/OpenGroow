"use client";

import { use, useState } from "react";
import { useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { LoopOutcomes } from "@opengroow/protocol/loop-view";
import { SINGLE_JOB_TYPE_LABELS, type LoopPhase, type SingleJobType } from "@opengroow/protocol/marketing-loop";
import { STATE_LEGEND } from "@/components/opengroow/loop-phase-presentation";
import { STATUS_DOTS } from "@/components/opengroow/status-badge";
import { PageHeader } from "@/components/opengroow/page-header";
import { cn } from "@/lib/utils";
import { useImageOf } from "@/src/components/marketing-loop-agents";
import { CyclePeriod } from "@/src/components/marketing-loop-cycle";
import { loopIssues, MarketingLoopHeader, type LoopOverview } from "@/src/components/marketing-loop-header";
import type { SingleTypeView } from "@/src/components/marketing-loop-jobs";
import { MarketingLoopMap } from "@/src/components/marketing-loop-map";
import { MarketingLoopPhase } from "@/src/components/marketing-loop-phase";

// The Marketing Loop page (ADR-097): the marketing engine as a map of its phases. Jobs are run, scheduled and
// troubleshot on the Jobs page; this one shows what the engine accomplishes and which Agents power it.

type Props = { params: Promise<{ instanceId: string }> };

type LoopView = {
  singleTypes: SingleTypeView[];
  pausedByMigration: Array<{ jobId: string; type: SingleJobType; agentName: string }>;
};

export function MarketingLoopPage({ params }: Props) {
  const { instanceId } = use(params);
  return <MarketingLoopContent instanceId={decodeURIComponent(instanceId)} />;
}

/** The phase shown until the user picks one: the first that needs them. */
function phaseToShow(phases: LoopOverview["phases"]): LoopPhase {
  const needed =
    phases.find((view) => view.activity === "blocked") ??
    phases.find((view) => view.required && view.readiness !== "ready") ??
    phases.find((view) => view.activity === "waiting");
  return needed?.phase ?? "plan";
}

export function MarketingLoopContent({ instanceId }: { instanceId: string }) {
  const loop = useQuery(api.marketing_loop.get, { instanceId }) as LoopView | null | undefined;
  const overview = useQuery(api.loop_phases.get, { instanceId }) as LoopOverview | null | undefined;
  const outcomes = useQuery(api.loop_outcomes.get, { instanceId }) as LoopOutcomes | null | undefined;
  const imageOf = useImageOf(instanceId, outcomes);
  const [picked, setPicked] = useState<LoopPhase | null>(null);
  const selected = picked ?? (overview ? phaseToShow(overview.phases) : "plan");
  const view = overview?.phases.find((phase) => phase.phase === selected);
  const paused = loop?.pausedByMigration ?? [];
  const notice =
    paused.length > 0
      ? `Paused by the upgrade, as a Project now runs one Job of each type: ${paused.map((job) => `${SINGLE_JOB_TYPE_LABELS[job.type]} of ${job.agentName}`).join(", ")}.`
      : null;

  return (
    <div className="@container grid min-w-0 gap-10">
      <PageHeader
        title="The Engine"
        description={
          <>
            Your marketing engine, from insights to performance.
            <span className="mt-5 flex w-fit flex-wrap gap-x-5 gap-y-2 rounded-xl bg-card px-4 py-3 text-xs">
              {STATE_LEGEND.map(({ tone, label }) => (
                <span key={tone} className="flex items-center gap-1.5">
                  <span aria-hidden="true" className={cn("size-2 rounded-full", STATUS_DOTS[tone])} />
                  {label}
                </span>
              ))}
            </span>
          </>
        }
        action={
          overview ? (
            <MarketingLoopHeader period={outcomes ? <CyclePeriod window={outcomes.window} nextReviewAt={overview.nextReviewAt} /> : null} issues={loopIssues(overview)} notice={notice} onSelect={setPicked} />
          ) : null
        }
      />
      {loop === undefined || overview === undefined || outcomes === undefined ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
      {loop && overview && outcomes && view ? (
        <>
          <div className="grid min-w-0 items-start gap-6 [zoom:var(--zoom,1)] @4xl:grid-cols-[minmax(0,1fr)_26rem] [@media(min-width:1700px)_and_(min-height:850px)]:[--zoom:1.2] [@media(min-width:2200px)_and_(min-height:1100px)]:[--zoom:1.45]">
            <MarketingLoopMap instanceId={instanceId} overview={overview} outcomes={outcomes} selected={selected} onSelect={setPicked} />
            <MarketingLoopPhase key={view.phase} instanceId={instanceId} view={view} overview={overview} outcomes={outcomes} singleTypes={loop.singleTypes} imageOf={imageOf} />
          </div>
        </>
      ) : null}
    </div>
  );
}
