import { ArrowLeft, ArrowRight } from "lucide-react";
import type { CSSProperties } from "react";
import { LOOP_PHASES, LOOP_PHASE_LABELS, type LoopPhase } from "@opengroow/protocol/marketing-loop";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { BRAND_CORE_ICON, LOOP_PHASE_LOOK } from "@/components/opengroow/loop-phase-presentation";
import { cn } from "@/lib/utils";
import { LOOP_PHASE_CONTENT } from "./loop-phase-content";
import { LoopPhaseWorkflow } from "./loop-phase-workflow";

// Screen 2, the Marketing Loop (PRD §3): the six phases around the Brand Core, Learn feeding Plan again, every phase
// reachable directly. From `md` up the phases sit on a ring; below, they are a grid of chips above the panel.

const SIZE = 400;
const CENTRE = SIZE / 2;
const RADIUS = 150;
/** The phases start at the top and turn clockwise. */
const angleOf = (index: number) => ((index * 60 - 90) * Math.PI) / 180;
const pointAt = (angle: number) => [CENTRE + RADIUS * Math.cos(angle), CENTRE + RADIUS * Math.sin(angle)] as const;
/** How far an arrow stays from a phase's centre, in radians. */
const GAP = (19 * Math.PI) / 180;

const number = (phase: LoopPhase) => String(LOOP_PHASES.indexOf(phase) + 1).padStart(2, "0");

function LoopArrows() {
  const [learnX, learnY] = pointAt(angleOf(LOOP_PHASES.indexOf("learn")));
  const [planX, planY] = pointAt(angleOf(LOOP_PHASES.indexOf("plan")));
  return (
    <svg viewBox={`0 0 ${SIZE} ${SIZE}`} aria-hidden="true" className="absolute inset-0 hidden size-full text-muted-foreground md:block">
      <defs>
        <marker id="welcome-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M0 0 L10 5 L0 10 z" fill="currentColor" />
        </marker>
      </defs>
      {LOOP_PHASES.map((phase, index) => {
        const [x1, y1] = pointAt(angleOf(index) + GAP);
        const [x2, y2] = pointAt(angleOf(index + 1) - GAP);
        return <path key={phase} d={`M${x1} ${y1} A${RADIUS} ${RADIUS} 0 0 1 ${x2} ${y2}`} fill="none" stroke="currentColor" strokeWidth="1.5" markerEnd="url(#welcome-arrow)" />;
      })}
      {/* Learn feeds Plan again through the Strategic Memory. */}
      <path
        d={`M${learnX + 46} ${learnY} Q${CENTRE} ${learnY + 8} ${planX - 46} ${planY}`}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeDasharray="4 4"
        markerEnd="url(#welcome-arrow)"
      />
      <text x={CENTRE} y={learnY - 6} textAnchor="middle" className="fill-muted-foreground text-xs">
        Strategic Memory
      </text>
    </svg>
  );
}

function PhaseNav({ phase, onSelect }: { phase: LoopPhase; onSelect: (phase: LoopPhase) => void }) {
  return (
    <nav aria-label="Marketing Loop phases" className="relative grid grid-cols-3 gap-2 md:mx-auto md:block md:aspect-square md:w-full md:max-w-md">
      <LoopArrows />
      <div className="absolute top-1/2 left-1/2 hidden size-[28%] -translate-x-1/2 -translate-y-1/2 flex-col items-center justify-center gap-1 rounded-full bg-card text-center ring-1 ring-border md:flex">
        <BRAND_CORE_ICON aria-hidden="true" className="size-6 text-primary" />
        <span className="text-sm font-semibold text-foreground">Brand Core</span>
      </div>
      {LOOP_PHASES.map((id, index) => {
        const look = LOOP_PHASE_LOOK[id];
        const [x, y] = pointAt(angleOf(index));
        const selected = id === phase;
        const place = { "--x": `${(x / SIZE) * 100}%`, "--y": `${(y / SIZE) * 100}%` } as CSSProperties;
        return (
          <Button
            key={id}
            type="button"
            variant="tile"
            size="tile"
            data-phase={id}
            aria-pressed={selected}
            aria-current={selected ? "step" : undefined}
            onClick={() => onSelect(id)}
            style={place}
            className={cn(
              look.selected,
              "max-md:flex-row max-md:rounded-xl max-md:border-2 md:absolute md:top-(--y) md:left-(--x) md:size-[23%] md:-translate-x-1/2 md:-translate-y-1/2",
            )}
          >
            <look.icon aria-hidden="true" className={cn("size-5", look.text)} />
            <span className="grid text-base font-semibold text-foreground md:text-sm">
              <span className="hidden font-mono text-xs text-muted-foreground md:block">{number(id)}</span>
              {LOOP_PHASE_LABELS[id]}
            </span>
          </Button>
        );
      })}
    </nav>
  );
}

function PhasePanel({ phase }: { phase: LoopPhase }) {
  const look = LOOP_PHASE_LOOK[phase];
  const content = LOOP_PHASE_CONTENT[phase];
  return (
    <Card key={phase} className="gap-5 px-5 sm:px-6 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-right-2 motion-safe:duration-300">
      <div className="flex flex-wrap items-center gap-2.5">
        <look.icon aria-hidden="true" className={cn("size-5", look.text)} />
        <span className={cn("font-mono text-sm font-semibold", look.text)}>{number(phase)}</span>
        <span className="text-base font-semibold text-foreground">{LOOP_PHASE_LABELS[phase]}</span>
        <Badge variant="tag" size="xs">{content.capability}</Badge>
      </div>
      <div className="grid gap-2">
        <h2 className="m-0 text-2xl font-semibold tracking-tight text-foreground">{content.headline}</h2>
        <p className="m-0 text-base text-muted-foreground">{content.description}</p>
      </div>
      <LoopPhaseWorkflow phase={phase} />
      <div className="grid gap-1 rounded-xl bg-muted/50 px-4 py-3">
        <span className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">In practice</span>
        <p className="m-0 text-sm text-foreground">{content.inPractice}</p>
      </div>
      <dl className="m-0 grid gap-3 sm:grid-cols-2">
        {content.concepts.map((concept) => (
          <div key={concept.term} className="grid gap-0.5">
            <dt className="text-sm font-semibold text-foreground">{concept.term}</dt>
            <dd className="m-0 text-sm text-muted-foreground">{concept.definition}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

export function LoopScreen({ phase, onSelect, onBack, onFinish, onSkip, busy }: {
  phase: LoopPhase;
  onSelect: (phase: LoopPhase) => void;
  onBack: () => void;
  onFinish: () => void;
  onSkip: () => void;
  busy: boolean;
}) {
  const next = LOOP_PHASES[LOOP_PHASES.indexOf(phase) + 1];
  return (
    <div className="flex flex-1 flex-col gap-8 motion-safe:animate-in motion-safe:fade-in motion-safe:duration-300">
      <section aria-labelledby="loop-title" className="grid gap-3">
        <p className="m-0 font-mono text-sm font-semibold tracking-widest text-brand-cyan uppercase">The Marketing Loop</p>
        <h1 id="loop-title" className="m-0 text-3xl font-bold tracking-tight text-foreground sm:text-4xl">
          A continuous cycle to grow your brand.
        </h1>
        <p className="m-0 max-w-3xl text-lg text-muted-foreground">
          From market insights to strategic learning, OpenGroow connects every step of your marketing.
        </p>
      </section>

      <div className="grid items-start gap-6 md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] md:gap-10">
        <PhaseNav phase={phase} onSelect={onSelect} />
        <PhasePanel phase={phase} />
      </div>

      <footer className="mt-auto flex items-center gap-3 border-t border-border pt-5">
        <Button variant="outline" size="lg" type="button" onClick={onBack}>
          <ArrowLeft />
          Back
        </Button>
        <Button variant="ghost" size="lg" type="button" className="ml-auto" onClick={onSkip} disabled={busy}>
          Skip introduction
        </Button>
        {next ? (
          <Button size="lg" type="button" onClick={() => onSelect(next)}>
            Continue
            <ArrowRight />
          </Button>
        ) : (
          <Button variant="glow" size="lg" type="button" onClick={onFinish} disabled={busy}>
            Open your project
            <ArrowRight />
          </Button>
        )}
      </footer>
    </div>
  );
}
