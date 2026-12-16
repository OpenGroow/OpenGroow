"use client";

import * as React from "react";
import Link from "next/link";
import { useMutation, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { ArrowRight, CircleAlert } from "lucide-react";
import type { LoopItem, LoopOperation, LoopOutcomes, LoopPhaseView } from "@opengroow/protocol/loop-view";
import { LOOP_PHASE_LABELS, START_FIXES, type LoopPhase } from "@opengroow/protocol/marketing-loop";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { LOOP_PHASE_LOOK } from "@/components/opengroow/loop-phase-presentation";
import { refusalMessage } from "@/src/lib/convex-error";
import { relativeTime } from "@/src/lib/relative-time";
import { runNowRefusal } from "@/src/lib/job-run-now";
import { projectPagePath } from "@/src/lib/project-paths";

// The six Loop phase cards of the Overview (ADR-106, PRD onboarding-and-marketing-loop §5): each phase's existing
// `LoopPhaseView`, presented for daily use with one line of state and one direct action. Nothing here is stored or
// judged anew: The Engine keeps its own readiness warnings.

/** How the Overview presents a phase; "not set up" is not a problem and blocks nothing. */
type Presentation = "not_set_up" | "running" | "blocked" | "configured";

/** A link, a Run Now of a Job, or the preparation of the next Strategic Cycle (ADR-108). */
type Action = { label: string; href: string } | { label: string; runJobId: string } | { label: string; prepare: true; jobId: string };

type CardView = { presentation: Presentation; line: string; action: Action; secondary?: { label: string; href: string } };

/** What the Overview reads besides the phase views: the existing readings of The Engine and of the Sources page. */
type Readings = {
  sources: number;
  /** An Agent of the Project declares a Source type: Sources can be brought in, by hand or by a Job. */
  canBringSources: boolean;
  plan: LoopOutcomes["plan"]["period"];
  latestCycleNumber: number | undefined;
  review: LoopOutcomes["learn"];
};

const FIX_LABELS: Record<string, string> = {
  ...Object.fromEntries(Object.values(START_FIXES).map((fix) => [fix.path, fix.label])),
  jobs: "Open Jobs",
  missions: "Open Missions",
  "content-plans": "Open Content Plans",
  analytics: "Open Analytics",
  sources: "Open Sources",
};

const fixLabelOf = (path: string) => (path.startsWith("missions/") ? "Open Mission" : FIX_LABELS[path] ?? "Open");

const jobOf = (view: LoopPhaseView) => view.operations.find((operation): operation is LoopOperation & { job: NonNullable<LoopOperation["job"]> } => operation.kind === "job" && operation.job !== undefined);
const operationOf = (view: LoopPhaseView, id: string) => view.operations.find((operation) => operation.id === id);
/** Nobody performs the operation: no Agent or integration is there to do it. */
const nobodyPerforms = (view: LoopPhaseView, id: string) => (operationOf(view, id)?.performers.length ?? 0) === 0;

const since = (label: string, at: number | undefined, otherwise: string) => (at === undefined ? otherwise : `${label} ${relativeTime(at)}.`);

type PhaseRules = {
  /** No operation of the phase is configured yet: nobody performs it. A partly configured phase is in use. */
  notSetUp: (view: LoopPhaseView, readings: Readings) => boolean;
  /** The set-up action's label. */
  setUp: string;
  /** The phase's own line and action once it is set up. */
  inUse: (view: LoopPhaseView, readings: Readings, running: boolean) => Omit<CardView, "presentation">;
};

const stateOf = (view: LoopPhaseView) => {
  const waiting = view.waiting.find((item) => item.path) ?? view.waiting[0];
  return (fallback: string) => waiting?.message ?? view.missing[0]?.message ?? fallback;
};
const progress = { label: "View progress", href: "jobs" };

const PHASE_RULES: Record<LoopPhase, PhaseRules> = {
  discover: {
    // Sources can still be added by hand without any Source collection Job.
    notSetUp: (view, readings) => jobOf(view) === undefined && readings.sources === 0 && !readings.canBringSources,
    setUp: "Explore agents",
    inUse: (view, readings, running) => {
      const line = readings.sources === 0 ? "No Source yet." : `${readings.sources} ${readings.sources === 1 ? "Source" : "Sources"}.`;
      return {
        line: running ? `${jobOf(view)?.name ?? "Source collection"} is running.` : stateOf(view)(line),
        action: { label: readings.sources === 0 ? "Add source" : "View sources", href: "sources" },
      };
    },
  },
  plan: {
    notSetUp: (view) => jobOf(view) === undefined,
    setUp: "Set up content planning",
    inUse: (view, readings, running) => {
      const job = jobOf(view)!;
      const state = stateOf(view);
      if (running) return { line: `${job.name} is running.`, action: progress };
      if (readings.plan?.status === "draft") return { line: state("A Content Plan is waiting for your approval."), action: { label: "Review plan", href: "content-plans" } };
      if (readings.plan?.status === "approved") {
        return {
          line: state(`Cycle #${readings.plan.cycleNumber} approved, until ${readings.plan.end}.`),
          action: { label: "View plan", href: "content-plans" },
          secondary: { label: "Editorial Calendar", href: "editorial-calendar" },
        };
      }
      const label = readings.latestCycleNumber === undefined ? "Generate your first content plan" : "Prepare next cycle";
      return { line: state("No cycle is planned."), action: { label, prepare: true, jobId: job.job.id } };
    },
  },
  create: {
    notSetUp: (view) => nobodyPerforms(view, "creative-missions"),
    setUp: "Explore agents",
    inUse: (view, _readings, running) => {
      const waiting = view.waiting.find((item) => item.path);
      if (waiting?.path) return { line: waiting.message, action: { label: "Review content", href: waiting.path } };
      if (running) return { line: "Missions are in production.", action: { label: "View missions", href: "missions" } };
      const noRecipe = view.missing.find((item) => item.path === "recipes");
      if (noRecipe) return { line: noRecipe.message, action: { label: "Open recipes", href: "recipes" } };
      const lastAt = operationOf(view, "creative-missions")?.lastAt;
      return lastAt === undefined
        ? { line: view.missing[0]?.message ?? "No Mission yet.", action: { label: "Create mission", href: "missions?create=1" } }
        : { line: since("Last Mission activity", lastAt, ""), action: { label: "View missions", href: "missions" } };
    },
  },
  publish: {
    notSetUp: (view) => nobodyPerforms(view, "publishing"),
    setUp: "Connect publisher",
    inUse: (view, _readings, running) => {
      const publishing = operationOf(view, "publishing");
      const line = publishing?.nextAt !== undefined
        ? `Next publication ${new Date(publishing.nextAt).toLocaleString("en", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}.`
        : since("Last published", publishing?.lastAt, "Nothing published yet.");
      return { line: running ? "Publishing now." : stateOf(view)(line), action: { label: "View publications", href: "analytics" } };
    },
  },
  measure: {
    notSetUp: (view) => nobodyPerforms(view, "performance-readings"),
    setUp: "Connect analytics",
    inUse: (view) => ({
      line: stateOf(view)(since("Last reading", operationOf(view, "performance-readings")?.lastAt, "No reading yet.")),
      action: { label: "View performance", href: "analytics" },
    }),
  },
  learn: {
    notSetUp: (view) => jobOf(view) === undefined,
    setUp: "Set up strategic review",
    inUse: (view, readings, running) => {
      const job = jobOf(view)!;
      const state = stateOf(view);
      if (running) return { line: `${job.name} is running.`, action: progress };
      if (readings.review) return { line: state(since("Last Strategic Review", readings.review.reviewedAt, "")), action: { label: "View strategic memory", href: "memory" } };
      return { line: state("No Strategic Review yet."), action: { label: "Run strategic review", runJobId: job.job.id } };
    },
  },
};

function setUpAction(view: LoopPhaseView): Action {
  const path = view.missing[0]?.path ?? (view.phase === "publish" || view.phase === "measure" ? "publishers" : "agents");
  if (view.phase === "create" && path === "recipes") return { label: "Open recipes", href: path };
  return { label: PHASE_RULES[view.phase].setUp, href: path };
}

function cardOf(view: LoopPhaseView, readings: Readings): CardView {
  const rules = PHASE_RULES[view.phase];
  const blocker: LoopItem | undefined = view.blockers[0];
  if (blocker) {
    const more = view.blockers.length > 1 ? ` (and ${view.blockers.length - 1} more)` : "";
    const fallback = rules.inUse(view, readings, false).action;
    return { presentation: "blocked", line: `${blocker.message}${more}`, action: blocker.path ? { label: fixLabelOf(blocker.path), href: blocker.path } : fallback };
  }
  if (rules.notSetUp(view, readings)) return { presentation: "not_set_up", line: view.missing[0]?.message ?? "Not set up yet.", action: setUpAction(view) };
  const running = view.activity === "running";
  return { presentation: running ? "running" : "configured", ...rules.inUse(view, readings, running) };
}

/** Why Run Now cannot start the action's Job right now, as the Jobs page says; null when it can. */
function refusalOf(view: LoopPhaseView, action: Action): string | null {
  const jobId = "runJobId" in action ? action.runJobId : "prepare" in action ? action.jobId : null;
  if (jobId === null) return null;
  const job = view.operations.find((operation) => operation.job?.id === jobId)?.job;
  return job ? runNowRefusal(job) : null;
}

function PhaseCard({ view, readings, projectId }: { view: LoopPhaseView; readings: Readings; projectId: string }) {
  const runNow = useMutation(api.jobs.runNow);
  const prepare = useMutation(api.strategic_cycles.prepare);
  const [starting, setStarting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const look = LOOP_PHASE_LOOK[view.phase];
  const Icon = look.icon;
  const { presentation, line, action, secondary } = cardOf(view, readings);
  const refusal = refusalOf(view, action);
  const href = (path: string) => projectPagePath(projectId, path);

  async function start(started: Exclude<Action, { href: string }>) {
    setError(null);
    setStarting(true);
    try {
      if ("prepare" in started) await prepare({ instanceId: projectId });
      else await runNow({ jobId: started.runJobId as Id<"jobs"> });
    } catch (reason: unknown) {
      setError(refusalMessage(reason, `Failed to run ${LOOP_PHASE_LABELS[view.phase]}.`));
    } finally {
      setStarting(false);
    }
  }

  return (
    <li>
      <Card
        data-slot="loop-phase-card"
        data-phase={view.phase}
        data-presentation={presentation}
        className={cn("h-full gap-3 px-5 py-5", presentation === "blocked" && "border-status-warning/60")}
      >
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className={cn("flex size-10 shrink-0 items-center justify-center rounded-xl bg-muted", look.text)}>
            <Icon className="size-5" />
          </span>
          <h3 className="m-0 flex-1 text-lg font-semibold text-foreground">{LOOP_PHASE_LABELS[view.phase]}</h3>
          {presentation === "running" ? (
            <span data-slot="loop-phase-running" className="flex items-center gap-2 text-sm text-muted-foreground">
              <span aria-hidden="true" className={cn("size-2 animate-pulse rounded-full bg-current", look.text)} />
              Running
            </span>
          ) : null}
        </div>
        <p className={cn("m-0 flex items-start gap-1.5 text-sm", presentation === "blocked" ? "text-status-warning" : "text-muted-foreground")}>
          {presentation === "blocked" ? <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" /> : null}
          <span>{line}</span>
        </p>
        <div className="mt-auto flex flex-wrap items-center gap-3">
          {!("href" in action) ? (
            <Button
              type="button"
              variant="accent"
              size="sm"
              data-slot="loop-phase-action"
              disabled={refusal !== null}
              loading={starting}
              title={refusal ?? undefined}
              onClick={() => void start(action)}
            >
              {action.label}
            </Button>
          ) : (
            <Link data-slot="loop-phase-action" href={href(action.href)} className={buttonVariants({ variant: "accent", size: "sm" })}>
              {action.label}
            </Link>
          )}
          {secondary ? (
            <Link href={href(secondary.href)} className={buttonVariants({ variant: "link", size: "sm", className: "px-0" })}>
              {secondary.label}
              <ArrowRight aria-hidden="true" />
            </Link>
          ) : null}
          {refusal ? <span className="text-sm text-muted-foreground">{refusal}</span> : null}
        </div>
        {error ? <p role="alert" className="m-0 text-sm text-destructive">{error}</p> : null}
      </Card>
    </li>
  );
}

/** The six phase cards, in loop order; nothing while loading or for a Project out of reach. */
export function ProjectLoopCards({ projectId }: { projectId: string }) {
  const loop = useQuery(api.loop_phases.get, { instanceId: projectId }) as { phases: LoopPhaseView[] } | null | undefined;
  const outcomes = useQuery(api.loop_outcomes.get, { instanceId: projectId }) as Pick<LoopOutcomes, "plan" | "learn"> | null | undefined;
  const sources = useQuery(api.sources.counts, { instanceId: projectId });
  const platforms = useQuery(api.source_platforms.forInstance, { instanceId: projectId });
  if (!loop || !outcomes || !sources || !platforms) return null;

  const readings: Readings = { sources: sources.total, canBringSources: platforms.length > 0, plan: outcomes.plan.period, latestCycleNumber: outcomes.plan.latestCycleNumber, review: outcomes.learn };
  return (
    <section aria-label="Marketing Loop" data-slot="loop-phases">
      <ul className="m-0 grid list-none gap-4 p-0 sm:grid-cols-2 xl:grid-cols-3">
        {loop.phases.map((view) => (
          <PhaseCard key={view.phase} view={view} readings={readings} projectId={projectId} />
        ))}
      </ul>
    </section>
  );
}
