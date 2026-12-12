"use client";

import Link from "next/link";
import { useQuery } from "convex/react";
import { Compass } from "lucide-react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { projectPagePath } from "@/src/lib/project-paths";
import { decisionLabel } from "@/src/components/content-plan-types";

// Where a cycle Mission comes from in the strategy (ADR-108, issue #420): its Strategic Cycle, the Content Plan, the
// Planned Content it produces and the decision that content carries out. A Mission started outside a cycle says so.
// The cycle opens its detail in The Engine's Strategic Cycles tab; the plan, the content and the decision open the plan on the Content Plans page.

const linkClass = "break-words text-primary underline-offset-4 hover:underline";

export function MissionStrategy({ instanceId, missionId, inCycle }: { instanceId: string; missionId: string; inCycle: boolean }) {
  const strategy = useQuery(api.mission_strategic_context.forMission, inCycle ? { missionId: missionId as Id<"missions"> } : "skip");
  if (!inCycle) {
    return (
      <p aria-label="Outside cycles" className="m-0 text-xs text-muted-foreground">
        Started outside a Strategic Cycle: it belongs to no cycle plan and is not part of a cycle's results.
      </p>
    );
  }
  if (!strategy) return null;
  const cycle = `Cycle #${strategy.cycle.number}`;
  const planHref = projectPagePath(instanceId, `content-plans#plan-${strategy.planId}`);
  const rows: [string, string, string][] = [
    ["Strategic Cycle", cycle, projectPagePath(instanceId, `marketing-loop?tab=cycles&cycle=${strategy.cycle._id}`)],
    ["Content Plan", `Content Plan of ${cycle}`, planHref],
    ["Planned Content", strategy.content.title, planHref],
    ["Decision", `${decisionLabel(strategy.decision)}: ${strategy.decision.statement}`, planHref],
  ];
  return (
    <section aria-label="Strategy" className="grid min-w-0 gap-2 border-t border-border pt-3">
      <h3 className="m-0 flex items-center gap-2 text-sm font-semibold">
        <Compass aria-hidden="true" className="size-4 text-primary" />
        Strategy
      </h3>
      <dl className="m-0 grid gap-2 text-sm">
        {rows.map(([label, text, href]) => (
          <div key={label} className="grid min-w-0 gap-x-3 sm:grid-cols-[10rem_minmax(0,1fr)]">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="m-0 min-w-0">
              <Link href={href} className={linkClass}>{text}</Link>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
