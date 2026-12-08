"use client";

import type { LoopPhaseView, PhaseActivity, PhaseReadiness } from "@opengroow/protocol/loop-view";
import { LOOP_PHASE_LABELS } from "@opengroow/protocol/marketing-loop";
import { StatusBadge, type StatusTone } from "@/components/opengroow/status-badge";
import { Card } from "@/components/ui/card";
import { CancelContent } from "@/src/components/content-plan-cancel";
import { ContentProduction } from "@/src/components/content-plan-start";
import { formatDay, type PlannedContentView } from "@/src/components/content-plan-types";
import { LoopItemList } from "@/src/components/loop-item";
import type { LoopOverview } from "@/src/components/marketing-loop-header";
import { SingleTypeChoice, type SingleTypeView } from "@/src/components/marketing-loop-jobs";
import { MarketingLoopOperation } from "@/src/components/marketing-loop-operation";
import { UnavailableFormats } from "@/src/components/unavailable-formats";

const READINESS: Record<PhaseReadiness, { tone: StatusTone; label: string }> = {
  ready: { tone: "active", label: "Ready" },
  incomplete: { tone: "warning", label: "Incomplete" },
  not_configured: { tone: "neutral", label: "Not configured" },
};

const ACTIVITY: Record<PhaseActivity, { tone: StatusTone; label: string }> = {
  running: { tone: "progress", label: "Running" },
  waiting: { tone: "info", label: "Waiting" },
  blocked: { tone: "error", label: "Blocked" },
};

type Props = { instanceId: string; view: LoopPhaseView; overview: LoopOverview; singleTypes: SingleTypeView[] };

export function MarketingLoopPhase({ instanceId, view, overview, singleTypes }: Props) {
  const { phase, required, readiness, activity, missing, blockers, waiting, operations } = view;
  const label = LOOP_PHASE_LABELS[phase];
  return (
    <section aria-label={label}>
      <Card className="grid gap-4 p-6">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="m-0 text-xl font-semibold">{label}</h2>
          <StatusBadge {...READINESS[readiness]} />
          {activity ? <StatusBadge {...ACTIVITY[activity]} /> : null}
          {required ? null : <span className="text-sm text-muted-foreground">Optional</span>}
        </div>
        <LoopItemList instanceId={instanceId} items={[...blockers, ...missing, ...waiting]} />
        {operations.length > 0 ? (
          <ul className="m-0 grid list-none gap-3 p-0">
            {operations.map((operation) => (
              <MarketingLoopOperation key={operation.id} instanceId={instanceId} operation={operation} />
            ))}
          </ul>
        ) : null}
        {singleTypes.filter((entry) => entry.phase === phase).map((entry) => (
          <SingleTypeChoice key={entry.type} entry={entry} />
        ))}
        {phase === "plan" ? <UnavailableFormats unavailable={overview.unavailableFormats} /> : null}
        {phase === "produce" ? <ContentsToProduce contents={overview.contents} /> : null}
      </Card>
    </section>
  );
}

function ContentsToProduce({ contents }: { contents: PlannedContentView[] }) {
  if (contents.length === 0) return null;
  return (
    <div className="grid gap-3">
      <h3 className="m-0 text-base font-semibold">Approved contents to produce</h3>
      <ul className="m-0 grid list-none gap-3 p-0">
        {contents.map((content) => (
          <li key={content._id} className="grid gap-2 rounded-lg border border-border p-4">
            <p className="m-0 text-sm font-medium">
              {content.title} · {formatDay(content.plannedAt)}
            </p>
            <ContentProduction content={content} />
            <CancelContent contentId={content._id} title={content.title} />
          </li>
        ))}
      </ul>
    </div>
  );
}
