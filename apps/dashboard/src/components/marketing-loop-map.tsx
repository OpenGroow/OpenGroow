"use client";

import type { CSSProperties } from "react";
import type { LoopOutcomes, LoopPhaseView } from "@opengroow/protocol/loop-view";
import { LOOP_PHASE_LABELS, LOOP_PHASES, type LoopPhase } from "@opengroow/protocol/marketing-loop";
import Link from "next/link";
import { Palette } from "lucide-react";
import { inProgress, LOOP_PHASE_LOOK, phaseState } from "@/components/opengroow/loop-phase-presentation";
import { STATUS_DOTS } from "@/components/opengroow/status-badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { projectPagePath } from "@/src/lib/project-paths";
import type { LoopOverview } from "@/src/components/marketing-loop-header";
import { StrategicCycle } from "@/src/components/marketing-loop-cycle";
import { formatDay, headlineMetric, metricValue } from "@/src/components/marketing-loop-metrics";

// The Marketing Loop around the Brand Core (ADR-106): six phases on a ring, in loop order, Learn closing back to
// Discover. The Brand Core at the centre is the context of every phase, not a phase. A second arrow from Learn to Plan
// is the Strategic Memory every Content Planning reads.

/** The ring in the units of a 100×100 box: the Brand Core is at its centre, the phases sit on it. */
const RADIUS = 39;
/** The degrees of the ring left free on each side of a node. */
const NODE_GAP = 17;
/** How far from the centre the Learn → Plan arrow leaves and reaches the ring's nodes, and how close it bends. */
const MEMORY = { ends: 29, bend: 14, gap: 8 };

/** Where each phase sits on the ring, in degrees clockwise from the right. */
const ANGLES: Record<LoopPhase, number> = {
  discover: 240,
  plan: 300,
  create: 0,
  publish: 60,
  measure: 120,
  learn: 180,
};

const point = (angle: number, radius = RADIUS) => {
  const radians = (angle * Math.PI) / 180;
  return { x: 50 + radius * Math.cos(radians), y: 50 + radius * Math.sin(radians) };
};

const arc = (from: number, to: number) => {
  const start = point(from + NODE_GAP);
  const end = point((to <= from ? to + 360 : to) - NODE_GAP);
  return `M ${start.x} ${start.y} A ${RADIUS} ${RADIUS} 0 0 1 ${end.x} ${end.y}`;
};

/** Inside the ring, bending toward the Brand Core between the two phases. */
const memory = (from: number, to: number) => {
  const start = point(from + MEMORY.gap, MEMORY.ends);
  const bend = point((from + to) / 2, MEMORY.bend);
  const end = point(to - MEMORY.gap, MEMORY.ends);
  return `M ${start.x} ${start.y} Q ${bend.x} ${bend.y} ${end.x} ${end.y}`;
};

type Arrow = { from: LoopPhase; to: LoopPhase; d: string };

const ARROWS: Arrow[] = [
  ...LOOP_PHASES.map((from, index) => {
    const to = LOOP_PHASES[(index + 1) % LOOP_PHASES.length]!;
    return { from, to, d: arc(ANGLES[from], ANGLES[to]) };
  }),
  { from: "learn", to: "plan", d: memory(ANGLES.learn, ANGLES.plan) },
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
  instanceId: string;
  overview: LoopOverview;
  outcomes: LoopOutcomes;
  selected: LoopPhase;
  onSelect: (phase: LoopPhase) => void;
};

export function MarketingLoopMap({ instanceId, overview, outcomes, selected, onSelect }: Props) {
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
          {ARROWS.map(({ from, to, d }) => (
            <path
              key={`${from}-${to}`}
              data-arrow={`${from}-${to}`}
              d={d}
              fill="none"
              stroke="currentColor"
              strokeWidth={0.4}
              markerEnd="url(#loop-arrow)"
            />
          ))}
        </svg>

        <BrandCore instanceId={instanceId} />

        <ol className="m-0 grid list-none grid-cols-2 gap-3 p-0 md:static md:block">
          {phases.map((view) => (
            <Node
              key={view.phase}
              view={view}
              position={point(ANGLES[view.phase])}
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
  return (
    <li
      style={{ "--x": `${position.x}%`, "--y": `${position.y}%` } as CSSProperties}
      className="flex justify-center md:absolute md:top-(--y) md:left-(--x) md:-translate-x-1/2 md:-translate-y-1/2"
    >
      <Button
        type="button"
        variant="tile"
        size="tile"
        title={state.label}
        aria-pressed={pressed}
        className={cn("relative size-28 md:size-[18cqw]", selected)}
        onClick={() => onSelect(view.phase)}
      >
        <span aria-hidden="true" className={cn("absolute top-[13%] right-[18%] size-2 rounded-full", STATUS_DOTS[state.tone])} />
        <Icon aria-hidden="true" className={cn("size-6", text)} />
        <span className="text-sm font-semibold text-foreground">{LOOP_PHASE_LABELS[view.phase]}</span>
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

/** The context of every phase, at the centre of the ring: never a phase, and never selected as one. */
function BrandCore({ instanceId }: { instanceId: string }) {
  return (
    <div className="mb-3 flex justify-center md:absolute md:top-1/2 md:left-1/2 md:mb-0 md:-translate-x-1/2 md:-translate-y-1/2">
      <Link
        href={projectPagePath(instanceId, "brand")}
        className="flex size-28 flex-col items-center justify-center gap-1 rounded-full border border-dashed border-border bg-background/60 text-center hover:bg-muted md:size-[20cqw]"
      >
        <span className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
          <Palette aria-hidden="true" className="size-4 text-muted-foreground" />
          Brand Core
        </span>
        <span className="px-2 text-xs text-muted-foreground">The context of every phase</span>
      </Link>
    </div>
  );
}
