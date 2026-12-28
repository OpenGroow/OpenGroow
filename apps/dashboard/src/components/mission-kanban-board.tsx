"use client";

import { useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ListChecks,
  RotateCw,
  Upload,
  type LucideIcon,
} from "lucide-react";
import type { Doc } from "@convex/_generated/dataModel";
import { blockedExternalResult } from "@/src/lib/mission-result";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import { STATUS_DOTS, type StatusTone } from "@/components/opengroow/status-badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { AgentImage } from "@/src/components/agent-image";
import { titleCase } from "@/src/lib/mission-type";

// Drift-prone fields (the status union, the run-result shape, names, etc.) are
// derived from the schema so they stay in sync and callers can pass query
// results without a cast. `_id` is kept as a plain string (the board never
// passes it back to Convex except via the delete path, where it is cast) so
// fixtures stay lightweight.
type Mission = Pick<
  Doc<"missions">,
  | "type"
  | "status"
  | "updatedAt"
  | "number"
  | "name"
  | "summary"
  | "lastResult"
  | "sourceObservationId"
  | "templateId"
> & {
  _id: string;
  /** Set on a To publish Mission whose posts are all scheduled: the first date. */
  scheduledAt?: number;
};

/** How a card identifies the Agent its Mission belongs to. */
export type MissionAgent = { name: string; category?: string; image?: string };

type Props = {
  missions: Mission[];
  // Keyed by Template id; a Mission whose Agent is unknown shows no icon.
  agents?: ReadonlyMap<string, MissionAgent>;
  projectId: string;
  // Optional: a separately (paginated) fetched slice of `done` missions,
  // merged into the Done column alongside any `done` items already present in
  // `missions`. Lets the Done column grow via "Load more" instead of the
  // board having to fetch/render every completed Mission up front.
  historyStatus?: "done" | "skipped";
  doneMissions?: Mission[];
  doneStatus?: "LoadingFirstPage" | "CanLoadMore" | "LoadingMore" | "Exhausted";
  onLoadMoreDone?: () => void;
  // Lower-cased text typed in the search field; matches the type, name and
  // summary of a Mission. Empty shows everything.
  query?: string;
  sort?: "newest" | "oldest";
  // Selection mode: each card shows a checkbox (and a click on the card toggles
  // it instead of opening the Mission). A Mission with a Run in flight cannot be
  // deleted, so it is not selectable.
  // A column header checkbox selects or clears all its selectable Missions at once.
  selection?: {
    selected: ReadonlySet<string>;
    onToggle: (missionId: string) => void;
    onSelectMany: (missionIds: string[], selected: boolean) => void;
  };
};

/** A Mission can be deleted unless its Run is live on the Project (`deleteMission` refuses it). */
export const isSelectable = (mission: Pick<Mission, "status">): boolean => mission.status !== "doing";

/** The statuses `skipMission` accepts. */
export const isSkippable = (mission: Pick<Mission, "status">): boolean =>
  ["todo", "failed", "blocked", "to_validate", "approved", "cancelled"].includes(mission.status);

// `dot` is the column's colour marker (a label always sits next to it); the
// empty state tells the user what the column is for.
export const COLUMNS = [
  {
    id: "todo",
    label: "To do",
    dot: "bg-tone-slate",
    icon: ListChecks,
    emptyTitle: "No missions yet",
    emptyText: "Create a new mission to get started.",
  },
  {
    id: "doing",
    label: "In progress",
    dot: "bg-tone-cyan",
    icon: RotateCw,
    emptyTitle: "Nothing in progress",
    emptyText: "Missions in progress will appear here.",
  },
  {
    id: "blocked",
    label: "Blocked",
    dot: "bg-status-warning",
    icon: AlertTriangle,
    emptyTitle: "No blocked missions",
    emptyText: "Missions that need attention will appear here.",
  },
  {
    id: "to_validate",
    label: "To validate",
    dot: "bg-tone-violet",
    icon: CheckCircle2,
    emptyTitle: "Nothing to validate",
    emptyText: "Missions ready for review will appear here.",
  },
  {
    id: "approved",
    label: "To publish",
    dot: "bg-tone-green",
    icon: Upload,
    emptyTitle: "Nothing to publish",
    emptyText: "Approved missions will appear here before publishing.",
  },
  {
    id: "done",
    label: "Done",
    dot: "bg-tone-slate",
    icon: CheckCircle2,
    emptyTitle: "Nothing done yet",
    emptyText: "Completed missions will appear here.",
  },
] as const satisfies readonly {
  id: string;
  label: string;
  dot: string;
  icon: LucideIcon;
  emptyTitle: string;
  emptyText: string;
}[];

type ColumnId = (typeof COLUMNS)[number]["id"];

export function columnForMission(status: Mission["status"]): ColumnId {
  // `cancelled` (issue #482, an operator-initiated Stop) has no dedicated
  // column, same as `failed` — both render in "In progress" so the board's
  // status coverage stays exhaustive.
  if (status === "failed" || status === "cancelled") return "doing";
  if (status === "skipped") return "done";
  return status;
}

// Default mission names are generated as `${type} #${number}` (see
// missions.ts). The card title already shows the type (in Title Case), so
// strip a trailing "#N" suffix and drop the line entirely when what's left
// is just the type again — custom names/summaries are left untouched.
function summaryLine(mission: Mission): string | undefined {
  const text = mission.summary ?? mission.name;
  if (!text) return undefined;
  const suffix = mission.number !== undefined ? ` #${mission.number}` : "";
  const withoutNumber = suffix && text.endsWith(suffix) ? text.slice(0, -suffix.length) : text;
  return withoutNumber === mission.type ? undefined : withoutNumber;
}

// The statuses a card marks with a dot. `cancelled` shares the "In progress"
// column with live Missions, so without one an operator-stopped Mission would
// look like a running one; "Stopped" is its canonical UI term (GLOSSARY.md).
const CARD_STATUS = {
  failed: { tone: "error", label: "Failed" },
  blocked: { tone: "warning", label: "Blocked" },
  skipped: { tone: "neutral", label: "Skipped" },
  cancelled: { tone: "neutral", label: "Stopped" },
} satisfies Partial<Record<Mission["status"], { tone: StatusTone; label: string }>>;

// Active columns reveal their Missions by batches of this size; Done pages on
// the server instead (see `onLoadMoreDone`).
const COLUMN_PAGE_SIZE = 5;

export function MissionKanbanBoard({
  missions,
  agents,
  projectId,
  historyStatus,
  doneMissions,
  doneStatus,
  onLoadMoreDone,
  query = "",
  sort = "newest",
  selection,
}: Props) {
  const [visibleCount, setVisibleCount] = useState<Partial<Record<ColumnId, number>>>({});
  const byColumn: Record<ColumnId, Mission[]> = {
    todo: [],
    doing: [],
    blocked: [],
    to_validate: [],
    approved: [],
    done: [],
  };

  const needle = query.trim().toLowerCase();
  const matches = (m: Mission): boolean =>
    !needle ||
    [m.type, titleCase(m.type), m.name, m.summary].some((text) => text?.toLowerCase().includes(needle));

  for (const m of missions) {
    if (matches(m)) byColumn[columnForMission(m.status)].push(m);
  }
  if (doneMissions) {
    byColumn.done.push(...doneMissions.filter(matches));
  }

  for (const col of COLUMNS) {
    byColumn[col.id].sort((a, b) => (sort === "newest" ? b.updatedAt - a.updatedAt : a.updatedAt - b.updatedAt));
  }

  const canLoadMoreDone = onLoadMoreDone && (doneStatus === "CanLoadMore" || doneStatus === "LoadingMore");

  return (
    <div className="flex gap-4 overflow-x-auto pb-2">
      {/* Blocked is an exception state: its column only exists while a Mission is in it. */}
      {COLUMNS.map(col => col.id === "done" && historyStatus === "skipped"
        ? { ...col, label: "Skipped", emptyTitle: "No skipped missions", emptyText: "Skipped missions will appear here." }
        : col).filter((col) => col.id !== "blocked" || byColumn.blocked.length > 0).map((col) => (
        <section
          key={col.id}
          data-column={col.id}
          aria-label={col.label}
          className="flex min-w-60 flex-1 flex-col rounded-2xl border border-border bg-card/50"
        >
          <header className="flex items-center gap-2.5 border-b border-border px-4 py-3.5">
            <span aria-hidden="true" className={cn("size-2.5 shrink-0 rounded-full", col.dot)} />
            <h3 className="m-0 min-w-0 flex-1 truncate text-sm font-semibold text-foreground">
              {col.label}
            </h3>
            {selection ? (
              <ColumnCheckbox label={col.label} missions={byColumn[col.id]} selection={selection} />
            ) : (
              <Badge variant="outline" size="xs" className="tabular-nums">
                {byColumn[col.id].length}
              </Badge>
            )}
          </header>

          <div className="flex flex-1 flex-col gap-3 p-3">
            {byColumn[col.id].length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 px-3 py-10 text-center">
                <col.icon aria-hidden="true" className="mb-1 size-8 text-muted-foreground" />
                <p className="m-0 text-sm font-semibold text-foreground">{col.emptyTitle}</p>
                <p className="m-0 text-sm text-muted-foreground">{col.emptyText}</p>
              </div>
            ) : (
              (col.id === "done"
                ? byColumn.done
                : byColumn[col.id].slice(0, visibleCount[col.id] ?? COLUMN_PAGE_SIZE)
              ).map((mission) => (
                <MissionCard
                  key={mission._id}
                  mission={mission}
                  agent={agents?.get(mission.templateId)}
                  projectId={projectId}
                  selection={selection}
                />
              ))
            )}

            {col.id !== "done" &&
              byColumn[col.id].length > (visibleCount[col.id] ?? COLUMN_PAGE_SIZE) && (
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  onClick={() =>
                    setVisibleCount((prev) => ({
                      ...prev,
                      [col.id]: (prev[col.id] ?? COLUMN_PAGE_SIZE) + COLUMN_PAGE_SIZE,
                    }))
                  }
                >
                  <ChevronDown />
                  Load more
                </Button>
              )}

            {col.id === "done" && canLoadMoreDone && (
              <Button
                variant="outline"
                size="sm"
                type="button"
                disabled={doneStatus === "LoadingMore"}
                onClick={() => onLoadMoreDone?.()}
              >
                <ChevronDown />
                {doneStatus === "LoadingMore" ? "Loading…" : "Load more"}
              </Button>
            )}
          </div>
        </section>
      ))}
    </div>
  );
}

// Covers every Mission of the column matching the search, including those still behind "Load more" (except Done's
// unfetched pages).
function ColumnCheckbox({
  label,
  missions,
  selection,
}: {
  label: string;
  missions: Mission[];
  selection: NonNullable<Props["selection"]>;
}) {
  const ids = missions.filter(isSelectable).map((mission) => mission._id);
  return (
    <Checkbox
      className="rounded-full"
      aria-label={`Select all ${label} missions`}
      checked={ids.length > 0 && ids.every((id) => selection.selected.has(id))}
      disabled={ids.length === 0}
      onCheckedChange={(checked) => selection.onSelectMany(ids, checked)}
    />
  );
}

function MissionCard({
  mission,
  agent,
  projectId,
  selection,
}: {
  mission: Mission;
  agent?: MissionAgent;
  projectId: string;
  selection: Props["selection"];
}) {
  const blocked = blockedExternalResult(mission);
  const detailHref = `/projects/${encodeURIComponent(projectId)}/missions/${encodeURIComponent(mission._id)}`;
  const summary = summaryLine(mission);
  const status = CARD_STATUS[mission.status as keyof typeof CARD_STATUS];
  const scheduled =
    mission.scheduledAt !== undefined
      ? `Scheduled · ${new Date(mission.scheduledAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`
      : undefined;

  return (
    <Card
      data-mission={mission._id}
      size="sm"
      // No Card padding: the Agent image runs to the card's edges.
      className={cn("glow-hover relative gap-0 py-0 data-[size=sm]:gap-0 data-[size=sm]:py-0", selection?.selected.has(mission._id) && "ring-2 ring-primary")}
    >
      {selection ? (
        <Checkbox
          // Over the card's corner, so selecting never changes the card's height.
          className="absolute top-2 right-2 z-10 rounded-full"
          aria-label={`Select ${titleCase(mission.type)}${mission.number !== undefined ? ` #${mission.number}` : ""}`}
          checked={selection.selected.has(mission._id)}
          disabled={!isSelectable(mission)}
          onCheckedChange={() => selection.onToggle(mission._id)}
        />
      ) : null}
      {/* The card shows only the Mission, its number and a status dot; the status and the summary are on hover. */}
      <Tooltip disabled={!summary && !status && !scheduled}>
        <TooltipTrigger
          delay={300}
          render={
            <Link
              href={detailHref}
              className="flex items-stretch no-underline"
              onClick={(event) => {
                if (!selection) return;
                event.preventDefault();
                if (isSelectable(mission)) selection.onToggle(mission._id);
              }}
            />
          }
        >
          {agent ? (
            <span data-mission-agent title={agent.name} className="relative min-h-16 w-16 shrink-0">
              <AgentImage
                src={agent.image}
                name={agent.name}
                category={agent.category}
                className="absolute inset-0 size-full rounded-none text-sm sm:size-full sm:rounded-none sm:text-sm"
              />
              <span className="sr-only">{agent.name}</span>
            </span>
          ) : null}
          {status ? (
            // Top right of the card; in selection mode the checkbox takes the corner.
            <span data-mission-status className={cn("absolute top-3 right-3 flex", selection && "hidden")}>
              <span aria-hidden="true" className={cn("size-2 rounded-full", STATUS_DOTS[status.tone])} />
              <span className="sr-only">{status.label}</span>
            </span>
          ) : null}
          {scheduled ? (
            // Same corner as the status dot; the date is on hover.
            <span data-mission-scheduled className={cn("absolute top-3 right-3 flex text-muted-foreground", selection && "hidden")}>
              <CalendarClock aria-hidden="true" className="size-4" />
              <span className="sr-only">{scheduled}</span>
            </span>
          ) : null}
          <div className="flex min-w-0 flex-1 flex-col justify-center gap-1.5 p-3">
            <span className={cn("min-w-0 truncate text-sm font-semibold text-foreground", (selection || status || scheduled) && "pr-6")}>{titleCase(mission.type)}</span>
            {summary ? <span data-mission-summary className="sr-only">{summary}</span> : null}
            {mission.number !== undefined ? (
              <span data-mission-number className="text-xs text-muted-foreground">
                #{mission.number}
              </span>
            ) : null}
          </div>
        </TooltipTrigger>
        {summary || status || scheduled ? (
          <TooltipContent side="bottom" className="grid justify-items-start gap-1 break-words">
            {status ? (
              <span className="flex items-center gap-1.5 font-medium">
                <span aria-hidden="true" className={cn("size-1.5 rounded-full", STATUS_DOTS[status.tone])} />
                {status.label}
              </span>
            ) : null}
            {scheduled ? <span className="font-medium">{scheduled}</span> : null}
            {summary ? <span>{summary}</span> : null}
          </TooltipContent>
        ) : null}
      </Tooltip>

      {/* Rendered outside the detail-page <Link> — an <a> cannot nest inside another <a>. */}
      {blocked && (
        <p className="m-3 rounded-lg bg-status-warning/10 px-2.5 py-2 text-xs leading-5 text-status-warning">
          {blocked.message}{" "}
          {blocked.resolution?.kind === "link" && (
            <a href={blocked.resolution.url} target="_blank" rel="noreferrer" className="font-semibold underline underline-offset-2">
              Open resolution link
            </a>
          )}
          {blocked.resolution?.kind === "execution_device" && (
            <span className="font-semibold">Resolve on the execution device.</span>
          )}
        </p>
      )}
    </Card>
  );
}
