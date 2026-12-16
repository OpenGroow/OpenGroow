"use client";

import { useState } from "react";
import { Check, ChevronDown, EllipsisVertical, RefreshCw, Sparkles, X } from "lucide-react";
import { useMutation } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { StatusBadge } from "@/components/opengroow/status-badge";
import { RegenerateDraftDialog, RejectPlanDialog } from "@/src/components/content-plan-draft-dialogs";
import { PlanContents } from "@/src/components/content-plan-contents";
import { PlanDecisions } from "@/src/components/content-plan-decisions";
import { isUnderCheck, periodLabel, planTitle, type DraftPlanView } from "@/src/components/content-plan-types";
import { contentTypeStyle } from "@/src/components/content-type-style";
import { extractConvexErrorMessage } from "@/src/lib/convex-error";
import { WorkspaceMarkdown } from "@/src/components/workspace-markdown";

/** The plan's Markdown rationale, folded to one line until it is opened; opened, it scrolls inside the summary. */
function PlanRationale({ rationale }: { rationale: string }) {
  const [open, setOpen] = useState(false);
  return (
    <section aria-label="Rationale" className="grid min-w-0 gap-1 border-t border-border pt-3">
      <Button type="button" variant="ghost" size="sm" aria-expanded={open} className="w-full justify-start px-0" onClick={() => setOpen(!open)}>
        <Sparkles aria-hidden="true" className="text-primary" />
        Strategic rationale
        <ChevronDown aria-hidden="true" className={`ml-auto${open ? " rotate-180" : ""}`} />
      </Button>
      {open ? (
        <div className="max-h-64 min-w-0 overflow-y-auto break-words text-sm">
          <WorkspaceMarkdown content={rationale} />
        </div>
      ) : (
        <div data-clamped="true" className="line-clamp-1 min-w-0 break-words text-sm text-muted-foreground [&_*]:m-0 [&_*]:inline [&_*]:text-sm [&_*]:font-normal">
          <WorkspaceMarkdown content={rationale} />
        </div>
      )}
    </section>
  );
}

const plural = (count: number, word: string) => `${word}${count === 1 ? "" : "s"}`;

/** "27 Contents", the figure in its colour. */
function Figure({ name, value, label, tone }: { name: string; value: number; label: string; tone: string }) {
  return (
    <span data-count={name} className="inline-flex items-baseline gap-1.5">
      <span className={`text-2xl leading-none font-semibold tabular-nums ${tone}`}>{value}</span>
      <span className="text-sm text-muted-foreground">{label}</span>
    </span>
  );
}

export function DraftPlan({ draft }: { draft: DraftPlanView }) {
  const kept = draft.contents.filter((content) => content.status !== "rejected");
  const byFormat = [...draft.quantities].sort((a, b) => a.contentType.localeCompare(b.contentType));
  return (
    <div className="grid min-w-0 gap-4">
      <Card aria-label="Plan summary" className="sticky top-0 z-10 gap-3 px-5 py-4">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h3 className="m-0 text-lg font-semibold" title={`${periodLabel(draft)}: its days are dated when the plan is approved`}>{planTitle(draft)}</h3>
          <StatusBadge tone="info" label="Draft" />
          <PlanDecision planId={draft._id} cycleNumber={draft.cycle?.number} stale={draft.stale !== null} checking={kept.some(isUnderCheck)} />
        </div>
        {draft.stale !== null ? <StaleDraft planId={draft._id} cycleNumber={draft.cycle?.number} reason={draft.stale} /> : null}
        <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
          <Figure name="contents" value={kept.length} label={plural(kept.length, "Content")} tone="text-foreground" />
          <Figure name="decisions" value={draft.decisions.length} label={plural(draft.decisions.length, "Decision")} tone="text-foreground" />
        </div>
        {byFormat.length > 0 ? (
          <ul aria-label="Contents by format" className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-sm">
            {byFormat.map(({ contentType: format, count }) => {
              const style = contentTypeStyle(format);
              const TypeIcon = style.icon;
              return (
                <li key={format} className={`inline-flex items-center gap-1.5 ${style.text}`}>
                  <TypeIcon aria-hidden="true" className="size-4" />
                  <span className="tabular-nums">{count}</span> {plural(count, style.label)}
                </li>
              );
            })}
          </ul>
        ) : null}
        <PlanRationale rationale={draft.rationale} />
      </Card>
      {/* Outside the sticky summary: long decisions would cover the contents scrolling under it. */}
      <PlanDecisions decisions={draft.decisions} contents={draft.contents} />
      <section aria-label="Planned contents" className="grid min-w-0 gap-3">
        <h3 className="m-0 text-lg font-semibold">
          Planned contents <span className="text-sm font-normal text-muted-foreground tabular-nums">{kept.length}</span>
        </h3>
        <PlanContents contents={draft.contents} plan={draft} />
      </section>
    </div>
  );
}

/** Approve the whole plan (its cycle starts at the next local midnight); Reject and Regenerate are in the menu, each with an optional note. */
function PlanDecision({ planId, cycleNumber, stale, checking }: { planId: string; cycleNumber?: number; stale: boolean; checking: boolean }) {
  const approve = useMutation(api.content_plan_decision.approve);
  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"reject" | "regenerate" | null>(null);

  async function decide(): Promise<void> {
    setPending(true);
    setRefusal(null);
    try {
      const result = await approve({ planId: planId as Id<"contentPlans"> });
      if (!result.ok) setRefusal(result.message);
    } catch (error) {
      setRefusal(extractConvexErrorMessage(error, "The decision could not be saved."));
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <div className="ml-auto flex items-center gap-1">
        <Button type="button" disabled={pending || stale || checking} onClick={() => void decide()}>
          <Check aria-hidden="true" />
          Approve plan
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label="Plan actions" disabled={pending} />}>
            <EllipsisVertical />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={() => setDialog("regenerate")}>
              <RefreshCw />
              Regenerate draft
            </DropdownMenuItem>
            <DropdownMenuItem className="text-status-error" onClick={() => setDialog("reject")}>
              <X />
              Reject plan
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {checking ? <p className="m-0 w-full text-sm text-muted-foreground">An edited content is being checked: the plan can be approved once it is done.</p> : null}
      {refusal ? (
        <p role="alert" className="m-0 w-full text-sm text-destructive">
          {refusal}
        </p>
      ) : null}
      {dialog === "reject" ? <RejectPlanDialog planId={planId} cycleNumber={cycleNumber} onClose={() => setDialog(null)} /> : null}
      {dialog === "regenerate" ? <RegenerateDraftDialog planId={planId} cycleNumber={cycleNumber} onClose={() => setDialog(null)} /> : null}
    </>
  );
}

/**
 * A draft planned under a configuration that changed since (issue #418): it cannot be approved, the reason says why,
 * and Regenerate (after confirmation) supersedes it and plans the cycle again with the current configuration.
 */
function StaleDraft({ planId, cycleNumber, reason }: { planId: string; cycleNumber?: number; reason: string }) {
  const [confirming, setConfirming] = useState(false);
  return (
    <section aria-label="Stale draft" className="grid gap-2 rounded-md border border-status-warning/40 bg-status-warning/10 px-3 py-2 text-sm">
      <p className="m-0">{reason}</p>
      <div>
        <Button type="button" variant="outline" size="sm" onClick={() => setConfirming(true)}>
          <RefreshCw aria-hidden="true" />
          Regenerate draft
        </Button>
      </div>
      {confirming ? <RegenerateDraftDialog planId={planId} cycleNumber={cycleNumber} onClose={() => setConfirming(false)} /> : null}
    </section>
  );
}
