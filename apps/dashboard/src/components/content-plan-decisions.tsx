"use client";

import { ChevronDown, Compass } from "lucide-react";
import { StatusBadge } from "@/components/opengroow/status-badge";
import { decisionLabel, decisionTone, type DecisionView, type PlannedContentView } from "@/src/components/content-plan-types";
import { plural } from "@/src/lib/plural";

// The strategy of a Content Plan (issue #419, PRD §11): its Strategic decisions, each with what it follows and, but
// for a drop, how many of the plan's contents carry it out.


export function PlanDecisions({ decisions, contents }: { decisions: DecisionView[]; contents?: PlannedContentView[] }) {
  if (decisions.length === 0) return null;
  return (
    <section aria-label="Strategic decisions" className="min-w-0 border-t border-border pt-3">
      <details className="group min-w-0">
        <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-semibold [&::-webkit-details-marker]:hidden">
          <Compass aria-hidden="true" className="size-4 text-primary" />
          Strategic decisions
          <ChevronDown aria-hidden="true" className="ml-auto size-4 text-muted-foreground group-open:rotate-180" />
        </summary>
        <ul className="m-0 mt-2 grid list-none gap-3 p-0">
          {decisions.map((decision) => {
            const count = contents?.filter((content) => content.decisionId === decision.id && content.status !== "rejected").length;
            // Planning gives every decision but a drop a content, and a removed one is kept: none at all means they were refused (ADR-111).
            const nothingFeasible = decision.kind !== "drop" && contents !== undefined && !contents.some((content) => content.decisionId === decision.id);
            return (
              <li key={decision.id} data-decision={decision.id} className="grid min-w-0 gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge tone={decisionTone(decision.kind)} label={decisionLabel(decision)} />
                  <span className="min-w-0 break-words text-sm font-medium">{decision.statement}</span>
                </div>
                <p className="m-0 break-words text-sm text-muted-foreground">{decision.rationale}</p>
                <p className="m-0 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                  {decision.follows.length > 0 ? <span>Follows {plural(decision.follows.length, "earlier decision")}</span> : null}
                  {nothingFeasible ? <span className="text-status-warning">No feasible content</span>
                    : decision.kind !== "drop" && count !== undefined ? <span className="tabular-nums">{plural(count, "content")}</span> : null}
                </p>
              </li>
            );
          })}
        </ul>
      </details>
    </section>
  );
}
