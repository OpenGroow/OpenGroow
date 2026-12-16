"use client";

import { useMemo, useState } from "react";
import { CalendarDays, List } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { StatusBadge } from "@/components/opengroow/status-badge";
import { ContentDetail } from "@/src/components/content-plan-detail";
import { byDay, byPublication, cycleDayColumn, cycleDayHeading, cycleDaysOf, decisionLabel, decisionTone, feasibilityOf, type PlanCycle, type PlannedContentView } from "@/src/components/content-plan-types";
import { contentTypeStyle } from "@/src/components/content-type-style";

// The Planned Contents of one Content Plan (ADR-086). The plan is read at a glance (a compact row per content,
// grouped by cycle day, or the cycle as a calendar); a content opens in full in a sheet on the right, the plan staying
// in place behind it. Cycle days are dated once the plan is approved (ADR-108).

type View = "list" | "calendar";
type Filters = { format: string; target: string; decision: string };

const ALL = "all";

function matches(content: PlannedContentView, filters: Filters): boolean {
  return (filters.format === ALL || content.contentType === filters.format)
    && (filters.decision === ALL || content.decisionId === filters.decision)
    && (filters.target === ALL || content.publishTargets.some((target) => target.target === filters.target));
}

export function PlanContents({ contents, plan, readOnly = false }: { contents: PlannedContentView[]; plan: PlanCycle; readOnly?: boolean }) {
  const [view, setView] = useState<View>("calendar");
  const [filters, setFilters] = useState<Filters>({ format: ALL, target: ALL, decision: ALL });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const ordered = useMemo(() => byPublication(contents), [contents]);
  const visible = useMemo(() => ordered.filter((content) => matches(content, filters)), [ordered, filters]);
  const days = useMemo(() => byDay(visible), [visible]);
  // The content opened in the sheet; it closes when a filter hides it.
  const selected = visible.find((content) => content._id === selectedId);

  const formats = [...new Set(ordered.map((content) => content.contentType))];
  const targets = new Map(ordered.flatMap((content) => content.publishTargets.map((target) => [target.target, target.label ?? target.target] as const)));
  const filter = (key: keyof Filters) => (event: React.ChangeEvent<HTMLSelectElement>) => setFilters((current) => ({ ...current, [key]: event.target.value }));

  return (
    <div className="grid min-w-0 gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="View" className="flex gap-1">
          <Button type="button" size="sm" variant="outline" aria-pressed={view === "calendar"} onClick={() => setView("calendar")}>
            <CalendarDays aria-hidden="true" />
            Calendar
          </Button>
          <Button type="button" size="sm" variant="outline" aria-pressed={view === "list"} onClick={() => setView("list")}>
            <List aria-hidden="true" />
            List
          </Button>
        </div>
        <div className="flex flex-wrap gap-2 sm:ml-auto">
          <NativeSelect aria-label="Format" className="w-48" value={filters.format} onChange={filter("format")}>
            <option value={ALL}>All formats</option>
            {formats.map((format) => <option key={format} value={format}>{contentTypeStyle(format).label}</option>)}
          </NativeSelect>
          <NativeSelect aria-label="Publish target" className="w-48" value={filters.target} onChange={filter("target")}>
            <option value={ALL}>All publish targets</option>
            {[...targets].map(([target, label]) => <option key={target} value={target}>{label}</option>)}
          </NativeSelect>
          <NativeSelect aria-label="Decision" className="w-48" value={filters.decision} onChange={filter("decision")}>
            <option value={ALL}>All decisions</option>
            {plan.decisions.filter((decision) => decision.kind !== "drop").map((decision) => (
              <option key={decision.id} value={decision.id}>{decisionLabel(decision)}: {decision.statement}</option>
            ))}
          </NativeSelect>
        </div>
      </div>
      {visible.length === 0 ? (
        <p className="m-0 text-sm text-muted-foreground">No content matches these filters.</p>
      ) : view === "calendar" ? (
        <PlanCalendar days={days} plan={plan} selectedId={selected?._id} onSelect={setSelectedId} />
      ) : (
        <DayList days={days} plan={plan} selectedId={selected?._id} onSelect={setSelectedId} />
      )}
      <Sheet open={selected !== undefined} onOpenChange={(open) => { if (!open) setSelectedId(null); }} modal={false}>
        {selected ? (
          <SheetContent overlay={false} showClose={false}>
            <ContentDetail key={selected._id} content={selected} plan={plan} readOnly={readOnly} onClose={() => setSelectedId(null)} />
          </SheetContent>
        ) : null}
      </Sheet>
    </div>
  );
}

/** One compact row per content, under the heading of its day. */
function DayList({ days, plan, selectedId, onSelect }: { days: Map<number, PlannedContentView[]>; plan: PlanCycle; selectedId: string | undefined; onSelect: (id: string) => void }) {
  return (
    <div className="grid min-w-0 gap-4">
      {[...days].map(([day, contents]) => (
        <section key={day} aria-label={cycleDayHeading(plan, day)} className="grid min-w-0 gap-2">
          <h4 className="m-0 text-xs font-semibold tracking-wide text-muted-foreground uppercase">{cycleDayHeading(plan, day)}</h4>
          <ul className="m-0 grid list-none gap-2 p-0">
            {contents.map((content) => (
              <ContentRow key={content._id} content={content} plan={plan} selected={content._id === selectedId} onSelect={() => onSelect(content._id)} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function ContentRow({ content, plan, selected, onSelect }: { content: PlannedContentView; plan: PlanCycle; selected: boolean; onSelect: () => void }) {
  const decision = plan.decisions.find((entry) => entry.id === content.decisionId);
  const style = contentTypeStyle(content.contentType);
  const TypeIcon = style.icon;
  const removed = content.status === "rejected";
  const cancelled = content.status === "cancelled";
  const feasibility = feasibilityOf(content);
  return (
    <li data-content={content._id} className={`min-w-0${removed || cancelled ? " opacity-60" : ""}`}>
      <Button type="button" variant="outline" aria-pressed={selected} className="h-auto w-full min-w-0 justify-start gap-3 whitespace-normal p-3 text-left" onClick={onSelect}>
        <span aria-hidden="true" className={`flex size-10 shrink-0 items-center justify-center rounded-lg ${style.tile}`}>
          <TypeIcon className="size-5" />
        </span>
        <span className="grid min-w-0 flex-1 gap-1">
          <span className="truncate text-sm font-semibold">{content.title}</span>
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs font-normal text-muted-foreground">
            <span className={`font-medium ${style.text}`}>{style.label}</span>
            <span aria-hidden="true">·</span>
            <span className="truncate">{content.recipe?.name ?? "Deleted Recipe"}</span>
            <span aria-hidden="true">·</span>
            <span title={content.timezone}>{content.plannedTime}</span>
            {decision ? <StatusBadge tone={decisionTone(decision.kind)} label={decisionLabel(decision)} /> : null}
            {feasibility ? <StatusBadge tone={feasibility.tone} label={feasibility.label} /> : null}
            {content.editRefusal ? <StatusBadge tone="warning" label="Edit refused" /> : null}
            {removed ? <StatusBadge tone="neutral" label="Removed" /> : null}
            {cancelled ? <StatusBadge tone="neutral" label="Cancelled" /> : null}
          </span>
        </span>
      </Button>
    </li>
  );
}

/** The cycle as columns of days: the cadence of the plan, each content in the colour of its format. */
function PlanCalendar({ days: contentsByDay, plan, selectedId, onSelect }: { days: Map<number, PlannedContentView[]>; plan: PlanCycle; selectedId: string | undefined; onSelect: (id: string) => void }) {
  const days = cycleDaysOf(plan);
  return (
    <div className="min-w-0 overflow-x-auto">
      <ol aria-label="Calendar" className="m-0 grid min-w-[44rem] list-none gap-2 p-0" style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}>
        {days.map((day) => {
          const { weekday, date } = cycleDayColumn(plan, day);
          return (
            <li key={day} aria-label={cycleDayHeading(plan, day)} className="grid content-start gap-2">
              <div className="grid justify-items-center pb-1">
                <span className="text-xs text-muted-foreground">{weekday}</span>
                <span className="text-lg font-semibold tabular-nums">{date}</span>
              </div>
              {(contentsByDay.get(day) ?? []).map((content) => {
                const style = contentTypeStyle(content.contentType);
                const TypeIcon = style.icon;
                const dimmed = content.status === "rejected" || content.status === "cancelled";
                return (
                  <div key={content._id} data-calendar-content={content._id} className={`min-w-0 rounded-lg ${style.tile}${dimmed ? " opacity-50" : ""}`}>
                    <Button
                      type="button" variant="ghost" aria-pressed={content._id === selectedId} title={content.title}
                      className={`h-auto w-full min-w-0 flex-col items-start gap-1 whitespace-normal p-2 text-left text-inherit aria-pressed:ring-2 aria-pressed:ring-inset ${style.selected}`}
                      onClick={() => onSelect(content._id)}
                    >
                      <span className="flex items-center gap-1.5 text-xs font-semibold">
                        <TypeIcon aria-hidden="true" className="size-3.5" />
                        {content.plannedTime}
                      </span>
                      <span className="line-clamp-2 text-xs font-normal text-foreground">{content.title}</span>
                    </Button>
                  </div>
                );
              })}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
