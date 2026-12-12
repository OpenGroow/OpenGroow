"use client";

import { CircleAlert, Clock } from "lucide-react";
import type { LoopMetric, LoopOutcomes, LoopPhaseView } from "@opengroow/protocol/loop-view";
import { LOOP_PHASE_LABELS, NO_PRODUCTION_TARGET } from "@opengroow/protocol/marketing-loop";
import { inProgress, LOOP_PHASE_LOOK, phaseIssues, phaseState, uniqueByMessage } from "@/components/opengroow/loop-phase-presentation";
import { STATUS_DOTS } from "@/components/opengroow/status-badge";
import { SheetTitle } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { MarketingLoopAgents, type ImageOf } from "@/src/components/marketing-loop-agents";
import type { LoopOverview } from "@/src/components/marketing-loop-header";
import type { SingleTypeView } from "@/src/components/marketing-loop-jobs";
import { formatCalendarDay, metricValue } from "@/src/components/marketing-loop-metrics";
import { Ring } from "@/src/components/marketing-loop-ring";
import { PhaseAction, PhaseAttention } from "@/src/components/marketing-loop-panel";
import { PhaseResults } from "@/src/components/marketing-loop-results";
import { StrategicReviewSchedule } from "@/src/components/marketing-loop-schedule";
import { PrepareCycleButton } from "@/src/components/strategic-cycle-prepare";
import { CancelCycleButtons } from "@/src/components/strategic-cycle-cancel";

/** The most issues the panel lists: the rest is on the page that handles them. */
const SHOWN = 3;

type Props = {
  instanceId: string;
  view: LoopPhaseView;
  overview: LoopOverview;
  outcomes: LoopOutcomes;
  singleTypes: SingleTypeView[];
  imageOf: ImageOf;
};

/**
 * The summary of the selected Loop phase, in a sheet on the right: what needs the user under its title, then what it produced, then what powers
 * it. A failure never hides the results.
 */
export function MarketingLoopPhase({ instanceId, view, overview, outcomes, singleTypes, imageOf }: Props) {
  const { phase, waiting } = view;
  const label = LOOP_PHASE_LABELS[phase];
  const { icon: Icon, text, description, destination, explore, action } = LOOP_PHASE_LOOK[phase];
  const state = phaseState(view);
  const metrics = outcomes.metrics[phase];
  const running = inProgress(view, metrics);
  const stateLabel = running ? `${state.label} · In progress` : state.label;
  // A missing production target has its own empty state; an optional phase that is not set up is not broken.
  const items = uniqueByMessage([
    ...phaseIssues(view, overview.planningStopped).filter((item) => item.message !== NO_PRODUCTION_TARGET),
    ...waiting.map((item) => ({ ...item, tone: "info" as const })),
  ]);
  const create = phase === "create";
  const discovered = metrics.find((metric) => metric.short === "new");
  // What waits for the user's approval is counted once, on the action that leads to it.
  const reviewed = create ? "to validate" : phase === "plan" ? "to approve" : null;
  const waitingReview = metrics.find((metric) => metric.short === reviewed && metric.value > 0);
  const actionLabel = waitingReview ? `${create ? "Review Missions" : "Review Content Plans"} (${metricValue(waitingReview)})` : explore;
  const lines = waitingReview ? items.filter((item) => item.tone !== "info") : items;
  const missed = create ? outcomes.create.missed : 0;
  const attention = [
    ...lines.slice(0, SHOWN),
    ...(missed > 0 ? [{ message: `${missed} missed production start${missed === 1 ? "" : "s"}`, path: "content-plans", tone: "warning" as const }] : []),
  ];
  return (
    <section aria-label={label} className="min-w-0">
      <div className="grid gap-7 px-5 py-7">
        <div className="grid gap-2">
          <div className="flex items-center gap-3">
            <Icon aria-hidden="true" className={cn("size-6 shrink-0", text)} />
            <SheetTitle render={<h2 />} className="flex-1 text-2xl">{label}</SheetTitle>
            <Tooltip>
              <TooltipTrigger delay={100} render={<span tabIndex={0} />} className="flex shrink-0 cursor-default rounded-full p-1.5">
                <span aria-hidden="true" className={cn("size-2.5 rounded-full", STATUS_DOTS[state.tone], running && "animate-pulse motion-reduce:animate-none")} />
                <span className="sr-only">{stateLabel}</span>
              </TooltipTrigger>
              <TooltipContent>{stateLabel}</TooltipContent>
            </Tooltip>
          </div>
          <p className="m-0 text-sm text-muted-foreground">{description}</p>
          {phase === "learn" || phase === "plan" ? null : <p className="m-0 text-xs text-muted-foreground">Last {outcomes.window.days} days</p>}
          {attention.length > 0 ? (
            <div className="mt-1">
              <PhaseAttention instanceId={instanceId} items={attention} more={lines.length - Math.min(lines.length, SHOWN)} />
            </div>
          ) : null}
        </div>

        {phase === "publish" ? (
          <PublishingRing metrics={metrics} />
        ) : create || phase === "measure" ? (
          <HeadlineBlock metric={metrics.find((metric) => metric.short === (create ? "approved" : "measured"))} color={text} />
        ) : phase === "plan" ? (
          <>
            <PlanRing metrics={metrics} period={outcomes.plan.period} />
            <PrepareCycleButton instanceId={instanceId} />
            <CancelCycleButtons instanceId={instanceId} />
          </>
        ) : phase === "discover" ? (
          <>
            <HeadlineBlock metric={discovered && { ...discovered, label: "New sources discovered" }} color={text} />
            <AnalysisFigures metrics={metrics} color={text} />
          </>
        ) : null}

        <PhaseResults instanceId={instanceId} phase={phase} overview={overview} outcomes={outcomes} />

        {phase === "learn" ? <StrategicReviewSchedule instanceId={instanceId} learn={view} nextReviewAt={overview.nextReviewAt} /> : null}

        <MarketingLoopAgents view={view} imageOf={imageOf} singleTypes={singleTypes} />
        <PhaseAction instanceId={instanceId} path={destination} label={actionLabel} className={action} />
      </div>
    </section>
  );
}

const PUBLISHING_COLORS: Record<string, string> = { published: "text-tone-blue", failed: "text-status-error" };

/** Published and failed as parts of one ring. What is scheduled is the state now, listed apart under it. */
function PublishingRing({ metrics }: { metrics: LoopMetric[] }) {
  const segments = ["published", "failed"].flatMap((short) =>
    metrics
      .filter((metric) => metric.short === short)
      .map((metric) => ({ label: metric.label, value: metric.value, display: metricValue(metric), color: PUBLISHING_COLORS[short]! })),
  );
  return <Ring segments={segments} total={segments[0]?.display ?? "0"} label="Published" />;
}

/**
 * The one figure of Discover, Create and Measure, on one line. What is in production is not counted: the phase pulses
 * while it is.
 */
function HeadlineBlock({ metric, color }: { metric: LoopMetric | undefined; color: string }) {
  if (!metric) return null;
  return (
    <dl className="m-0">
      <div className="flex items-center gap-3 rounded-xl bg-background/60 px-4 py-3">
        <dd className={cn("order-1 m-0 text-4xl font-semibold tabular-nums", color)}>{metricValue(metric)}</dd>
        <dt className="order-2 text-base font-semibold">{metric.label}</dt>
      </div>
    </dl>
  );
}

/** The Sources analysed, large; under it, on one line, those still waiting and those that failed. */
function AnalysisFigures({ metrics, color }: { metrics: LoopMetric[]; color: string }) {
  const of = (short: string) => metrics.find((metric) => metric.short === short);
  const analyzed = of("ready");
  const others = [
    { metric: of("to analyse"), label: "Awaiting analysis", icon: Clock },
    { metric: of("failed"), label: "Failed", icon: CircleAlert },
  ];
  return (
    <dl className="m-0 grid gap-3 rounded-xl bg-background/60 p-4">
      {analyzed ? (
        <div className="flex flex-col">
          <dd className={cn("order-1 m-0 text-5xl font-semibold tabular-nums", color)}>{metricValue(analyzed)}</dd>
          <dt className="order-2 text-base font-semibold">{analyzed.label}</dt>
        </div>
      ) : null}
      <div className="flex items-center divide-x divide-border rounded-lg bg-muted/50 px-3 py-2 text-sm">
        {others.map(({ metric, label, icon: Icon }) =>
          metric ? (
            <div key={label} className="flex items-center gap-2 not-first:pl-3 first:flex-1 first:pr-3">
              <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              <dt className="flex-1 text-muted-foreground">{label}</dt>
              <dd className="m-0 font-semibold tabular-nums">{metricValue(metric)}</dd>
            </div>
          ) : null,
        )}
      </div>
      {metrics.some((metric) => metric.partial) ? <p className="m-0 text-xs text-muted-foreground">Partial historical data</p> : null}
    </dl>
  );
}

/** What was planned in the reporting window, approved or not yet, under the cycle of the current plan. */
function PlanRing({ metrics, period }: { metrics: LoopMetric[]; period: LoopOutcomes["plan"]["period"] }) {
  const segments = [
    { short: "approved", label: "Approved", color: "text-tone-cyan" },
    { short: "pending", label: "To approve", color: "text-status-paused" },
  ].map(({ short, label, color }) => {
    const metric = metrics.find((entry) => entry.short === short);
    return { label, color, value: metric?.value ?? 0, display: metric ? metricValue(metric) : "0" };
  });
  const planned = metrics.find((entry) => entry.short === "planned");
  return (
    <div className="grid gap-3">
      {period ? (
        <h3 className="m-0 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          {period.status === "draft" ? "Proposed" : "Current"} content plan · Cycle #{period.cycleNumber}
          {period.start && period.end ? ` · ${formatCalendarDay(period.start)} – ${formatCalendarDay(period.end)}` : ""}
        </h3>
      ) : null}
      <Ring segments={segments} total={planned ? metricValue(planned) : "0"} label="Planned" />
    </div>
  );
}
