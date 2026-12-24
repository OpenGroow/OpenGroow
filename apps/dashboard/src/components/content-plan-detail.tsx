"use client";

import { useState, type ReactNode } from "react";
import { BookOpen, CalendarDays, CircleCheck, Compass, EllipsisVertical, FileText, Link2, Pencil, Send, Sparkles, Trash2, X } from "lucide-react";
import { useMutation } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SheetTitle } from "@/components/ui/sheet";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { StatusBadge } from "@/components/opengroow/status-badge";
import { ContentEditForm } from "@/src/components/content-plan-edit";
import { ContentProduction } from "@/src/components/content-plan-start";
import { decisionLabel, decisionTone, feasibilityOf, formatDay, whenLabel, type PlanCycle, type PlannedContentView } from "@/src/components/content-plan-types";
import { contentTypeStyle } from "@/src/components/content-type-style";
import { PlatformLogo } from "@/src/components/platform-logo";
import { extractConvexErrorMessage } from "@/src/lib/convex-error";

// One Planned Content of a Content Plan in full (ADR-086), as the body of the content sheet: what is produced, where it is published, why, and its brief.
// A draft proposal is edited or removed from its actions menu; an approved one shows its production (ADR-100) and, when it
// is an Unmet target, why. An approved plan is immutable (ADR-108): no content is edited, removed or cancelled alone.

function Section({ icon, title, children }: { icon?: ReactNode; title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="grid min-w-0 gap-1.5 border-t border-border pt-4">
      <h4 className="m-0 flex items-center gap-2 text-sm font-semibold [&_svg]:size-4 [&_svg]:text-primary">
        {icon}
        {title}
      </h4>
      {children}
    </section>
  );
}

function Fact({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1">
      <dt className="flex items-center gap-2 text-xs font-medium tracking-wide text-muted-foreground uppercase [&_svg]:size-3.5">
        {icon}
        {label}
      </dt>
      <dd className="m-0 min-w-0 break-words text-sm">{children}</dd>
    </div>
  );
}

export function ContentDetail({
  content,
  plan,
  readOnly = false,
  onClose,
}: {
  content: PlannedContentView;
  plan: PlanCycle;
  readOnly?: boolean;
  /** Closes the sheet; offered in the content's menu. */
  onClose: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = useMutation(api.content_plan_edit.remove);
  const removed = content.status === "rejected";
  const cancelled = content.status === "cancelled";
  const decision = plan.decisions.find((entry) => entry.id === content.decisionId);
  const editable = !readOnly && !removed && content.status === "proposed";
  const style = contentTypeStyle(content.contentType);
  const TypeIcon = style.icon;
  const feasibility = feasibilityOf(content);

  const removeContent = async () => {
    setError(null);
    try {
      await remove({ contentId: content._id as Id<"plannedContents"> });
    } catch (caught) {
      setError(extractConvexErrorMessage(caught, "The change was refused."));
    }
  };

  return (
    <div aria-label={`Content: ${content.title}`} data-detail={content._id} className={`grid min-w-0 content-start gap-4 p-5 sm:p-6${removed || cancelled ? " opacity-70" : ""}`}>
      <div className="flex items-center gap-2">
        <span aria-hidden="true" className={`flex size-8 items-center justify-center rounded-md ${style.tile}`}>
          <TypeIcon className="size-4" />
        </span>
        <span className={`text-sm font-medium ${style.text}`}>{style.label}</span>
        {!editing ? (
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="outline" size="icon-sm" aria-label="Content actions" className="ml-auto" />}>
              <EllipsisVertical />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {editable ? (
                <>
                  <DropdownMenuItem onClick={() => setEditing(true)}>
                    <Pencil />
                    Edit
                  </DropdownMenuItem>
                  <DropdownMenuItem className="text-status-error" onClick={() => void removeContent()}>
                    <Trash2 />
                    Remove
                  </DropdownMenuItem>
                </>
              ) : null}
              <DropdownMenuItem onClick={onClose}>
                <X />
                Close
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
      <div className="grid gap-2">
        <SheetTitle className="break-words">{content.title}</SheetTitle>
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          {decision ? <StatusBadge tone={decisionTone(decision.kind)} label={decisionLabel(decision)} /> : null}
          <span className="inline-flex items-center gap-1.5" title={content.timezone}>
            <CalendarDays aria-hidden="true" className="size-4" />
            {whenLabel(content)}
          </span>
          {removed ? <StatusBadge tone="neutral" label="Removed" /> : null}
          {cancelled ? <StatusBadge tone="neutral" label="Cancelled" /> : null}
          {content.unmet ? <StatusBadge tone="warning" label="Unmet" /> : null}
        </div>
        {content.unmet ? <p className="m-0 text-sm text-muted-foreground">{content.unmet.message}</p> : null}
        {content.editRefusal ? (
          <p className="m-0 break-words rounded-md border border-status-warning/40 bg-status-warning/10 px-3 py-2 text-sm">
            Your edit was refused and the previous version was restored: {content.editRefusal}
          </p>
        ) : null}
      </div>
      {error ? <p role="alert" className="m-0 text-sm text-destructive">{error}</p> : null}
      {editing ? (
        <ContentEditForm content={content} durationDays={plan.cycle?.durationDays ?? content.cycleDay} onClose={() => setEditing(false)} />
      ) : (
        <>
          <dl className="m-0 grid min-w-0 gap-3 border-t border-border pt-4">
            <Fact icon={<BookOpen aria-hidden="true" />} label="Recipe">
              {content.recipe?.name ?? "Deleted"}
            </Fact>
            <Fact icon={<Send aria-hidden="true" />} label="Publish targets">
              <ul aria-label="Publish targets" className="m-0 grid list-none gap-1.5 p-0">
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
            </Fact>
            {content.source ? (
              <Fact icon={<Link2 aria-hidden="true" />} label="Source">
                {content.source.label}
              </Fact>
            ) : null}
          </dl>
          {feasibility ? (
            <Section icon={<CircleCheck aria-hidden="true" />} title="Feasibility">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge tone={feasibility.tone} label={feasibility.label} />
              </div>
              {feasibility.text ? <p className="m-0 break-words text-sm text-muted-foreground">{feasibility.text}</p> : null}
            </Section>
          ) : null}
          {decision ? (
            <Section icon={<Compass aria-hidden="true" />} title="Strategic decision">
              <p className="m-0 break-words text-sm text-muted-foreground">{decision.statement}</p>
            </Section>
          ) : null}
          <Section icon={<Sparkles aria-hidden="true" />} title="Why this content?">
            <p className="m-0 break-words text-sm text-muted-foreground">{content.rationale}</p>
          </Section>
          <Section icon={<FileText aria-hidden="true" />} title="Production brief">
            <p aria-label="Full production brief" className="m-0 whitespace-pre-wrap break-words text-sm text-muted-foreground">
              {content.brief}
            </p>
          </Section>
        </>
      )}
      {content.status === "approved" ? <ContentProduction content={content} /> : null}
    </div>
  );
}
