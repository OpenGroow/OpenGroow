"use client";

import { Compass } from "lucide-react";
import { StatusBadge } from "@/components/opengroow/status-badge";
import { decisionLabel, decisionTone, type DecisionView, type PlannedContentView } from "@/src/components/content-plan-types";

// The strategy of a Content Plan (issue #419, PRD §11): its Strategic decisions, each with what it follows and, but
// for a drop, how many of the plan's contents carry it out.

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

export function PlanDecisions({ decisions, contents }: { decisions: DecisionView[]; contents?: PlannedContentView[] }) {
  if (decisions.length === 0) return null;
  return (
    <section aria-label="Strategic decisions" className="grid min-w-0 gap-2 border-t border-border pt-3">
      <h4 className="m-0 flex items-center gap-2 text-sm font-semibold">
        <Compass aria-hidden="true" className="size-4 text-primary" />
        Strategic decisions
      </h4>
      <ul className="m-0 grid list-none gap-3 p-0">
        {decisions.map((decision) => {
          const count = contents?.filter((content) => content.decisionId === decision.id && content.status !== "rejected").length;
          return (
            <li key={decision.id} data-decision={decision.id} className="grid min-w-0 gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge tone={decisionTone(decision.kind)} label={decisionLabel(decision)} />
                <span className="min-w-0 break-words text-sm font-medium">{decision.statement}</span>
              </div>
              <p className="m-0 break-words text-sm text-muted-foreground">{decision.rationale}</p>
              <p className="m-0 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                {decision.follows.length > 0 ? <span>Follows {plural(decision.follows.length, "earlier decision")}</span> : null}
                {decision.kind !== "drop" && count !== undefined ? <span className="tabular-nums">{plural(count, "content")}</span> : null}
              </p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
