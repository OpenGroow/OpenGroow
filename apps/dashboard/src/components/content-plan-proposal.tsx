"use client";

import { useState, type ReactNode } from "react";
import { BookOpen, CalendarDays, ChevronDown, ChevronUp, FileText, Film, Link2, Send, Sparkles } from "lucide-react";
import { PlatformLogo } from "@/src/components/platform-logo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { StatusBadge } from "@/components/opengroow/status-badge";
import { CancelContent } from "@/src/components/content-plan-cancel";
import { ContentEditor } from "@/src/components/content-plan-edit";
import { ContentProduction } from "@/src/components/content-plan-start";
import { formatDay, intentLabel, type PlannedContentView } from "@/src/components/content-plan-types";

// One Planned Content of a Content Plan, draft or decided, as a nested card (ADR-086).

function Detail({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return (
    <div className="flex items-start gap-2">
      <dt className="flex w-40 shrink-0 items-center gap-2 text-muted-foreground [&_svg]:size-4">
        {icon}
        {label}
      </dt>
      <dd className="m-0 min-w-0 break-words">{children}</dd>
    </div>
  );
}

/** A full-width collapsible row: one-line preview of the brief when collapsed, the whole text when expanded. */
function ProductionBrief({ brief }: { brief: string }) {
  const [open, setOpen] = useState(false);
  const Chevron = open ? ChevronUp : ChevronDown;
  return (
    <div className="grid min-w-0 gap-2">
      <Button type="button" variant="outline" aria-expanded={open} className="w-full min-w-0 justify-start gap-2 overflow-hidden" onClick={() => setOpen(!open)}>
        <Chevron aria-hidden="true" />
        <FileText aria-hidden="true" />
        <span>Production brief</span>
        {open ? null : <span className="ml-auto min-w-0 flex-1 truncate text-right font-normal text-muted-foreground">{brief}</span>}
      </Button>
      {open ? (
        <p aria-label="Full production brief" className="m-0 whitespace-pre-wrap text-sm text-muted-foreground">
          {brief}
        </p>
      ) : null}
    </div>
  );
}

export function PlannedContentCard({ content, period, readOnly = false }: { content: PlannedContentView; period: { periodStart: string; periodEnd: string }; readOnly?: boolean }) {
  const removed = content.status === "rejected";
  const cancelled = content.status === "cancelled";
  const cancellable = content.status === "approved" && !content.production;
  return (
    <li data-content={content._id} className="min-w-0">
      <Card className={`grid min-w-0 gap-4 p-4 sm:p-5${removed || cancelled ? " opacity-60" : ""}`}>
        <div className="flex items-start gap-3">
          <div aria-hidden="true" className="flex size-11 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Film className="size-5" />
          </div>
          <div className="grid min-w-0 gap-2">
            <h3 className="m-0 break-words text-lg font-semibold">{content.title}</h3>
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <CalendarDays aria-hidden="true" className="size-4" />
                <span title={content.timezone}>
                  {formatDay(content.plannedAt)} · {content.plannedTime}
                </span>
              </span>
              <StatusBadge tone={content.intent === "explore" ? "info" : "neutral"} label={intentLabel(content.intent)} />
              <Badge variant="tag" size="xs">
                <Film aria-hidden="true" />
                {content.contentType}
              </Badge>
              {removed ? <StatusBadge tone="neutral" label="Removed" /> : null}
              {cancelled ? <StatusBadge tone="neutral" label="Cancelled" /> : null}
            </div>
          </div>
        </div>
        <div className="grid min-w-0 gap-4 border-t border-border pt-4 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
          <dl className="m-0 grid min-w-0 content-start gap-2 text-sm">
            <Detail icon={<BookOpen aria-hidden="true" />} label="Recipe">
              {content.recipe?.name ?? "Deleted"}
            </Detail>
            {content.source ? (
              <Detail icon={<Link2 aria-hidden="true" />} label="Source">
                {content.source.label}
              </Detail>
            ) : null}
            <Detail icon={<Send aria-hidden="true" />} label="Publish targets">
              <ul aria-label="Publish targets" className="m-0 flex list-none flex-wrap gap-2 p-0">
                {content.publishTargets.map((target) => (
                  <li key={target.target} data-target={target.target} className="flex flex-wrap items-center gap-2">
                    <Badge variant="tag" size="xs" className="gap-1.5">
                      {target.service ? <PlatformLogo service={target.service} adapter={target.adapter} className="size-4" /> : null}
                      {target.label ?? target.target}
                    </Badge>
                    {target.uncertain ? (
                      <StatusBadge tone="warning" label="Compatibility uncertain" />
                    ) : target.unsupported ? (
                      <StatusBadge tone="error" label="Not supported" />
                    ) : target.unavailable ? (
                      <StatusBadge tone="neutral" label="No longer available" />
                    ) : null}
                    {target.reason ? <span className="text-muted-foreground">{target.reason}</span> : null}
                  </li>
                ))}
              </ul>
            </Detail>
          </dl>
          <div aria-hidden="true" className="hidden w-px bg-border md:block" />
          <div className="grid min-w-0 content-start gap-1 break-words border-t border-border pt-4 md:border-t-0 md:pt-0">
            <p className="m-0 flex items-center gap-2 text-sm font-semibold">
              <Sparkles aria-hidden="true" className="size-4 text-primary" />
              Why this content?
            </p>
            <p className="m-0 text-sm text-muted-foreground">{content.rationale}</p>
          </div>
        </div>
        <ProductionBrief brief={content.brief} />
        {removed || readOnly ? null : <ContentEditor content={content} period={period} />}
        {content.status === "approved" ? <ContentProduction content={content} /> : null}
        {cancellable ? <CancelContent contentId={content._id} title={content.title} /> : null}
      </Card>
    </li>
  );
}
