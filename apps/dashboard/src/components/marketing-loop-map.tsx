"use client";

import type { CSSProperties } from "react";
import type { LoopOutcomes, LoopPhaseView } from "@opengroow/protocol/loop-view";
import { LOOP_PHASE_LABELS, type LoopPhase } from "@opengroow/protocol/marketing-loop";
import { inProgress, LOOP_PHASE_LOOK, phaseState } from "@/components/opengroow/loop-phase-presentation";
import { STATUS_DOTS } from "@/components/opengroow/status-badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { LoopOverview } from "@/src/components/marketing-loop-header";
import { StrategicCycle } from "@/src/components/marketing-loop-cycle";
import { formatDay, headlineMetric, metricValue } from "@/src/components/marketing-loop-metrics";

// The Marketing Loop around its intelligence core (ADR-097): Learn sits at the centre of the ring. The operating loop
// runs Plan → Produce → Distribute → Measure → Learn, and research (Discover → Understand) feeds Learn from outside.

/** The ring in the units of a 100×100 box: Learn is at its centre, the other phases sit on it. */
const RADIUS = 39;
/** The degrees of the ring left free on each side of a node. */
const NODE_GAP = 17;
/** The part of a radius left free between the Learn node and a node of the ring. */
const SPOKE = { inner: 14.5, outer: 27 };

/** Where each phase sits on the ring, in degrees clockwise from the right. */
const ANGLES: Record<Exclude<LoopPhase, "learn">, number> = {
  discover: 180,
  understand: 240,
  plan: 300,
  produce: 0,
  distribute: 60,
  measure: 120,
};

const point = (angle: number, radius = RADIUS) => {
  const radians = (angle * Math.PI) / 180;
  return { x: 50 + radius * Math.cos(radians), y: 50 + radius * Math.sin(radians) };
};

const arc = (from: number, to: number) => {
  const start = point(from + NODE_GAP);
  const end = point(to - NODE_GAP);
  return `M ${start.x} ${start.y} A ${RADIUS} ${RADIUS} 0 0 1 ${end.x} ${end.y}`;
};

const spoke = (angle: number, toward: "learn" | "ring") => {
  const [start, end] = toward === "learn" ? [SPOKE.outer, SPOKE.inner] : [SPOKE.inner, SPOKE.outer];
  const from = point(angle, start);
  const to = point(angle, end);
  return `M ${from.x} ${from.y} L ${to.x} ${to.y}`;
};

type Arrow = { from: LoopPhase; d: string };

const ARROWS: Arrow[] = [
  { from: "discover", d: arc(ANGLES.discover, ANGLES.understand) },
  { from: "understand", d: spoke(ANGLES.understand, "learn") },
  { from: "learn", d: spoke(ANGLES.plan, "ring") },
  { from: "plan", d: arc(ANGLES.plan, ANGLES.produce + 360) },
  { from: "produce", d: arc(ANGLES.produce, ANGLES.distribute) },
  { from: "distribute", d: arc(ANGLES.distribute, ANGLES.measure) },
  { from: "measure", d: spoke(ANGLES.measure, "learn") },
];

const headlineOf = (phase: LoopPhase, overview: LoopOverview, outcomes: LoopOutcomes) => {
  if (phase === "learn") return outcomes.learn ? `Reviewed ${formatDay(outcomes.learn.reviewedAt)}` : "Not reviewed yet";
  if (phase === "measure" && overview.coverage.length > 0) {
    const measured = overview.coverage.filter((entry) => entry.state === "measured").length;
    return `${measured}/${overview.coverage.length} measured`;
  }
  const shown = headlineMetric(outcomes.metrics[phase]);
  return shown ? `${metricValue(shown)} ${shown.short}` : "";
};

type Props = {
  overview: LoopOverview;
  outcomes: LoopOutcomes;
  selected: LoopPhase;
  onSelect: (phase: LoopPhase) => void;
};

export function MarketingLoopMap({ overview, outcomes, selected, onSelect }: Props) {
  const { phases, nextReviewAt } = overview;
  return (
    <nav aria-label="Loop phases" className="min-w-0">
      <div className="@container relative mx-auto w-full max-w-2xl md:aspect-square md:max-w-[min(42rem,max(28rem,calc((100dvh-16rem)/var(--zoom,1)-4.5rem)))]">
        <svg aria-hidden="true" viewBox="0 0 100 100" className="absolute inset-0 hidden size-full text-muted-foreground md:block">
          <defs>
            <marker id="loop-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="2.4" markerHeight="2.4" markerUnits="userSpaceOnUse" orient="auto">
              <path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" />
            </marker>
          </defs>
          {ARROWS.map(({ from, d }) => (
            <path
              key={from}
              d={d}
              fill="none"
              stroke="currentColor"
              strokeWidth={0.4}
              markerEnd="url(#loop-arrow)"
            />
          ))}
        </svg>

        <ol className="m-0 grid list-none grid-cols-2 gap-3 p-0 md:static md:block">
          {phases.map((view) => (
            <Node
              key={view.phase}
              view={view}
              position={view.phase === "learn" ? { x: 50, y: 50 } : point(ANGLES[view.phase])}
              headline={headlineOf(view.phase, overview, outcomes)}
              running={inProgress(view, outcomes.metrics[view.phase])}
              pressed={view.phase === selected}
              onSelect={onSelect}
            />
          ))}
        </ol>
      </div>

      <StrategicCycle reviewedAt={outcomes.window.days === undefined ? outcomes.window.from : undefined} nextReviewAt={nextReviewAt} />
    </nav>
  );
}

type NodeProps = {
  view: LoopPhaseView;
  position: { x: number; y: number };
  headline: string;
  running: boolean;
  pressed: boolean;
  onSelect: (phase: LoopPhase) => void;
};

function Node({ view, position, headline, running, pressed, onSelect }: NodeProps) {
  const { icon: Icon, text, selected } = LOOP_PHASE_LOOK[view.phase];
  const state = phaseState(view);
  const core = view.phase === "learn";
  return (
    <li
      style={{ "--x": `${position.x}%`, "--y": `${position.y}%` } as CSSProperties}
      className={cn(
        "flex justify-center md:absolute md:top-(--y) md:left-(--x) md:-translate-x-1/2 md:-translate-y-1/2",
        core && "order-first col-span-2",
      )}
    >
      <Button
        type="button"
        variant="tile"
        size="tile"
        title={state.label}
        aria-pressed={pressed}
        className={cn("relative size-28 md:size-[18cqw]", core && "size-36 md:size-[23cqw]", selected)}
        onClick={() => onSelect(view.phase)}
      >
        <span aria-hidden="true" className={cn("absolute top-[13%] right-[18%] size-2 rounded-full", STATUS_DOTS[state.tone])} />
        <Icon aria-hidden="true" className={cn(core ? "size-9" : "size-6", text)} />
        <span className={cn("font-semibold text-foreground", core ? "text-lg" : "text-sm")}>{LOOP_PHASE_LABELS[view.phase]}</span>
        <span className="text-xs font-normal whitespace-nowrap text-muted-foreground tabular-nums">{headline}</span>
        <span className="sr-only">{state.label}</span>
        {running ? (
          <>
            <span aria-hidden="true" className={cn("absolute -inset-2 animate-pulse rounded-full border-2 border-current motion-reduce:animate-none", text)} />
            <span className="sr-only">In progress</span>
          </>
        ) : null}
      </Button>
    </li>
  );
}
