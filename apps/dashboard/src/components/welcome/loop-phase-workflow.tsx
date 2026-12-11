import {
  ArrowRight,
  BookOpen,
  Bot,
  Brain,
  ChartColumn,
  ClipboardList,
  Compass,
  FileText,
  Globe,
  LayoutGrid,
  Library,
  Play,
  Radio,
  Send,
  Sparkles,
  Target,
  TrendingUp,
  UserCheck,
  CircleCheck,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import type { LoopPhase } from "@opengroow/protocol/marketing-loop";
import { Badge } from "@/components/ui/badge";
import { StatusBadge } from "@/components/opengroow/status-badge";
import { BRAND_CORE_ICON } from "@/components/opengroow/loop-phase-presentation";
import { cn } from "@/lib/utils";

// The workflow illustration of each Loop phase on the onboarding (issue #404). Figures are Marketing Mocks, marked
// "Example data"; nothing here reads a Project.

export function ExampleData() {
  return <Badge variant="outline" size="xs">Example data</Badge>;
}

function Node({ icon: Icon, label, hint, tone = "bg-muted text-foreground", className }: { icon: LucideIcon; label: string; hint?: string; tone?: string; className?: string }) {
  return (
    <div className={cn("flex min-w-0 items-center gap-2.5 rounded-xl bg-background/60 p-2.5 ring-1 ring-border", className)}>
      <span aria-hidden="true" className={cn("flex size-8 shrink-0 items-center justify-center rounded-lg", tone)}>
        <Icon className="size-4" />
      </span>
      <span className="grid min-w-0">
        <span className="text-sm font-medium text-foreground">{label}</span>
        {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
      </span>
    </div>
  );
}

function Arrow() {
  return <ArrowRight aria-hidden="true" className="size-4 shrink-0 rotate-90 self-center text-muted-foreground sm:rotate-0" />;
}

/** Steps left to right from `sm` up, top to bottom below. */
function Flow({ children }: { children: ReactNode }) {
  return <div className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-center">{children}</div>;
}

const AGENT_TONE = "bg-primary/15 text-primary";
const HUMAN_TONE = "bg-status-warning/15 text-status-warning";

function DiscoverWorkflow() {
  return (
    <Flow>
      <Node icon={Globe} label="External content" />
      <Arrow />
      <Node icon={Bot} label="Your agents" tone={AGENT_TONE} />
      <Arrow />
      <Node icon={Sparkles} label="Enriched sources" tone="bg-tone-orange/15 text-tone-orange" />
    </Flow>
  );
}

function PlanWorkflow() {
  const inputs: Array<[LucideIcon, string]> = [[BRAND_CORE_ICON, "Brand Core"], [Target, "Sources"], [BookOpen, "Recipes"], [Brain, "Memory"]];
  return (
    <Flow>
      <div className="grid grid-cols-2 gap-1.5 sm:w-48 sm:shrink-0">
        {inputs.map(([Icon, label]) => (
          <span key={label} className="flex items-center gap-1.5 rounded-lg bg-muted px-2 py-1.5 text-xs text-foreground">
            <Icon aria-hidden="true" className="size-3.5 text-muted-foreground" />
            {label}
          </span>
        ))}
      </div>
      <Arrow />
      <Node icon={Bot} label="Strategy agent" tone={AGENT_TONE} />
      <Arrow />
      <div className="grid gap-2 rounded-xl bg-background/60 p-3 ring-1 ring-border sm:flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <ClipboardList aria-hidden="true" className="size-4 text-tone-cyan" />
          <span className="text-sm font-medium text-foreground">Content Plan</span>
          <StatusBadge tone="warning" label="Needs approval" />
        </div>
        <ul className="m-0 grid list-none gap-1 p-0 text-sm text-muted-foreground">
          <li>3 Reels</li>
          <li>2 Carousels</li>
          <li>1 Blog article</li>
        </ul>
        <ExampleData />
      </div>
    </Flow>
  );
}

function CreateWorkflow() {
  return (
    <div className="grid gap-3">
      <Flow>
        <div className="grid gap-1.5 sm:w-52 sm:shrink-0">
          <Node icon={Bot} label="Agent" hint="Who creates" tone={AGENT_TONE} />
          <Node icon={BookOpen} label="Recipe" hint="How to create, reusable" tone="bg-tone-violet/15 text-tone-violet" />
          <Node icon={FileText} label="Brief" hint="What to create" />
        </div>
        <Arrow />
        <Node icon={Sparkles} label="Mission" hint="One execution" tone="bg-tone-violet/15 text-tone-violet" />
        <Arrow />
        <div className="grid gap-1.5">
          {([[Play, "Video"], [LayoutGrid, "Carousel"], [FileText, "Article"]] as Array<[LucideIcon, string]>).map(([Icon, label]) => (
            <span key={label} className="flex items-center gap-1.5 rounded-lg bg-muted px-2 py-1.5 text-xs text-foreground">
              <Icon aria-hidden="true" className="size-3.5 text-muted-foreground" />
              {label}
            </span>
          ))}
        </div>
        <Arrow />
        <Node icon={UserCheck} label="You approve" tone={HUMAN_TONE} />
      </Flow>
      <p className="m-0 text-xs text-muted-foreground">A recipe is reused by many missions. A mission can also be created without a Content Plan.</p>
    </div>
  );
}

function PublishWorkflow() {
  return (
    <Flow>
      <Node icon={CircleCheck} label="Approved content" tone="bg-tone-green/15 text-tone-green" />
      <Arrow />
      <Node icon={Send} label="Publishers" hint="Integrations" tone="bg-tone-blue/15 text-tone-blue" />
      <Arrow />
      <Node icon={Radio} label="Publications" />
    </Flow>
  );
}

const FIGURES: Array<[string, string]> = [["Views", "12.4K"], ["Engagement", "4.2%"], ["Shares", "248"]];
const BY_RECIPE: Array<[string, number]> = [["Educational Carousel", 5800], ["Relatable Reel", 4200], ["Product Demo", 2400]];

function MeasureWorkflow() {
  const best = Math.max(...BY_RECIPE.map(([, views]) => views));
  return (
    <div className="grid gap-3 rounded-xl bg-background/60 p-3 ring-1 ring-border">
      <div className="flex items-center gap-2">
        <ChartColumn aria-hidden="true" className="size-4 text-tone-green" />
        <span className="text-sm font-medium text-foreground">Performance</span>
        <span className="ml-auto"><ExampleData /></span>
      </div>
      <dl className="m-0 grid grid-cols-3 gap-2">
        {FIGURES.map(([label, value]) => (
          <div key={label} className="grid gap-0.5 rounded-lg bg-muted px-3 py-2">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="m-0 text-xl font-semibold text-foreground tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="grid gap-1.5">
        <span className="text-xs text-muted-foreground">Performance by recipe</span>
        {BY_RECIPE.map(([recipe, views]) => (
          <div key={recipe} className="grid grid-cols-[minmax(0,10rem)_1fr_auto] items-center gap-2 text-sm">
            <span className="truncate text-foreground">{recipe}</span>
            <span className="h-2 overflow-hidden rounded-full bg-muted">
              <span style={{ width: `${(views / best) * 100}%` }} className="block h-full rounded-full bg-tone-green" />
            </span>
            <span className="text-muted-foreground tabular-nums">{views.toLocaleString("en-US")} views</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function LearnWorkflow() {
  return (
    <Flow>
      <Node icon={TrendingUp} label="Performance data" />
      <Arrow />
      <Node icon={Brain} label="Strategic Review" tone="bg-status-warning/15 text-status-warning" />
      <Arrow />
      <div className="grid gap-1.5 sm:flex-1">
        <Node icon={Target} label="Exploit" hint="Build on promising recipes and creative approaches" tone="bg-tone-green/15 text-tone-green" />
        <Node icon={Compass} label="Explore" hint="Experiment with new formats, hooks and recipes" tone="bg-tone-cyan/15 text-tone-cyan" />
      </div>
      <Arrow />
      <div className="grid gap-1.5">
        <Node icon={Library} label="Strategic Memory" />
        <Node icon={ClipboardList} label="Next content plans" tone="bg-tone-cyan/15 text-tone-cyan" />
      </div>
    </Flow>
  );
}

const WORKFLOWS: Record<LoopPhase, () => ReactNode> = {
  discover: DiscoverWorkflow,
  plan: PlanWorkflow,
  create: CreateWorkflow,
  publish: PublishWorkflow,
  measure: MeasureWorkflow,
  learn: LearnWorkflow,
};

export function LoopPhaseWorkflow({ phase }: { phase: LoopPhase }) {
  const Workflow = WORKFLOWS[phase];
  return <Workflow />;
}
