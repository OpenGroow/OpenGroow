"use client";

import type { LoopOutcomes, LoopPhaseView } from "@opengroow/protocol/loop-view";
import { LOOP_PHASE_LABELS, LOOP_PHASES, type LoopPhase } from "@opengroow/protocol/marketing-loop";
import Link from "next/link";
import { LoopArrows, loopDrawing, placeAt } from "@/components/opengroow/loop-drawing";
import { BRAND_CORE_TONE, BRAND_CORE_ICON, inProgress, LOOP_PHASE_LOOK, phaseState } from "@/components/opengroow/loop-phase-presentation";
import { STATUS_DOTS } from "@/components/opengroow/status-badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { projectPagePath } from "@/src/lib/project-paths";
import type { LoopOverview } from "@/src/components/marketing-loop-header";
import { CycleRing } from "@/src/components/marketing-loop-cycle";
import { formatDay, headlineMetric, metricValue } from "@/src/components/marketing-loop-metrics";

// The Marketing Loop around the Brand Core (ADR-106), drawn by `loop-drawing`: Plan, Create, Publish, Measure and Learn
// on a ring, Learn feeding Plan again through the Strategic Memory; Discover above the ring, bringing Sources to Plan.
// The Brand Core at the centre is the context of every phase, not a phase.

/** A ring node's diameter and the Discover box, in the units of the map's 100×100 box (and so in `cqw`). */
const DRAWING = loopDrawing({ node: 20, discover: { width: 23, height: 15 } });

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
  selected: LoopPhase | null;
  /** How far the current Strategic Cycle is, from 0 to 1; null outside a cycle. */
  progress: number | null;
  onSelect: (phase: LoopPhase) => void;
};

export function MarketingLoopMap({ instanceId, overview, outcomes, selected, progress, onSelect }: Props) {
  const { phases } = overview;
  return (
    <nav aria-label="Loop phases" className="min-w-0">
      <div className="@container relative mx-auto w-full max-w-2xl md:aspect-square md:max-w-[min(64rem,max(28rem,calc(100dvh-20.5rem)))]">
        <LoopArrows drawing={DRAWING} id="engine-arrow" labelClassName="text-sm @3xl:text-base" />

        <BrandCore instanceId={instanceId} cycle={progress} />

        <ol className="m-0 grid list-none grid-cols-3 gap-2 p-0 md:static md:block">
          {phases.map((view) => (
            <Node
              key={view.phase}
              view={view}
              position={DRAWING.positions[view.phase]}
              headline={headlineOf(view.phase, overview, outcomes)}
              running={inProgress(view, outcomes.metrics[view.phase])}
              pressed={view.phase === selected}
              onSelect={onSelect}
            />
          ))}
        </ol>
      </div>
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
  const { icon: Icon, text, tone } = LOOP_PHASE_LOOK[view.phase];
  const state = phaseState(view);
  return (
    <li
      style={placeAt(position)}
      className="flex justify-center md:absolute md:top-(--y) md:left-(--x) md:-translate-x-1/2 md:-translate-y-1/2"
    >
      <Button
        type="button"
        variant="tile"
        size="tile"
        title={state.label}
        aria-pressed={pressed}
        data-running={running || undefined}
        className={cn(
          "relative size-24",
          // Discover is not on the ring: a box above it, the external knowledge the loop starts from.
          view.phase === "discover" ? "rounded-2xl md:h-[15cqw] md:w-[23cqw]" : "md:size-[20cqw]",
          "loop-node hover:loop-node-lit aria-pressed:loop-node-lit",
          tone,
        )}
        onClick={() => onSelect(view.phase)}
      >
        <span aria-hidden="true" className={cn("absolute top-[13%] right-[18%] size-2 rounded-full", STATUS_DOTS[state.tone])} />
        <Icon aria-hidden="true" className={cn("size-6 @3xl:size-8", text)} />
        <span className="text-sm font-semibold text-foreground @3xl:text-xl">{LOOP_PHASE_LABELS[view.phase]}</span>
        <span className="text-xs font-normal whitespace-nowrap text-muted-foreground tabular-nums @3xl:text-sm">{headline || LOOP_PHASE_LOOK[view.phase].role}</span>
        <span className="sr-only">{state.label}</span>
        {running ? (
          <>
            {/* The node's own border, drawn again over it and pulsing: one border, stronger, not a second ring around it. */}
            <span aria-hidden="true" className={cn("pointer-events-none absolute -inset-[3px] animate-loop-pulse border-[3px] border-(--tone) motion-reduce:animate-none", view.phase === "discover" ? "rounded-[19px]" : "rounded-full", text)} />
            <span className="sr-only">In progress</span>
          </>
        ) : null}
      </Button>
    </li>
  );
}

/**
 * The context of every phase, at the centre of the ring: never a phase, and never selected as one. During a Strategic
 * Cycle its border fills as the cycle goes, from its start to its end.
 */
function BrandCore({ instanceId, cycle }: { instanceId: string; cycle: number | null }) {
  return (
    <div style={placeAt(DRAWING.centre)} className="mb-3 flex justify-center md:absolute md:top-(--y) md:left-(--x) md:mb-0 md:-translate-x-1/2 md:-translate-y-1/2">
      <Link
        href={projectPagePath(instanceId, "brand")}
        className={`relative flex size-24 flex-col items-center justify-center gap-1.5 rounded-full border-[3px] text-center md:size-[22cqw] loop-node hover:loop-node-lit ${BRAND_CORE_TONE}`}
      >
        {cycle !== null ? <CycleRing progress={cycle} label="Current strategic cycle" /> : null}
        <BRAND_CORE_ICON aria-hidden="true" className="size-6 text-foreground @3xl:size-9" />
        <span className="text-sm font-semibold text-foreground @3xl:text-2xl">Brand Core</span>
        <span className="px-2 text-xs text-foreground/80 @3xl:text-sm">Shared context</span>
      </Link>
    </div>
  );
}
