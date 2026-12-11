"use client";

import { CalendarDays, ChartColumn, Clapperboard, MousePointer2, Play, Plus, Search, type LucideIcon } from "lucide-react";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { StatusBadge } from "@/components/opengroow/status-badge";
import { contentTypeStyle } from "@/src/components/content-type-style";
import { cn } from "@/lib/utils";

// The Vision illustration, direction A "Shared canvas" (issue #404): a Marketing Mock, never a real dashboard view.
// Agent cursors work side by side on research, a plan, a creation and results, under the user's approval. The Agents
// are interchangeable: the crew ends on an empty slot. Static copies of the Hub packages' presentation images.

const AGENT_IMAGES = "/onboarding/agents";

type CardId = "research" | "plan" | "creation" | "results";
type Act = { at: [number, number]; card: CardId; doing: string };
type CanvasAgent = { name: string; image: string; pointer: string; label: string; acts: Act[] };

const AGENTS: CanvasAgent[] = [
  {
    name: "Research",
    image: `${AGENT_IMAGES}/source.webp`,
    pointer: "fill-tone-cyan text-tone-cyan",
    label: "bg-tone-cyan text-background",
    acts: [
      { at: [26, 22], card: "research", doing: "reading sources" },
      { at: [70, 60], card: "results", doing: "comparing results" },
      { at: [14, 26], card: "research", doing: "saving an idea" },
    ],
  },
  {
    name: "Strategy",
    image: `${AGENT_IMAGES}/strategy.webp`,
    pointer: "fill-tone-blue text-tone-blue",
    label: "bg-tone-blue text-background",
    acts: [
      { at: [74, 18], card: "plan", doing: "filling Tuesday" },
      { at: [84, 66], card: "results", doing: "reading results" },
      { at: [62, 22], card: "plan", doing: "balancing formats" },
    ],
  },
  {
    name: "Video",
    image: `${AGENT_IMAGES}/moneyprinterturbo.webp`,
    pointer: "fill-tone-violet text-tone-violet",
    label: "bg-tone-violet text-background",
    acts: [
      { at: [26, 58], card: "creation", doing: "drafting a hook" },
      { at: [32, 72], card: "creation", doing: "trying a format" },
      { at: [18, 64], card: "creation", doing: "editing the cut" },
    ],
  },
];

const CREW = [...AGENTS.map(({ name, image }) => ({ name, image })), { name: "Recipe", image: `${AGENT_IMAGES}/recipe.webp` }];
const FORMATS = ["video", "carousel", "article"] as const;

/** One step every few seconds, unless the user asked for reduced motion. */
function useStep(): number {
  const [step, setStep] = useState(0);
  useEffect(() => {
    if (typeof window.matchMedia !== "function" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = window.setInterval(() => setStep((current) => current + 1), 2600);
    return () => window.clearInterval(timer);
  }, []);
  return step;
}

/** A card placed on the canvas from `sm` up, stacked below. */
function CanvasCard({ place, hot, icon: Icon, tone, title, meta, children, className }: {
  place: [left: number, top: number, width: number];
  hot: boolean;
  icon: LucideIcon;
  tone: string;
  title: string;
  meta?: string;
  children: ReactNode;
  className?: string;
}) {
  const style = { "--x": `${place[0]}%`, "--y": `${place[1]}%`, "--w": `${place[2]}%` } as CSSProperties;
  return (
    <div
      style={style}
      className={cn(
        "rounded-xl bg-card p-3 ring-1 ring-border transition-shadow duration-500 sm:absolute sm:top-(--y) sm:left-(--x) sm:w-(--w)",
        hot && "ring-primary/50 glow-primary",
        className,
      )}
    >
      <div className="mb-2.5 flex items-center gap-2 text-sm font-semibold text-foreground">
        <span className={cn("flex size-6 items-center justify-center rounded-md", tone)}>
          <Icon className="size-3.5" />
        </span>
        {title}
        {meta ? <span className="ml-auto font-mono text-xs font-normal text-muted-foreground">{meta}</span> : null}
      </div>
      {children}
    </div>
  );
}

function SourceTile({ views, className }: { views: string; className: string }) {
  return (
    <div className={cn("relative flex aspect-[9/14] items-center justify-center overflow-hidden rounded-lg", className)}>
      <Play className="size-4 fill-foreground/80 text-foreground/80" />
      <span className="absolute bottom-1.5 left-1.5 rounded bg-background/70 px-1 font-mono text-xs text-foreground">{views}</span>
    </div>
  );
}

function Creation({ format }: { format: (typeof FORMATS)[number] }) {
  if (format === "carousel") {
    return (
      <div className="grid h-full grid-cols-3 gap-1.5 bg-muted p-2">
        {["Refill", "Reuse", "Repeat"].map((word, index) => (
          <div key={word} className={cn("flex items-end rounded-md p-1.5 text-xs font-semibold text-foreground", index === 1 ? "bg-tone-blue-soft" : "bg-tone-violet-soft")}>
            {word}
          </div>
        ))}
      </div>
    );
  }
  if (format === "article") {
    return (
      <div className="grid h-full content-start gap-1.5 bg-foreground p-3 text-background">
        <p className="m-0 text-sm leading-tight font-bold">Why refill packs cut waste by half</p>
        {[100, 86, 92, 60].map((width) => (
          <span key={width} style={{ width: `${width}%` }} className="h-1.5 rounded-full bg-background/20" />
        ))}
      </div>
    );
  }
  return (
    <div className="relative flex h-full items-center justify-center bg-linear-to-br from-tone-violet-soft via-tone-blue-soft to-tone-cyan-soft">
      <span className="flex size-10 items-center justify-center rounded-full bg-foreground/15">
        <Play className="size-4 fill-foreground text-foreground" />
      </span>
      <p className="absolute right-2.5 bottom-4 left-2.5 m-0 text-sm leading-tight font-bold text-foreground">Refill once. Keep it for years.</p>
      <span className="absolute right-2.5 bottom-2 left-2.5 h-1 overflow-hidden rounded-full bg-foreground/20">
        <span className="block h-full w-2/5 rounded-full bg-foreground" />
      </span>
    </div>
  );
}

export function VisionCanvas() {
  const step = useStep();
  const acts = AGENTS.map((agent, index) => agent.acts[(step + index) % agent.acts.length]!);
  const hot = new Set(acts.map((act) => act.card));
  const format = FORMATS[Math.floor(step / 2) % FORMATS.length]!;
  const week = [["Mon", "article"], ["Tue", null], ["Wed", "carousel"], ["Thu", "video"], ["Fri", "image"]] as const;

  return (
    <figure
      role="img"
      aria-label="Example: specialized Agents work side by side on market research, a content plan, a creation and its results, and you approve what ships"
      className="m-0 grid gap-3 rounded-2xl bg-card/60 p-3 ring-1 ring-border"
    >
      <div className="flex items-center gap-3 px-1">
        <Badge variant="outline" size="xs">Example</Badge>
        <span className="ml-auto text-xs text-muted-foreground">Agents on this Project</span>
        <span className="flex">
          {CREW.map((agent) => (
            <img key={agent.name} src={agent.image} alt="" className="-ml-1.5 size-7 rounded-full object-cover ring-2 ring-card" />
          ))}
          <span className="-ml-1.5 flex size-7 items-center justify-center rounded-full border border-dashed border-input bg-card text-muted-foreground">
            <Plus className="size-3.5" />
          </span>
        </span>
      </div>

      <div className="relative flex flex-col gap-3 overflow-hidden rounded-xl bg-background bg-[radial-gradient(var(--color-border)_1px,transparent_1px)] bg-size-[18px_18px] p-3 sm:block sm:aspect-[5/4] sm:p-0">
        <CanvasCard place={[3, 4, 44]} hot={hot.has("research")} icon={Search} tone="bg-tone-cyan/15 text-tone-cyan" title="Market research" meta="3 sources">
          <div className="grid grid-cols-3 gap-1.5">
            <SourceTile views="1.2M" className="bg-linear-to-br from-tone-cyan-soft to-tone-blue-soft" />
            <SourceTile views="640K" className="bg-linear-to-br from-tone-violet-soft to-tone-cyan-soft" />
            <SourceTile views="410K" className="bg-linear-to-br from-tone-blue-soft to-tone-green-soft" />
          </div>
        </CanvasCard>

        <CanvasCard place={[52, 4, 45]} hot={hot.has("plan")} icon={CalendarDays} tone="bg-tone-cyan/15 text-tone-cyan" title="Content plan">
          <div className="grid grid-cols-5 gap-1">
            {week.map(([day, type]) => {
              const style = type ? contentTypeStyle(type) : null;
              return (
                <div key={day} className="grid gap-1 text-center">
                  <span className="font-mono text-xs text-muted-foreground">{day}</span>
                  {style ? (
                    <span className={cn("flex h-9 items-center justify-center rounded-md", style.tile)} title={style.label}>
                      <style.icon className="size-4" />
                    </span>
                  ) : (
                    <span className="h-9 rounded-md border border-dashed border-border" />
                  )}
                </div>
              );
            })}
          </div>
        </CanvasCard>

        <CanvasCard place={[4, 37, 38]} hot={hot.has("creation")} icon={Clapperboard} tone="bg-tone-violet/15 text-tone-violet" title="Thursday creation" meta={contentTypeStyle(format).label}>
          <div key={format} className="h-36 overflow-hidden rounded-lg motion-safe:animate-in motion-safe:fade-in motion-safe:duration-500">
            <Creation format={format} />
          </div>
        </CanvasCard>

        <CanvasCard place={[48, 36, 49]} hot={hot.has("results")} icon={ChartColumn} tone="bg-tone-green/15 text-tone-green" title="Results" meta="Last 7 days">
          <p className="m-0 flex items-baseline gap-2">
            <span className="text-3xl font-bold tracking-tight text-tone-green">+24%</span>
            <span className="text-xs text-muted-foreground">reach</span>
          </p>
          <svg viewBox="0 0 200 48" preserveAspectRatio="none" aria-hidden="true" className="mt-1 h-12 w-full text-tone-green">
            <path d="M0 40 L25 36 L50 38 L75 28 L100 31 L125 19 L150 22 L175 10 L200 5" fill="none" stroke="currentColor" strokeWidth="2" />
          </svg>
        </CanvasCard>

        <div className="flex items-start gap-2.5 rounded-xl bg-popover p-3 ring-1 ring-status-warning/40 sm:absolute sm:top-[72%] sm:left-[48%] sm:w-[49%]">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-status-warning/15 text-xs font-bold text-status-warning">You</span>
          <div className="grid gap-1.5">
            <p className="m-0 text-sm text-foreground">Love the hook. Ship it Thursday.</p>
            <StatusBadge tone="active" label="Approved" />
          </div>
        </div>

        {AGENTS.map((agent, index) => {
          const act = acts[index]!;
          return (
            <div
              key={agent.name}
              aria-hidden="true"
              style={{ left: `${act.at[0]}%`, top: `${act.at[1]}%` }}
              className="pointer-events-none absolute z-10 hidden transition-[left,top] duration-1000 ease-in-out motion-reduce:transition-none sm:block"
            >
              <MousePointer2 className={cn("size-4", agent.pointer)} />
              <span className={cn("absolute top-4 left-3 flex items-center gap-1 rounded-md py-0.5 pr-1.5 pl-0.5 text-xs font-semibold whitespace-nowrap", agent.label)}>
                <img src={agent.image} alt="" className="size-4 rounded-sm object-cover" />
                {agent.name} · {act.doing}
              </span>
            </div>
          );
        })}
      </div>
    </figure>
  );
}
