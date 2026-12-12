"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowRight, CalendarPlus, RefreshCw, RotateCcw } from "lucide-react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { LoopItem } from "@opengroow/protocol/loop-view";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { RegenerateDraftDialog } from "@/src/components/content-plan-draft-dialogs";
import { refusalMessage } from "@/src/lib/convex-error";
import { projectPagePath } from "@/src/lib/project-paths";

// The one next action of The Engine (ADR-108, PRD strategic-cycles §9, issue #430), read from `engine_control.get`:
// what the cycle needs to start, required apart from recommended, then the action of the situation. When everything
// runs normally there is no action and nothing is shown: a loop at work is never a warning.

type Requirements = { blocking: LoopItem[]; recommended: LoopItem[] };
type NextAction =
  | { kind: "complete_setup" | "first_plan" | "retry_planning" | "prepare_next"; label: string }
  | { kind: "retry_review"; label: string; cycleId: string }
  | { kind: "review_plan" | "regenerate_draft"; label: string; planId: string };
type Control = { requirements: Requirements; nextAction: NextAction | null; firstCycle?: boolean } | null | undefined;

/** Where an item is fixed: the controls of The Engine (this page, or from the Overview), or another page of the Project. */
const hrefOf = (instanceId: string, path: string | undefined, from: "engine" | "overview") =>
  path === undefined || path === "engine" ? (from === "engine" ? "#engine-controls" : `${projectPagePath(instanceId, "marketing-loop")}#engine-controls`) : projectPagePath(instanceId, path);

function Items({ instanceId, label, items, from }: { instanceId: string; label: string; items: LoopItem[]; from: "engine" | "overview" }) {
  if (items.length === 0) return null;
  return (
    <section aria-label={label} className="grid gap-1">
      <h3 className="m-0 text-xs font-semibold tracking-wide text-muted-foreground uppercase">{label.replace(" to start a cycle", "")}</h3>
      <ul className="m-0 grid list-none gap-1 p-0 text-sm">
        {items.map((item) => (
          <li key={item.message}>
            <Link href={hrefOf(instanceId, item.path, from)} className="underline-offset-4 hover:underline">
              {item.message}
            </Link>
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

export function EngineNextAction({ instanceId, from = "engine" }: { instanceId: string; from?: "engine" | "overview" }) {
  const control = useQuery(api.engine_control.get, { instanceId }) as Control;
  const prepare = useMutation(api.strategic_cycles.prepare);
  const retryReview = useMutation(api.strategic_cycles.retryReview);
  const planWithoutReview = useMutation(api.strategic_cycles.planWithoutReview);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [regenerating, setRegenerating] = useState(false);
  if (!control?.nextAction || (from === "overview" && control.firstCycle !== true)) return null;
  const { requirements, nextAction: action } = control;

  async function run(name: string, call: () => Promise<unknown>, fallback: string): Promise<void> {
    setError(null);
    setPending(name);
    try {
      await call();
    } catch (reason: unknown) {
      setError(refusalMessage(reason, fallback));
    } finally {
      setPending(null);
    }
  }

  const prepareNow = (name: string) => () => void run(name, () => prepare({ instanceId }), "The next cycle could not be prepared.");
  const link = (href: string, label: string) => (
    <Link href={href} className={buttonVariants({ variant: "accent" })}>
      {label}
      <ArrowRight aria-hidden="true" />
    </Link>
  );

  return (
    <Card aria-label="Next action" className="gap-4 px-5 py-4">
      <h2 className="m-0 text-xl font-semibold">{from === "overview" ? "Start your first Strategic Cycle" : "Next action"}</h2>
      <Items instanceId={instanceId} label="Required to start a cycle" items={requirements.blocking} from={from} />
      <Items instanceId={instanceId} label="Recommended" items={requirements.recommended} from={from} />
      <div className="flex flex-wrap items-center gap-2">
        {action.kind === "complete_setup" ? link(hrefOf(instanceId, "engine", from), action.label) : null}
        {action.kind === "review_plan" ? link(projectPagePath(instanceId, "content-plans"), action.label) : null}
        {action.kind === "first_plan" || action.kind === "prepare_next" || action.kind === "retry_planning" ? (
          <Button type="button" variant="accent" loading={pending === action.kind} onClick={prepareNow(action.kind)}>
            {action.kind === "retry_planning" ? <RotateCcw aria-hidden="true" /> : <CalendarPlus aria-hidden="true" />}
            {action.label}
          </Button>
        ) : null}
        {action.kind === "retry_review" ? (
          <>
            <Button type="button" variant="accent" loading={pending === "retry"} onClick={() => void run("retry", () => retryReview({ cycleId: action.cycleId as Id<"strategicCycles"> }), "The review could not be retried.")}>
              <RotateCcw aria-hidden="true" />
              {action.label}
            </Button>
            <Button type="button" variant="outline" loading={pending === "plan"} onClick={() => void run("plan", () => planWithoutReview({ cycleId: action.cycleId as Id<"strategicCycles"> }), "The cycle could not be planned.")}>
              Plan without review
            </Button>
          </>
        ) : null}
        {action.kind === "regenerate_draft" ? (
          <Button type="button" variant="accent" onClick={() => setRegenerating(true)}>
            <RefreshCw aria-hidden="true" />
            {action.label}
          </Button>
        ) : null}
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
