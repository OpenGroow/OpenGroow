"use client";

import { Button } from "@/components/ui/button";
import { missionStatus } from "@/components/opengroow/mission-status";
import { StatusBadge } from "@/components/opengroow/status-badge";
import { cn } from "@/lib/utils";
import { AgentImage } from "@/src/components/agent-image";
import { formatIcon } from "@/src/components/editorial-calendar-format";
import { dayKey, daysIn, formatLabel, type CalendarAgent, type CalendarItem, type MonthKey } from "@/src/components/editorial-calendar-types";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** The producing Agent of a content. Square, because Template images are: any other shape would crop them. */
export function AgentThumb({ agent, className }: { agent: CalendarAgent; className: string }) {
  return (
    <span data-content-agent title={agent.name} className={cn("relative shrink-0", className)}>
      <AgentImage
        src={agent.image}
        name={agent.name}
        category={agent.category}
        className="absolute inset-0 size-full rounded-md text-xs sm:size-full sm:rounded-md sm:text-xs"
      />
      <span className="sr-only">{agent.name}</span>
    </span>
  );
}

/** Where the content's production stands: its Mission's status, or that it has none. */
export function ProductionState({ item }: { item: CalendarItem }) {
  if (!item.missionStatus) return <StatusBadge tone="warning" label="No Mission" />;
  const { tone, label } = missionStatus(item.missionStatus);
  return <StatusBadge tone={tone} label={label} />;
}

/** A planned content inside a day cell, stacked so the title and the state get the whole width of the column. */
function DayChip({ item, agent, selected, onSelect }: { item: CalendarItem; agent?: CalendarAgent; selected: boolean; onSelect: (id: string) => void }) {
  const Icon = formatIcon(item.contentType);
  return (
    <Button
      type="button"
      variant="outline"
      aria-pressed={selected}
      title={item.title}
      className={cn("h-auto w-full min-w-0 flex-col items-start gap-1 overflow-hidden whitespace-normal rounded-lg bg-muted/40 p-1.5 text-left", selected && "ring-2 ring-primary")}
      onClick={() => onSelect(item._id)}
    >
      <span className="flex w-full min-w-0 items-center gap-1.5 text-[11px] font-normal text-muted-foreground">
        {agent ? <AgentThumb agent={agent} className="size-5" /> : null}
        <Icon aria-hidden="true" className="size-3 shrink-0" />
        <span className="min-w-0 truncate">{formatLabel(item.contentType)}</span>
      </span>
      <span className="line-clamp-3 w-full break-words text-xs leading-snug font-medium">{item.title}</span>
      <span className="flex w-full min-w-0 [&>*]:max-w-full [&>*]:gap-1 [&>*]:px-1.5">
        <ProductionState item={item} />
      </span>
    </Button>
  );
}

export function MonthGrid({ cursor, byDay, agents, selectedId, onSelect }: { cursor: MonthKey; byDay: Map<string, CalendarItem[]>; agents: ReadonlyMap<string, CalendarAgent>; selectedId: string | null; onSelect: (id: string) => void }) {
  const lead = (new Date(Date.UTC(cursor.year, cursor.month, 1)).getUTCDay() + 6) % 7; // Monday first
  const cells: Array<number | null> = [...Array<null>(lead).fill(null), ...Array.from({ length: daysIn(cursor) }, (_, i) => i + 1)];
  return (
    <div className="grid min-w-0 grid-cols-[repeat(7,minmax(0,1fr))] gap-1" role="grid" aria-label="Month">
      {WEEKDAYS.map((name) => (
        <div key={name} className="px-1 text-center text-xs font-medium uppercase tracking-wide text-muted-foreground">{name}</div>
      ))}
      {cells.map((day, index) => {
        if (day === null) return <div key={`pad-${index}`} />;
        const key = dayKey(cursor.year, cursor.month, day);
        const dayItems = byDay.get(key) ?? [];
        return (
          <div key={key} data-day={key} className="grid min-h-24 min-w-0 content-start gap-1 rounded-xl border bg-card/40 p-1">
            <span className={cn("px-0.5 text-sm leading-none text-muted-foreground", dayItems.length > 0 && "font-bold text-foreground")}>{day}</span>
            {dayItems.map((item) => (
              <DayChip key={item._id} item={item} agent={item.templateId ? agents.get(item.templateId) : undefined} selected={selectedId === item._id} onSelect={onSelect} />
            ))}
          </div>
        );
      })}
    </div>
  );
}
