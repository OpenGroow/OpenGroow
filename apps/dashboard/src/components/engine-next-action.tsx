"use client";

import Link from "next/link";
import { createContext, useContext, useState, type ReactNode } from "react";
import { ArrowRight, CalendarPlus, LoaderCircle, RefreshCw, RotateCcw } from "lucide-react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { LoopItem } from "@opengroow/protocol/loop-view";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { RegenerateDraftDialog } from "@/src/components/content-plan-draft-dialogs";
import { InfeasibleContents } from "@/src/components/infeasible-contents";
import { ReviewFailedButtons, useCycleAction } from "@/src/components/strategic-cycle-prepare";
import { projectPagePath } from "@/src/lib/project-paths";

// The one next action of The Engine (ADR-108, PRD strategic-cycles §9, issue #430), read from `engine_control.get`:
// what the cycle needs to start, required apart from recommended, then the action of the situation. When everything
// runs normally there is no action and nothing is shown: a loop at work is never a warning.

type Requirements = { blocking: LoopItem[]; recommended: LoopItem[] };
type NextAction =
  | { kind: "complete_setup" | "first_plan" | "prepare_next"; label: string }
  | { kind: "retry_planning"; label: string; droppedContents?: { title: string; reason: string }[] }
  | { kind: "retry_review"; label: string; cycleId: string }
  | { kind: "review_plan" | "regenerate_draft"; label: string; planId: string };
type Preparation = { number: number; step: "review" | "planning" | "checking" };

const PREPARATION_STEPS: Record<Preparation["step"], string> = {
  review: "The Strategic Review is analysing your cycles…",
  planning: "Content Planning is writing the draft…",
  checking: "Checking that each content can be produced…",
};
type Control = { requirements: Requirements; nextAction: NextAction | null; preparation?: Preparation | null; firstCycle?: boolean } | null | undefined;

/**
 * What opens the Configuration of The Engine page, provided by the page: a link to a hash of the same page raises no
 * `hashchange` in Next. Absent on the Overview, whose link goes to the page with the hash.
 */
export const ConfigurationOpener = createContext<(() => void) | null>(null);
/** A link to the page's own controls opens them in place; any other link keeps its navigation. */
function ConfigLink({ href, className, children }: { href: string; className: string; children: ReactNode }) {
  const open = useContext(ConfigurationOpener);
  return (
    <Link href={href} onClick={open && href.startsWith("#") ? open : undefined} className={className}>
      {children}
    </Link>
  );
}

/** Where an item is fixed: the controls of The Engine (this page, or from the Overview), or another page of the Project. */
const hrefOf = (instanceId: string, path: string | undefined, from: "engine" | "overview") =>
  path === undefined || path === "engine" ? (from === "engine" ? "#engine-controls" : `${projectPagePath(instanceId, "marketing-loop")}#engine-controls`) : projectPagePath(instanceId, path);

function Items({ instanceId, label, items, from, heading }: { instanceId: string; label: string; items: LoopItem[]; from: "engine" | "overview"; heading?: boolean }) {
  if (items.length === 0) return null;
  return (
    <section aria-label={label} className="grid gap-1">
      {heading ? <h3 className="m-0 text-xs font-semibold tracking-wide text-muted-foreground uppercase">{label.replace(" to start a cycle", "")}</h3> : null}
      <ul className="m-0 grid list-none gap-1 p-0 text-lg">
        {items.map((item) => (
          <li key={item.message}>
            <ConfigLink href={hrefOf(instanceId, item.path, from)} className="underline-offset-4 hover:underline">
              {item.message}
            </ConfigLink>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The first-cycle entry of the Overview: the same requirements and action as The Engine, until the Project has a cycle. */
export function FirstCycleEntry({ projectId }: { projectId: string }) {
  return <EngineNextAction instanceId={projectId} from="overview" />;
}

type Renderer = (props: { action: NextAction; instanceId: string; from: "engine" | "overview"; prepare: () => void; pending: string | null; run: Run; regenerate: () => void }) => ReactNode;
type Run = (name: string, call: () => Promise<unknown>, fallback: string) => Promise<void>;

const link = (href: string, label: string) => (
  <ConfigLink href={href} className={buttonVariants({ variant: "accent" })}>
    {label}
    <ArrowRight aria-hidden="true" />
  </ConfigLink>
);

const prepareButton: Renderer = ({ action, prepare, pending }) => (
  <Button type="button" variant="accent" loading={pending === action.kind} onClick={prepare}>
    {action.kind === "retry_planning" ? <RotateCcw aria-hidden="true" /> : <CalendarPlus aria-hidden="true" />}
    {action.label}
  </Button>
);

/** How each next action renders: one entry per kind, so a new kind cannot be forgotten. */
const RENDERERS: Record<NextAction["kind"], Renderer> = {
  complete_setup: ({ action, instanceId, from }) => link(hrefOf(instanceId, "engine", from), action.label),
  review_plan: ({ action, instanceId }) => link(projectPagePath(instanceId, "content-plans"), action.label),
  first_plan: prepareButton,
  prepare_next: prepareButton,
  retry_planning: prepareButton,
  retry_review: ({ action, pending, run }) =>
    action.kind === "retry_review" ? <ReviewFailedButtons cycleId={action.cycleId as Id<"strategicCycles">} pending={pending} run={run} retryLabel={action.label} /> : null,
  regenerate_draft: ({ action, regenerate }) => (
    <Button type="button" variant="accent" onClick={regenerate}>
      <RefreshCw aria-hidden="true" />
      {action.label}
    </Button>
  ),
};

export function EngineNextAction({ instanceId, from = "engine" }: { instanceId: string; from?: "engine" | "overview" }) {
  const control = useQuery(api.engine_control.get, { instanceId }) as Control;
  const prepare = useMutation(api.strategic_cycles.prepare);
  const { pending, error, run } = useCycleAction();
  const [regenerating, setRegenerating] = useState(false);
  if (control && !control.nextAction && control.preparation && from === "engine") return <PreparationProgress preparation={control.preparation} />;
  if (!control?.nextAction || (from === "overview" && control.firstCycle !== true)) return null;
  const { requirements, nextAction: action } = control;
  const blocked = requirements.blocking.length > 0;

  return (
    <Card aria-label="Next action" className={cn("h-fit w-full gap-4 px-6 py-5", blocked ? "border-status-warning/50 bg-status-warning/10" : null)}>
      <div className="flex items-center justify-between gap-3">
        <h2 className={cn("m-0 flex items-center gap-3 text-lg font-semibold", blocked ? "text-status-warning" : "text-tone-blue")}>
          <ArrowRight aria-hidden="true" className="size-7 rounded-full border-2 border-current p-1.5" />
          {from === "overview" ? "Start your first Strategic Cycle" : "Next action"}
        </h2>
        {/* What the items are: required to start, or only recommended. */}
        {blocked || requirements.recommended.length > 0 ? (
          <span className={cn("rounded-full px-3 py-1 text-xs font-semibold tracking-wide uppercase", blocked ? "bg-status-warning/15 text-status-warning" : "bg-tone-blue/15 text-tone-blue")}>
            {blocked ? "Required" : "Recommended"}
          </span>
        ) : null}
      </div>
      <Items instanceId={instanceId} label="Required to start a cycle" items={requirements.blocking} from={from} />
      <Items instanceId={instanceId} label="Recommended" items={requirements.recommended} from={from} heading={blocked} />
      {action.kind === "retry_planning" && action.droppedContents ? (
        <div className="grid min-w-0 gap-2">
          <p className="m-0 text-sm font-medium">Nothing in the last plan was feasible.</p>
          <InfeasibleContents contents={action.droppedContents} />
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {RENDERERS[action.kind]({
          action, instanceId, from, pending, run,
          prepare: () => void run(action.kind, () => prepare({ instanceId }), "The next cycle could not be prepared."),
          regenerate: () => setRegenerating(true),
        })}
      </div>
      {error ? (
        <p role="alert" className="m-0 text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {regenerating && action.kind === "regenerate_draft" ? <RegenerateDraftDialog planId={action.planId} onClose={() => setRegenerating(false)} /> : null}
    </Card>
  );
}

/** While a preparation works, the page says so: the Strategic Review, Content Planning, then the Feasibility Checks. */
function PreparationProgress({ preparation }: { preparation: Preparation }) {
  return (
    <Card aria-label="Preparation in progress" role="status" className="h-fit w-full gap-2 px-6 py-5">
      <h2 className="m-0 flex items-center gap-3 text-lg font-semibold text-tone-blue">
        <LoaderCircle aria-hidden="true" className="size-7 animate-spin motion-reduce:animate-none" />
        Preparing cycle #{preparation.number}
      </h2>
      <p className="m-0 text-lg">{PREPARATION_STEPS[preparation.step]}</p>
      <p className="m-0 text-sm text-muted-foreground">It takes a few minutes. The draft then waits for your approval.</p>
    </Card>
  );
}
