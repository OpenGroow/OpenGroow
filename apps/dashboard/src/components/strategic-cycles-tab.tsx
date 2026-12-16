"use client";

import Link from "next/link";
import * as React from "react";
import { useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { decisionKindLabel, type StrategicDecisionKind } from "@opengroow/protocol/strategic-cycle";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { StatusBadge, type StatusTone } from "@/components/opengroow/status-badge";
import { projectPagePath } from "@/src/lib/project-paths";
import { decisionTone } from "@/src/components/content-plan-types";
import { AssessmentLine, EvaluationPanel, type Assessment, type CycleEvaluation } from "@/src/components/strategic-cycle-evaluation";
import { ComparisonView, PerformanceSection, TrendsView } from "@/src/components/strategic-cycle-performance";
import { plural } from "@/src/lib/plural";

// The Strategic Cycles tab of The Engine (ADR-108, issue #426): the history of the Project's cycles, newest first, and
// the detail of one: its execution by decision, as a funnel (Planned, Created, Published, Late, Unmet with its reason),
// with links to the Content Plan and the Missions, which hold their Publications.

type Status = "preparing" | "scheduled" | "active" | "closed" | "cancelled";
const STATUSES: Record<Status, { label: string; tone: StatusTone }> = {
  preparing: { label: "Preparing", tone: "progress" },
  scheduled: { label: "Scheduled", tone: "info" },
  active: { label: "Active", tone: "active" },
  closed: { label: "Closed", tone: "neutral" },
  cancelled: { label: "Cancelled", tone: "warning" },
};

type Funnel = { planned: number; created: number; published: number; late: number; pending: number; unmet: { total: number; reasons: Record<string, number> } };
type ContentRow = {
  _id: string;
  title: string;
  state: "published" | "late" | "pending" | "unmet";
  missionId: string | null;
  unmet?: { reason: string; message: string };
  publications: Array<{ _id: string; target: string; status: string; publishedAt?: number; late: boolean }>;
};
type CycleSummary = {
  _id: string;
  number: number;
  status: Status;
  startedAt?: number;
  expectedEndAt?: number;
  endedAt?: number;
  cycleDurationDays: number;
  observationDays: number;
  timezone: string;
  cancelledAt?: number;
  cancelNote?: string;
};
type HistoryRow = CycleSummary & {
  plan: { _id: string; status: string; decisions: number } | null;
  execution: { planned: number; published: number; late: number; pending: number; unmet: number };
};
type CycleDetail = {
  cycle: CycleSummary;
  plan: { _id: string; status: string } | null;
  totals: Funnel;
  decisions: Array<{ id: string; kind: StrategicDecisionKind; statement: string; funnel: Funnel; contents: ContentRow[]; assessment: Assessment | null }>;
  evaluation: CycleEvaluation | null;
};

const day = (at: number, timeZone: string) => new Date(at).toLocaleDateString("en-US", { dateStyle: "medium", timeZone });
const linkClass = "break-words text-primary underline-offset-4 hover:underline";

/** "Mar 4, 2030 – Mar 11, 2030", or what is known of it. */
function period(cycle: CycleSummary): string {
  const { startedAt, expectedEndAt, endedAt, timezone } = cycle;
  if (startedAt === undefined || expectedEndAt === undefined) return "Dates set at approval";
  return `${day(startedAt, timezone)} – ${day(endedAt ?? expectedEndAt, timezone)}`;
}

export function StrategicCyclesTab({ instanceId, selectedId, onSelect }: { instanceId: string; selectedId: string | null; onSelect: (cycleId: string | null) => void }) {
  const history = useQuery(api.strategic_cycle_history.list, { instanceId }) as HistoryRow[] | null | undefined;
  const [view, setView] = React.useState<"history" | "trends">("history");
  const [compared, setCompared] = React.useState<string[]>([]);
  const toggle = (cycleId: string) => setCompared((ids) => (ids.includes(cycleId) ? ids.filter((id) => id !== cycleId) : [...ids, cycleId]));
  return (
    <section aria-label="Strategic Cycles" className="-mt-5 grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant={view === "history" ? "default" : "outline"} onClick={() => setView("history")}>
          History
        </Button>
        <Button size="sm" variant={view === "trends" ? "default" : "outline"} onClick={() => setView("trends")}>
          Trends
        </Button>
      </div>
      {view === "trends" ? <TrendsView instanceId={instanceId} /> : null}
      {view === "history" && compared.length > 0 ? <ComparisonView cycleIds={compared} /> : null}
      {history === undefined ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
      {view === "history" && history && history.length === 0 ? (
        <Card className="grid gap-2 p-6">
          <p className="m-0 text-base font-semibold">No Strategic Cycle yet</p>
          <p className="m-0 text-sm text-muted-foreground">A cycle appears here as soon as its preparation starts, and stays as the history of what was decided and executed.</p>
        </Card>
      ) : null}
      {view === "history" && history && history.length > 0 ? (
        <ul className="m-0 grid min-w-0 list-none gap-3 p-0">
          {history.map((cycle) => (
            <li key={cycle._id} data-cycle={cycle._id} className="min-w-0">
              <CycleRow cycle={cycle} onOpen={() => onSelect(cycle._id)} compared={compared.includes(cycle._id)} onToggleCompare={() => toggle(cycle._id)} />
            </li>
          ))}
        </ul>
      ) : null}
      <Sheet open={selectedId !== null} onOpenChange={(open) => { if (!open) onSelect(null); }}>
        {selectedId !== null ? (
          <SheetContent className="w-[min(100vw,46rem)]">
            <CycleDetailView instanceId={instanceId} cycleId={selectedId} />
          </SheetContent>
        ) : null}
      </Sheet>
    </section>
  );
}

/** When a cancelled cycle was stopped, with the note its owner left; nothing for any other cycle. */
function Cancellation({ cycle }: { cycle: CycleSummary }) {
  const { cancelledAt, cancelNote, timezone } = cycle;
  if (cancelledAt === undefined) return null;
  return (
    <p className="m-0 break-words text-sm text-muted-foreground">
      Cancelled on {day(cancelledAt, timezone)}
      {cancelNote ? `: ${cancelNote}` : ""}
    </p>
  );
}

function CycleRow({ cycle, onOpen, compared, onToggleCompare }: { cycle: HistoryRow; onOpen: () => void; compared: boolean; onToggleCompare: () => void }) {
  const { label, tone } = STATUSES[cycle.status];
  const { execution } = cycle;
  return (
    <Card className="flex flex-wrap items-center justify-between gap-4 p-4">
      <div className="grid min-w-0 gap-1">
        <p className="m-0 flex flex-wrap items-center gap-2 text-base font-semibold">
          Cycle #{cycle.number}
          <StatusBadge tone={tone} label={label} />
        </p>
        <p className="m-0 text-sm text-muted-foreground">
          {period(cycle)} · {plural(cycle.cycleDurationDays, "day")} · {cycle.observationDays}-day observation
        </p>
        <p className="m-0 text-sm text-muted-foreground">
          {cycle.plan ? `${plural(cycle.plan.decisions, "decision")} · ${execution.published} of ${execution.planned} published` : "No approved plan"}
          {execution.late > 0 ? ` · ${execution.late} late` : ""}
          {execution.unmet > 0 ? ` · ${execution.unmet} unmet` : ""}
        </p>
        <Cancellation cycle={cycle} />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {/* A cycle that never ran is not compared; a cancelled one stays in the history only. */}
        {cycle.status === "active" || cycle.status === "closed" ? (
          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            <Checkbox checked={compared} onCheckedChange={onToggleCompare} aria-label={`Compare Cycle #${cycle.number}`} />
            Compare
          </label>
        ) : null}
        <Button variant="outline" size="sm" onClick={onOpen}>
          Execution
        </Button>
      </div>
    </Card>
  );
}

const STEPS = ["Planned", "Created", "Published", "Late", "Unmet"] as const;
const stepValue = (funnel: Funnel, step: (typeof STEPS)[number]) =>
  ({ Planned: funnel.planned, Created: funnel.created, Published: funnel.published, Late: funnel.late, Unmet: funnel.unmet.total })[step];

function FunnelSteps({ funnel }: { funnel: Funnel }) {
  return (
    <dl className="m-0 grid grid-cols-5 gap-2 text-center">
      {STEPS.map((step) => (
        <div key={step} data-step={step} className="grid min-w-0 gap-0.5 rounded-lg bg-muted/50 px-2 py-2">
          <dt className="text-xs text-muted-foreground">{step}</dt>
          <dd className="m-0 text-lg font-semibold tabular-nums">{stepValue(funnel, step)}</dd>
        </div>
      ))}
    </dl>
  );
}

function CycleDetailView({ instanceId, cycleId }: { instanceId: string; cycleId: string }) {
  const view = useQuery(api.strategic_cycle_history.detail, { cycleId: cycleId as Id<"strategicCycles"> }) as CycleDetail | null | undefined;
  if (view === undefined) return <p className="m-6 text-sm text-muted-foreground">Loading…</p>;
  if (view === null) return <p className="m-6 text-sm text-muted-foreground">This Strategic Cycle is not available.</p>;
  const { label, tone } = STATUSES[view.cycle.status];
  return (
    <div className="grid min-w-0 gap-5 p-6">
      <div className="grid gap-2">
        <SheetTitle className="flex flex-wrap items-center gap-2">
          Cycle #{view.cycle.number}
          <StatusBadge tone={tone} label={label} />
        </SheetTitle>
        <p className="m-0 text-sm text-muted-foreground">{period(view.cycle)}</p>
        <Cancellation cycle={view.cycle} />
        {view.plan ? (
          <Link href={projectPagePath(instanceId, `content-plans#plan-${view.plan._id}`)} className={`${linkClass} text-sm`}>
            Content Plan of Cycle #{view.cycle.number}
          </Link>
        ) : (
          <p className="m-0 text-sm text-muted-foreground">This cycle has no approved Content Plan: nothing was planned or executed.</p>
        )}
      </div>
      {view.plan ? (
        <>
          <section aria-label="Execution" className="grid gap-2">
            <h3 className="m-0 text-sm font-semibold">Execution</h3>
            <FunnelSteps funnel={view.totals} />
          </section>
          <PerformanceSection cycleId={cycleId} />
          <EvaluationPanel instanceId={instanceId} evaluation={view.evaluation} />
          {view.decisions.map((decision) => (
            <section key={decision.id} data-decision={decision.id} aria-label={decision.statement} className="grid gap-3 border-t border-border pt-4">
              <div className="grid gap-1">
                <StatusBadge tone={decisionTone(decision.kind)} label={decisionKindLabel(decision.kind)} className="w-fit" />
                <p className="m-0 text-sm font-semibold break-words">{decision.statement}</p>
              </div>
              <FunnelSteps funnel={decision.funnel} />
              {decision.assessment ? <AssessmentLine assessment={decision.assessment} /> : null}
              <ul className="m-0 grid list-none gap-2 p-0">
                {decision.contents.map((content) => (
                  <ContentLine key={content._id} instanceId={instanceId} content={content} />
                ))}
              </ul>
            </section>
          ))}
        </>
      ) : null}
    </div>
  );
}

const STATES: Record<ContentRow["state"], { label: string; tone: StatusTone }> = {
  published: { label: "Published", tone: "active" },
  late: { label: "Late", tone: "warning" },
  pending: { label: "To come", tone: "info" },
  unmet: { label: "Unmet", tone: "error" },
};

function ContentLine({ instanceId, content }: { instanceId: string; content: ContentRow }) {
  const { label, tone } = STATES[content.state];
  return (
    <li data-content={content._id} className="grid min-w-0 gap-1 text-sm">
      <p className="m-0 flex flex-wrap items-center gap-2">
        {content.missionId ? (
          <Link href={projectPagePath(instanceId, `missions/${content.missionId}`)} className={linkClass}>
            {content.title}
          </Link>
        ) : (
          <span className="break-words">{content.title}</span>
        )}
        <StatusBadge tone={tone} label={label} />
      </p>
      {content.unmet ? <p className="m-0 text-muted-foreground">{content.unmet.message}</p> : null}
      {content.publications.map((publication) => (
        <p key={publication._id} className="m-0 text-muted-foreground">
          {publication.target} · {publication.status}
          {publication.late ? " · Late publication" : ""}
        </p>
      ))}
    </li>
  );
}
