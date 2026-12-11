import type { LoopPhase } from "@opengroow/protocol/marketing-loop";
import { cn } from "@/lib/utils";
import { LOOP_PHASE_LOOK } from "@/components/opengroow/loop-phase-presentation";

// The drawing of the Marketing Loop (ADR-106), shared by The Engine and the onboarding, in the units of a 100×100 box.
// Plan → Create → Publish → Measure → Learn turn on a ring around the Brand Core, Learn feeding Plan again through the
// Strategic Memory. Discover stands above the ring, outside it: the external knowledge it brings reaches Plan as Sources.

/** The phases on the ring, clockwise from the top. */
export const CYCLE = ["plan", "create", "publish", "measure", "learn"] as const satisfies readonly LoopPhase[];

const CENTRE = { x: 50, y: 62 };
const RADIUS = 30;
/** How far an arrow stays from the edge of a node. */
const MARGIN = 1.5;

type Point = { x: number; y: number };
type ArrowKind = "cycle" | "memory" | "sources";
export type LoopArrow = { from: LoopPhase; to: LoopPhase; kind: ArrowKind; d: string };
export type LoopDrawing = {
  centre: Point;
  positions: Record<LoopPhase, Point>;
  arrows: LoopArrow[];
  labels: { memory: Point; sources: Point };
};

const onRing = (degrees: number, radius = RADIUS): Point => {
  const radians = (degrees * Math.PI) / 180;
  return { x: CENTRE.x + radius * Math.cos(radians), y: CENTRE.y + radius * Math.sin(radians) };
};
const angleOf = (phase: (typeof CYCLE)[number]) => -90 + CYCLE.indexOf(phase) * (360 / CYCLE.length);

/** `node` is a ring node's diameter, `discover` the size of the Discover box, both in the box's units. */
export function loopDrawing({ node, discover }: { node: number; discover: { width: number; height: number } }): LoopDrawing {
  // The degrees of the ring a node covers on each side of its centre, plus the margin.
  const gap = (2 * Math.asin((node / 2 + MARGIN) / (2 * RADIUS)) * 180) / Math.PI;
  const ring = Object.fromEntries(CYCLE.map((phase) => [phase, onRing(angleOf(phase))])) as Record<(typeof CYCLE)[number], Point>;
  const top = discover.height / 2 + 0.5;
  const sources = { from: discover.height + 0.5 + MARGIN, to: ring.plan.y - node / 2 - MARGIN };

  const arcs: LoopArrow[] = CYCLE.map((from, index) => {
    const to = CYCLE[(index + 1) % CYCLE.length]!;
    const start = onRing(angleOf(from) + gap);
    const end = onRing(angleOf(from) + 360 / CYCLE.length - gap);
    const d = `M ${start.x} ${start.y} A ${RADIUS} ${RADIUS} 0 0 1 ${end.x} ${end.y}`;
    return { from, to, kind: to === "plan" ? "memory" : "cycle", d };
  });

  return {
    centre: CENTRE,
    positions: { discover: { x: CENTRE.x, y: top }, ...ring },
    arrows: [{ from: "discover", to: "plan", kind: "sources", d: `M ${CENTRE.x} ${sources.from} L ${CENTRE.x} ${sources.to}` }, ...arcs],
    labels: {
      memory: onRing((angleOf("learn") + angleOf("plan") + 360) / 2, RADIUS + 9),
      sources: { x: CENTRE.x + 2.5, y: (sources.from + sources.to) / 2 },
    },
  };
}

/** Where a node sits, as the CSS variables its `md:` placement reads. */
export const placeAt = ({ x, y }: Point) => ({ "--x": `${x}%`, "--y": `${y}%` }) as React.CSSProperties;

const ARROW_TONE: Record<ArrowKind, string> = {
  cycle: "text-muted-foreground",
  memory: "text-muted-foreground",
  sources: LOOP_PHASE_LOOK.discover.text,
};

/**
 * The arrows and their two labels, drawn over the whole box from `md` up. The labels are text over the drawing, not in
 * it, so they keep the size `labelClassName` gives them whatever the size of the box.
 */
export function LoopArrows({ drawing, id, labelClassName }: { drawing: LoopDrawing; id: string; labelClassName?: string }) {
  const label = cn("pointer-events-none absolute top-(--y) left-(--x) hidden -translate-y-1/2 font-medium md:block", labelClassName);
  return (
    <>
      <svg aria-hidden="true" viewBox="0 0 100 100" className="absolute inset-0 hidden size-full overflow-visible md:block">
        {drawing.arrows.map(({ from, to, kind, d }) => (
          <g key={`${from}-${to}`} className={ARROW_TONE[kind]}>
            <defs>
              <marker id={`${id}-${from}-${to}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="2.4" markerHeight="2.4" markerUnits="userSpaceOnUse" orient="auto">
                <path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" />
              </marker>
            </defs>
            <path
              data-arrow={`${from}-${to}`}
              d={d}
              fill="none"
              stroke="currentColor"
              strokeWidth={0.4}
              strokeDasharray={kind === "sources" ? "1.2 1" : undefined}
              markerEnd={`url(#${id}-${from}-${to})`}
            />
          </g>
        ))}
      </svg>
      <span aria-hidden="true" style={placeAt(drawing.labels.sources)} className={cn(label, LOOP_PHASE_LOOK.discover.text)}>
        Sources
      </span>
      <span aria-hidden="true" style={placeAt(drawing.labels.memory)} className={cn(label, "-translate-x-1/2 text-center leading-tight", LOOP_PHASE_LOOK.learn.text)}>
        Strategic
        <br />
        Memory
      </span>
    </>
  );
}
