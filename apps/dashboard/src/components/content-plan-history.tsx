"use client";

import { useState } from "react";
import { Ban, CalendarDays, Check, ChevronDown, ChevronRight, CircleAlert, FileText, RefreshCw, X } from "lucide-react";
import { useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { PlanContents } from "@/src/components/content-plan-contents";
import { PlanDecisions } from "@/src/components/content-plan-decisions";
import { periodLabel, type PlanHistoryView, type PlannedContentView } from "@/src/components/content-plan-types";
import { WorkspaceMarkdown } from "@/src/components/workspace-markdown";

// One decided Content Plan (approved, rejected, cancelled or superseded) of the History: a row that opens onto its rationale and its Planned
// Contents, never edited (ADR-086, immutable once approved: ADR-108), with its Unmet targets. The contents are fetched only once the row is opened.

const STATUS_LABELS = { approved: "Approved", rejected: "Rejected", cancelled: "Cancelled", superseded: "Superseded" } as const;
const STATUS_ICONS = { approved: Check, rejected: X, cancelled: Ban, superseded: RefreshCw } as const;

const formatTimestamp = (timestamp: number) => new Date(timestamp).toLocaleDateString("en-US", { dateStyle: "medium" });

/** The Unmet targets of an approved plan, each with why it was not published (ADR-108, issue #421); nothing when none. */
function UnmetTargets({ contents }: { contents: PlannedContentView[] }) {
  const unmet = contents.filter((content) => content.unmet);
  if (unmet.length === 0) return null;
  return (
    <section aria-label="Unmet targets" className="grid min-w-0 gap-2">
      <h3 className="m-0 flex items-center gap-2 text-sm font-semibold">
        <CircleAlert aria-hidden="true" className="size-4 text-status-warning" />
        Unmet targets
      </h3>
      <ul className="m-0 grid list-none gap-1 p-0 text-sm">
        {unmet.map((content) => (
          <li key={content._id} className="break-words">
            <span className="font-medium">{content.title}</span>
            <span className="text-muted-foreground">: {content.unmet!.message}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function HistoryPlan({ plan }: { plan: PlanHistoryView }) {
  const [open, setOpen] = useState(false);
  const StatusIcon = STATUS_ICONS[plan.status];
  const contents = useQuery(api.content_plan_review.planDetail, open ? { planId: plan._id as Id<"contentPlans"> } : "skip") as PlannedContentView[] | null | undefined;
  return (
    <Card className="min-w-0 gap-0 p-0">
      <button
        type="button"
        aria-expanded={open}
        aria-label={`${periodLabel(plan)}, ${STATUS_LABELS[plan.status].toLowerCase()}`}
        className="flex w-full flex-wrap items-center gap-x-4 gap-y-2 rounded-xl px-5 py-4 text-left hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring"
        onClick={() => setOpen(!open)}
      >
        <CalendarDays aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
        <span className="text-base font-semibold">{periodLabel(plan)}</span>
        <Badge variant="tag">
          <StatusIcon aria-hidden="true" />
          {STATUS_LABELS[plan.status]}
        </Badge>
        <span className="text-sm text-muted-foreground">
          Planned {formatTimestamp(plan.createdAt)} · {plan.counts.total} {plan.counts.total === 1 ? "content" : "contents"}
        </span>
        <ChevronRight aria-hidden="true" className={`ml-auto size-4 text-muted-foreground transition-transform${open ? " rotate-90" : ""}`} />
      </button>
      {open ? (
        <div className="grid min-w-0 gap-4 border-t border-border p-5">
          <section aria-label="Rationale" className="min-w-0 break-words">
            <details className="group min-w-0">
              <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-semibold [&::-webkit-details-marker]:hidden">
                <FileText aria-hidden="true" className="size-4 text-primary" />
                Strategic rationale
                <ChevronDown aria-hidden="true" className="ml-auto size-4 text-muted-foreground group-open:rotate-180" />
              </summary>
              <div className="mt-2 min-w-0">
                <WorkspaceMarkdown content={plan.rationale} />
              </div>
            </details>
          </section>
          <PlanDecisions decisions={plan.decisions} contents={contents ?? undefined} />
          <UnmetTargets contents={contents ?? []} />
          {contents === undefined ? (
            <p className="m-0 text-sm text-muted-foreground">Loading…</p>
          ) : contents === null ? null : (
            <PlanContents contents={contents} plan={plan} readOnly />
          )}
        </div>
      ) : null}
    </Card>
  );
}
