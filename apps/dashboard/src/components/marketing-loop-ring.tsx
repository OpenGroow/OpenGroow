import { cn } from "@/lib/utils";

// A figure and its parts as a ring, with a legend that gives every value: colour is never the only way to read it.

export type RingSegment = { label: string; value: number; /** A `text-*` colour. */ color: string; display?: string };

/** The surface left between two segments, in hundredths of the ring; the round ends take part of it. */
const GAP = 5;

export function Ring({ segments, total, label }: { segments: RingSegment[]; total: string; label: string }) {
  const drawn = segments.filter((segment) => segment.value > 0);
  const sum = drawn.reduce((sofar, segment) => sofar + segment.value, 0);
  const arcs = drawn.map((segment, index) => ({
    ...segment,
    start: (drawn.slice(0, index).reduce((sofar, other) => sofar + other.value, 0) / sum) * 100,
    length: drawn.length === 1 ? 100 : Math.max((segment.value / sum) * 100 - GAP, 0.01),
  }));
  return (
    <div className="flex items-center gap-4 rounded-xl bg-background/60 p-4">
      <div className="relative size-28 shrink-0">
        <svg aria-hidden="true" viewBox="0 0 100 100" className="size-full -rotate-90" fill="none" strokeWidth={8}>
          <circle cx="50" cy="50" r="44" stroke="currentColor" className="text-muted" />
          {arcs.map(({ label: name, value, color, display, start, length }) => (
            <circle
              key={name}
              cx="50"
              cy="50"
              r="44"
              pathLength={100}
              stroke="currentColor"
              strokeLinecap="round"
              strokeDasharray={`${length} ${100 - length}`}
              strokeDashoffset={-start}
              className={color}
            >
              <title>{`${name}: ${display ?? value}`}</title>
            </circle>
          ))}
        </svg>
        <p className="pointer-events-none absolute inset-0 m-0 grid place-content-center text-center">
          <span className="text-3xl font-semibold tabular-nums">{total}</span>
          <span className="text-xs text-muted-foreground">{label}</span>
        </p>
      </div>
      <dl className="m-0 grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] gap-2 text-sm">
        {segments.map(({ label: name, value, color, display }) => (
          <div key={name} className="flex items-center justify-between gap-2">
            <dt className="flex min-w-0 items-center gap-2 text-muted-foreground">
              <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full bg-current", color)} />
              <span className="truncate">{name}</span>
            </dt>
            <dd className="m-0 font-semibold tabular-nums">{display ?? value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

type MeterProps = {
  title: string;
  /** From 0 to 1; null when nothing was read, which leaves the ring empty. */
  ratio: number | null;
  value: string;
  label: string;
  rows: ReadonlyArray<readonly [string, string]>;
};

/** Displays the exact rate inside a ring whose fill represents up to 100%. */
export function RateIndicator({ ratio, value }: Pick<MeterProps, "ratio" | "value">) {
  return (
    <div className="relative size-20 shrink-0">
      <svg aria-hidden="true" viewBox="0 0 100 100" className="size-full -rotate-90" fill="none" strokeWidth={9}>
        <circle cx="50" cy="50" r="45" stroke="currentColor" className="text-muted" />
        {/* Square ends: round ones would make a small rate look several times larger. */}
        {ratio ? (
          <circle cx="50" cy="50" r="45" pathLength={100} stroke="currentColor" strokeDasharray={`${Math.min(ratio, 1) * 100} 100`} className="text-tone-green" />
        ) : null}
      </svg>
      <p className="absolute inset-0 m-0 grid place-content-center text-base font-semibold tabular-nums">{value}</p>
    </div>
  );
}

/** A rate as the filled share of a small ring, beside figures that are not parts of one whole. */
export function RateRing({ title, ratio, value, label, rows }: MeterProps) {
  return (
    <div className="flex items-center gap-4 rounded-xl bg-background/60 p-4">
      <RateIndicator ratio={ratio} value={value} />
      <div className="grid min-w-0 flex-1 gap-1 text-sm">
        <h3 className="m-0 truncate text-base font-semibold">{title}</h3>
        <p className="m-0 truncate text-muted-foreground">{label}</p>
        <dl className="m-0 mt-1 flex flex-wrap gap-x-4">
          {rows.map(([name, figure]) => (
            <div key={name} className="flex gap-1">
              <dt className="text-muted-foreground">{name}</dt>
              <dd className="m-0 font-semibold tabular-nums">{figure}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
