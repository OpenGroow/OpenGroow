"use client";

import { projectPagePath } from "@/src/lib/project-paths";
import Link from "next/link";
import { ArrowRight, ChevronRight, CircleAlert, type LucideIcon } from "lucide-react";
import type { LoopBreakdown, LoopItem } from "@opengroow/protocol/loop-view";
import type { StatusTone } from "@/components/opengroow/status-badge";
import { cn } from "@/lib/utils";
import { Ring, type RingSegment } from "@/src/components/marketing-loop-ring";

// The parts of a Loop phase panel: what needs the user, the one action, and the formats Produce completed.

/** Each format keeps its colour, whatever else was completed; the rest share the last one, then fold into Other. */
const total = (entries: LoopBreakdown) => entries.reduce((sum, entry) => sum + entry.value, 0);

/** What no colour is left for, as one segment. */
const otherOf = (rest: LoopBreakdown) => (rest.length > 0 ? [{ label: "Other", color: "text-status-paused", value: total(rest) }] : []);

const FORMATS = [
  { format: "article", label: "Articles", color: "text-series-1" },
  { format: "image", label: "Images", color: "text-series-2" },
  { format: "carousel", label: "Carousels", color: "text-series-3" },
  { format: "video", label: "Videos", color: "text-series-4" },
];

function formatSegments(entries: LoopBreakdown): RingSegment[] {
  const known = FORMATS.flatMap(({ format, label, color }) => entries.filter((entry) => entry.label === format).map((entry) => ({ label, color, value: entry.value })));
  const [first, ...rest] = entries.filter((entry) => !FORMATS.some(({ format }) => format === entry.label));
  return [
    ...known,
    ...(first ? [{ label: first.label.charAt(0).toUpperCase() + first.label.slice(1), color: "text-series-5", value: first.value }] : []),
    ...otherOf(rest),
  ];
}

export function ApprovedByFormat({ entries }: { entries: LoopBreakdown }) {
  if (entries.length === 0) return null;
  return <Ring segments={formatSegments(entries)} total={`${total(entries)}`} label="Approved" />;
}

const CHANNEL_COLORS = ["text-series-1", "text-series-2", "text-series-3", "text-series-4", "text-series-5"];

/** Where the publications went. The centre counts the channels: the publications are the figure of the ring above. */
export function PublishedByChannel({ entries }: { entries: LoopBreakdown }) {
  if (entries.length === 0) return null;
  // The largest keep a colour each, given by name so that it does not move when counts do; the rest fold into Other.
  const named = entries.slice(0, CHANNEL_COLORS.length).sort((a, b) => a.label.localeCompare(b.label));
  const rest = entries.slice(CHANNEL_COLORS.length);
  const segments = [
    ...named.map((entry, index) => ({ ...entry, color: CHANNEL_COLORS[index]! })),
    ...otherOf(rest),
  ];
  return <Ring segments={segments} total={`${entries.length}`} label={entries.length === 1 ? "Channel" : "Channels"} />;
}

type AttentionProps = {
  instanceId: string;
  items: Array<LoopItem & { tone: StatusTone }>;
  /** How many more there are than `items`. */
  more?: number;
};

const ALERT_TONES: Partial<Record<StatusTone, string>> = {
  error: "bg-status-error/10 text-status-error",
  warning: "bg-status-warning/10 text-status-warning",
  info: "bg-tone-blue/10 text-tone-blue",
};

/** What needs the user, one linked line each, tinted by its state. */
export function PhaseAttention({ instanceId, items, more = 0 }: AttentionProps) {
  if (items.length === 0) return null;
  return (
    <div className="grid gap-1.5">
      <ul className="m-0 grid list-none gap-1.5 p-0 text-sm leading-snug">
        {items.map(({ message, path, tone }) => {
          const box = cn("flex items-center gap-2 rounded-lg px-3 py-2", ALERT_TONES[tone] ?? "bg-background/60");
          const line = (
            <>
              <CircleAlert aria-hidden="true" className="size-4 shrink-0" />
              <span className="line-clamp-3 min-w-0 flex-1 wrap-anywhere">{message}</span>
            </>
          );
          return (
            <li key={message}>
              {path ? (
                <Link href={projectPagePath(instanceId, path)} className={cn(box, "hover:underline")}>
                  {line}
                  <ChevronRight aria-hidden="true" className="size-4 shrink-0" />
                </Link>
              ) : (
                <span className={box}>{line}</span>
              )}
            </li>
          );
        })}
      </ul>
      {more > 0 ? <p className="m-0 text-xs text-muted-foreground">And {more} more.</p> : null}
    </div>
  );
}

export function PhaseAction({ instanceId, path, label, className }: { instanceId: string; path: string; label: string; className: string }) {
  return (
    <Link href={projectPagePath(instanceId, path)} className={cn("flex w-full items-center justify-center gap-2 rounded-xl py-3 text-sm font-medium", className)}>
      {label}
      <ArrowRight aria-hidden="true" className="size-4" />
    </Link>
  );
}

type SetupProps = { instanceId: string; path: string; icon: LucideIcon; title: string; detail: string; className: string };

/** What is still to set up, as a two-line link to where it is done. */
export function SetupLink({ instanceId, path, icon: Icon, title, detail, className }: SetupProps) {
  return (
    <Link href={projectPagePath(instanceId, path)} className={cn("flex items-center gap-3 rounded-xl px-3 py-2", className)}>
      <Icon aria-hidden="true" className="size-5 shrink-0" />
      <span className="grid min-w-0 flex-1">
        <span className="text-sm font-medium">{title}</span>
        <span className="text-xs text-muted-foreground">{detail}</span>
      </span>
      <ArrowRight aria-hidden="true" className="size-4 shrink-0" />
    </Link>
  );
}
