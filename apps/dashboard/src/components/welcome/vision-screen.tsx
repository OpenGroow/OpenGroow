import { ArrowRight, Blocks, ExternalLink, GitFork, Repeat, Target, TrendingUp, UserCheck, type LucideIcon } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { VisionCanvas } from "./vision-canvas";

// Screen 1, the Vision (PRD §2). Copy is the approved editorial text, verbatim.

type Pillar = { icon: LucideIcon; tone: string; name: string; title: string; description: string; link?: { label: string; href: string } };

const PILLARS: Pillar[] = [
  {
    icon: Blocks,
    tone: "bg-tone-violet/15 text-tone-violet",
    name: "Modular",
    title: "Build your own marketing team.",
    description: "Choose the agents, recipes and integrations that fit your business. Discover new capabilities on GroowHub and expand your team as you grow.",
    link: { label: "Explore GroowHub", href: "https://github.com/OpenGroow/groowhub" },
  },
  {
    icon: Target,
    tone: "bg-tone-cyan/15 text-tone-cyan",
    name: "Specialized",
    title: "The right agent for every task.",
    description: "Build a team of specialized agents, each with its own expertise, tools and responsibilities, instead of relying on a single general-purpose AI.",
  },
  {
    icon: Repeat,
    tone: "bg-tone-blue/15 text-tone-blue",
    name: "Repeatable",
    title: "Turn creativity into a system.",
    description: "Recipes transform creative ideas into reusable production methods. Produce unique content through consistent workflows without starting from scratch every time.",
  },
  {
    icon: TrendingUp,
    tone: "bg-tone-green/15 text-tone-green",
    name: "Adaptive",
    title: "Learn, experiment, improve.",
    description: "Marketing is a continuous cycle. Learn from real-world performance, explore new creative approaches and build on what works.",
  },
  {
    icon: UserCheck,
    tone: "bg-status-warning/15 text-status-warning",
    name: "Human-led",
    title: "Automate the work, stay in control.",
    description: "Let agents handle the execution while you remain in control of your brand, strategy and creative direction.",
  },
];

function NewTabLink({ href, className, children }: { href: string; className?: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={className}>
      {children}
      <ExternalLink aria-hidden="true" className="size-3.5" />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}

export function VisionScreen({ onDiscover, onSkip, busy }: { onDiscover: () => void; onSkip: () => void; busy: boolean }) {
  return (
    <div className="grid gap-12 motion-safe:animate-in motion-safe:fade-in motion-safe:duration-300">
      <section aria-labelledby="vision-title" className="grid items-center gap-10 lg:grid-cols-[5fr_7fr] lg:gap-12">
        <div className="grid content-start gap-5">
          <p className="m-0 font-mono text-sm font-semibold tracking-widest text-brand-cyan uppercase">The creative agency of tomorrow</p>
          <h1 id="vision-title" className="m-0 text-4xl font-bold tracking-tight text-foreground sm:text-5xl">
            Meet your AI marketing team.
          </h1>
          <p className="m-0 max-w-xl text-lg text-muted-foreground">
            OpenGroow is an open, modular marketing system that brings together specialized AI agents to research your market, plan your strategy,
            create content and learn from real-world results.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Button variant="glow" size="lg" type="button" onClick={onDiscover} disabled={busy}>
              Discover how it works
              <ArrowRight />
            </Button>
            <Button variant="ghost" size="lg" type="button" onClick={onSkip} disabled={busy}>
              Skip introduction
            </Button>
          </div>
        </div>
        <VisionCanvas />
      </section>

      <section aria-label="What makes OpenGroow different" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        {PILLARS.map((pillar) => (
          <Card key={pillar.name} className="gap-3 px-5">
            <span aria-hidden="true" className={cn("flex size-9 items-center justify-center rounded-lg", pillar.tone)}>
              <pillar.icon className="size-5" />
            </span>
            <h2 className="m-0 grid gap-1 text-base font-semibold text-foreground">
              {pillar.name}
              <span className="text-sm font-medium text-muted-foreground">{pillar.title}</span>
            </h2>
            <p className="m-0 text-sm text-muted-foreground">{pillar.description}</p>
            {pillar.link ? (
              <NewTabLink href={pillar.link.href} className={cn(buttonVariants({ variant: "link", size: "sm" }), "mt-auto w-fit px-0")}>
                {pillar.link.label}
              </NewTabLink>
            ) : null}
          </Card>
        ))}
      </section>

      <Card className="flex-col gap-5 px-6 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-4">
          <span aria-hidden="true" className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-secondary text-foreground">
            <GitFork className="size-5" />
          </span>
          <div className="grid gap-1">
            <h2 className="m-0 text-lg font-semibold text-foreground">Open by design</h2>
            <p className="m-0 max-w-3xl text-sm text-muted-foreground">
              Open-source, extensible and built around an open ecosystem. Bring your own AI models, connect your own tools and make your marketing system
              truly yours.
            </p>
          </div>
        </div>
        <NewTabLink href="https://github.com/OpenGroow/OpenGroow" className={cn(buttonVariants({ variant: "outline" }), "w-fit")}>
          <GitFork />
          View on GitHub
        </NewTabLink>
      </Card>
    </div>
  );
}
