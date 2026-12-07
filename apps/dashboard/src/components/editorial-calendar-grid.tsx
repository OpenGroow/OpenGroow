"use client";

import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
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

/** A planned content inside a day cell: title on up to two lines, then its format and intent. */
function DayChip({ item, agent, selected, onSelect }: { item: CalendarItem; agent?: CalendarAgent; selected: boolean; onSelect: (id: string) => void }) {
  const Icon = formatIcon(item.contentType);
  return (
    <Button
      type="button"
      variant="outline"
      aria-pressed={selected}
      className={cn("h-auto w-full min-w-0 items-stretch justify-start gap-0 overflow-hidden whitespace-normal rounded-lg bg-muted/40 p-0 text-left", selected && "ring-2 ring-primary")}
      onClick={() => onSelect(item._id)}
    >
      {agent ? <AgentThumb agent={agent} className="ml-1.5 size-8 self-center xl:size-14" /> : null}
      <span className="flex min-w-0 flex-1 flex-col items-start gap-1.5 p-1.5">
        <span className="line-clamp-2 w-full break-words text-xs font-medium">{item.title}</span>
        <span className="flex min-w-0 max-w-full flex-nowrap gap-1 [&>*]:min-w-0 [&>*]:gap-1 [&>*]:px-1.5">
          <Badge variant="tag" size="xs">
            <Icon aria-hidden="true" />
            {formatLabel(item.contentType)}
          </Badge>
        </span>
      </span>
    </Button>
  );
}

export function MonthGrid({ cursor, byDay, agents, selectedId, onSelect }: { cursor: MonthKey; byDay: Map<string, CalendarItem[]>; agents: ReadonlyMap<string, CalendarAgent>; selectedId: string | null; onSelect: (id: string) => void }) {
  const lead = (new Date(Date.UTC(cursor.year, cursor.month, 1)).getUTCDay() + 6) % 7; // Monday first
  const cells: Array<number | null> = [...Array<null>(lead).fill(null), ...Array.from({ length: daysIn(cursor) }, (_, i) => i + 1)];
  return (
    <div className="grid min-w-0 grid-cols-[repeat(7,minmax(0,1fr))] gap-1.5" role="grid" aria-label="Month">
      {WEEKDAYS.map((name) => (
        <div key={name} className="px-1 text-center text-xs font-medium uppercase tracking-wide text-muted-foreground">{name}</div>
      ))}
      {cells.map((day, index) => {
        if (day === null) return <div key={`pad-${index}`} />;
        const key = dayKey(cursor.year, cursor.month, day);
        const dayItems = byDay.get(key) ?? [];
        return (
          <div key={key} data-day={key} className="grid min-h-24 min-w-0 content-start gap-2 rounded-xl border bg-card/40 p-2">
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
