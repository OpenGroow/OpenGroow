"use client";

import { useState } from "react";
import { Check, ChevronDown, EllipsisVertical, RefreshCw, Sparkles, X } from "lucide-react";
import { useMutation } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { StatusBadge } from "@/components/opengroow/status-badge";
import { PlanContents } from "@/src/components/content-plan-contents";
import { periodLabel, planTitle, type DraftPlanView } from "@/src/components/content-plan-types";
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
  const { explore, exploit } = draft.distribution;
  const byFormat = [...draft.quantities].sort((a, b) => a.contentType.localeCompare(b.contentType));
  return (
    <div className="grid min-w-0 gap-4">
      <Card aria-label="Plan summary" className="sticky top-0 z-10 gap-3 px-5 py-4">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h3 className="m-0 text-lg font-semibold" title={`${periodLabel(draft)}: its days are dated when the plan is approved`}>{planTitle(draft)}</h3>
          <StatusBadge tone="info" label="Draft" />
          <PlanDecision planId={draft._id} stale={draft.stale !== null} />
        </div>
        {draft.stale !== null ? <StaleDraft planId={draft._id} cycleNumber={draft.cycle?.number} reason={draft.stale} /> : null}
        <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
          <Figure name="contents" value={kept.length} label={plural(kept.length, "Content")} tone="text-foreground" />
          <Figure name="explore" value={explore} label="Explore" tone="text-tone-blue" />
          <Figure name="exploit" value={exploit} label="Exploit" tone="text-status-success" />
        </div>
        {kept.length > 0 ? (
          <div role="img" aria-label={`${explore} explore, ${exploit} exploit`} className="flex h-1.5 overflow-hidden rounded-full bg-muted">
            <span className="bg-tone-blue" style={{ width: `${(explore / kept.length) * 100}%` }} />
            <span className="bg-status-success" style={{ width: `${(exploit / kept.length) * 100}%` }} />
          </div>
        ) : null}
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
      <section aria-label="Planned contents" className="grid min-w-0 gap-3">
        <h3 className="m-0 text-lg font-semibold">
          Planned contents <span className="text-sm font-normal text-muted-foreground tabular-nums">{kept.length}</span>
        </h3>
        <PlanContents contents={draft.contents} plan={draft} />
      </section>
    </div>
  );
}

/** Approve the whole plan (its cycle starts at the next local midnight), or reject it from the menu; a refusal is shown as is. */
function PlanDecision({ planId, stale }: { planId: string; stale: boolean }) {
  const approve = useMutation(api.content_plan_decision.approve);
  const reject = useMutation(api.content_plan_decision.reject);
  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  async function decide(action: typeof approve): Promise<void> {
    setPending(true);
    setRefusal(null);
    try {
      const result = await action({ planId: planId as Id<"contentPlans"> });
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
        <Button type="button" disabled={pending || stale} onClick={() => void decide(approve)}>
          <Check aria-hidden="true" />
          Approve plan
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label="Plan actions" disabled={pending} />}>
            <EllipsisVertical />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem className="text-status-error" onClick={() => void decide(reject)}>
              <X />
              Reject plan
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {refusal ? (
        <p role="alert" className="m-0 w-full text-sm text-destructive">
          {refusal}
        </p>
      ) : null}
    </>
  );
}

/**
 * A draft planned under a configuration that changed since (issue #418): it cannot be approved, the reason says why,
 * and Regenerate (after confirmation) supersedes it and plans the cycle again with the current configuration.
 */
function StaleDraft({ planId, cycleNumber, reason }: { planId: string; cycleNumber?: number; reason: string }) {
  const regenerate = useMutation(api.strategic_cycles.regenerate);
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  async function confirm(): Promise<void> {
    setPending(true);
    setRefusal(null);
    try {
      await regenerate({ planId: planId as Id<"contentPlans"> });
      setConfirming(false);
    } catch (error) {
      setRefusal(extractConvexErrorMessage(error, "The draft could not be regenerated."));
    } finally {
      setPending(false);
    }
  }

  return (
    <section aria-label="Stale draft" className="grid gap-2 rounded-md border border-status-warning/40 bg-status-warning/10 px-3 py-2 text-sm">
      <p className="m-0">{reason}</p>
      <div>
        <Button type="button" variant="outline" size="sm" onClick={() => setConfirming(true)}>
          <RefreshCw aria-hidden="true" />
          Regenerate draft
        </Button>
      </div>
      <Dialog open={confirming} onOpenChange={(open) => !open && !pending && setConfirming(false)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Regenerate the draft{cycleNumber !== undefined ? ` of Cycle #${cycleNumber}` : ""}?</DialogTitle>
            <DialogDescription>This draft is replaced: Content Planning plans the cycle again with the current configuration. Your edits to this draft are lost.</DialogDescription>
          </DialogHeader>
          {refusal ? (
            <p role="alert" className="m-0 text-sm text-destructive">
              {refusal}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={pending} onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button type="button" disabled={pending} onClick={() => void confirm()}>
              Regenerate
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
