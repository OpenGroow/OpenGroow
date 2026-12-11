"use client";

import { useState, type ReactNode } from "react";
import Image from "next/image";
import { useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import { cn } from "@/lib/utils";
import { LogsStatePanel } from "@/src/components/workspace-logs-state-panel";
import type { JobSummary, StandaloneGroup } from "@/src/components/workspace-logs.types";
import { Button } from "@/components/ui/button";
import { ChevronDown, ChevronRight, Layers, Shapes, Square, Workflow } from "lucide-react";
import { JOB_IMAGES } from "@/src/components/job-images";
import { isTerminalRunStatus } from "@/src/lib/trace/normalize-trace";
import { STATUS_DOTS } from "@/components/opengroow/status-badge";
import { runStatus } from "@/components/opengroow/mission-status";

// The two Run parents a founder browses on the Agent Logs page: the Agent's
// Missions, and its generic or legacy Job. Both expand into their Runs;
// picking one loads that Run's transcript in the panel next door.

export function MissionList({
  missions,
  expandedMissionId,
  selectedRunId,
  onToggleMission,
  onSelectRun,
  onStopMissionRun,
  stoppingMissionId,
}: {
  missions: Doc<"missions">[] | undefined;
  expandedMissionId: Id<"missions"> | null;
  selectedRunId: Id<"runs"> | null;
  onToggleMission: (missionId: Id<"missions">) => void;
  onSelectRun: (runId: Id<"runs">) => void;
  onStopMissionRun: (missionId: Id<"missions">) => void;
  stoppingMissionId: Id<"missions"> | null;
}) {
  if (missions === undefined) {
    return <LogsStatePanel title="Loading Missions" description="Fetching this Agent's Missions." />;
  }
  if (missions.length === 0) {
    return (
      <LogsStatePanel
        title="No Missions yet"
        description="This Agent hasn't been assigned a Mission yet — Missions will appear here once created."
        borderless
      />
    );
  }

  return (
    <div className="grid min-w-0 gap-3 self-start">
      {missions.map((mission) => (
        <MissionRow
          key={mission._id}
          mission={mission}
          expanded={expandedMissionId === mission._id}
          selectedRunId={selectedRunId}
          onToggle={() => onToggleMission(mission._id)}
          onSelectRun={onSelectRun}
          onStopRun={() => onStopMissionRun(mission._id)}
          stopping={stoppingMissionId === mission._id}
        />
      ))}
    </div>
  );
}

function MissionRow({
  mission,
  expanded,
  selectedRunId,
  onToggle,
  onSelectRun,
  onStopRun,
  stopping,
}: {
  mission: Doc<"missions">;
  expanded: boolean;
  selectedRunId: Id<"runs"> | null;
  onToggle: () => void;
  onSelectRun: (runId: Id<"runs">) => void;
  onStopRun: () => void;
  stopping: boolean;
}) {
  const runs = useQuery(api.workspace_logs.listRunsForMission, expanded ? { missionId: mission._id } : "skip");

  return (
    <ParentCard
      title={mission.name ?? mission.summary ?? `Mission #${mission.number ?? ""}`}
      expanded={expanded}
      onToggle={onToggle}
    >
      {expanded ? (
        <RunList runs={runs}>
          {(run) => (
            <div key={run._id} className="flex items-stretch gap-2">
              <ExecutionCard
                createdAt={run.createdAt}
                selected={run._id === selectedRunId}
                className="min-w-0 flex-1"
                onClick={() => onSelectRun(run._id)}
              >
                <span
                  role="img"
                  aria-label={runStatus(run.status).label}
                  className={cn("size-2 rounded-full", STATUS_DOTS[runStatus(run.status).tone])}
                />
                <span>{runStatus(run.status).label}</span>
              </ExecutionCard>
              {mission.status === "doing" && !isTerminalRunStatus(run.status) ? (
                <Button type="button" size="sm" variant="outline" disabled={stopping} onClick={onStopRun}>
                  <Square aria-hidden="true" />
                  {stopping ? "Stopping…" : "Stop Run"}
                </Button>
              ) : null}
            </div>
          )}
        </RunList>
      ) : null}
    </ParentCard>
  );
}

// The Agent's Jobs in their own Logs tab and the Runs attached to each one.
export function JobList({
  jobs,
  expandedJobId,
  selectedRunId,
  onToggleJob,
  onSelectRun,
  onStopJobRun,
  stoppingJobId,
}: {
  jobs: JobSummary[] | undefined;
  expandedJobId: Id<"jobs"> | null;
  selectedRunId: Id<"runs"> | null;
  onToggleJob: (jobId: Id<"jobs">) => void;
  onSelectRun: (runId: Id<"runs">) => void;
  onStopJobRun: (jobId: Id<"jobs">) => void;
  stoppingJobId: Id<"jobs"> | null;
}) {
  if (jobs === undefined) {
    return <LogsStatePanel title="Loading Jobs" description="Fetching this Agent's Jobs." />;
  }
  if (jobs.length === 0) {
    return <LogsStatePanel title="No Jobs yet" description="This Agent doesn't have any Jobs." borderless />;
  }

  return (
    <div className="grid min-w-0 gap-3">
      {jobs.map((job) => (
        <JobRow
          key={job._id}
          job={job}
          expanded={expandedJobId === job._id}
          selectedRunId={selectedRunId}
          onToggle={() => onToggleJob(job._id)}
          onSelectRun={onSelectRun}
          onStopRun={() => onStopJobRun(job._id)}
          stopping={stoppingJobId === job._id}
        />
      ))}
    </div>
  );
}

function JobRow({
  job,
  expanded,
  selectedRunId,
  onToggle,
  onSelectRun,
  onStopRun,
  stopping,
}: {
  job: JobSummary;
  expanded: boolean;
  selectedRunId: Id<"runs"> | null;
  onToggle: () => void;
  onSelectRun: (runId: Id<"runs">) => void;
  onStopRun: () => void;
  stopping: boolean;
}) {
  const runs = useQuery(api.workspace_logs.listRunsForJob, expanded ? { jobId: job._id } : "skip");

  return (
    <ParentCard
      title={job.label}
      icon={<JobTypeIcon jobType={job.jobType} />}
      expanded={expanded}
      onToggle={onToggle}
      action={job.running ? (
        <Button type="button" size="sm" variant="outline" disabled={stopping} onClick={onStopRun}>
          <Square aria-hidden="true" />
          {stopping ? "Stopping…" : "Stop Run"}
        </Button>
      ) : null}
    >
      {expanded ? (
        <JobRunGroups runs={runs} selectedRunId={selectedRunId} onSelectRun={onSelectRun} />
      ) : null}
    </ParentCard>
  );
}

type JobRunSummary = {
  _id: Id<"runs">;
  status: string;
  createdAt: number;
  resumedFromRunId?: Id<"runs">;
};

function JobRunGroups({
  runs,
  selectedRunId,
  onSelectRun,
}: {
  runs: JobRunSummary[] | undefined;
  selectedRunId: Id<"runs"> | null;
  onSelectRun: (runId: Id<"runs">) => void;
}) {
  if (runs === undefined) return <p className="m-0 text-sm text-muted-foreground">Loading runs…</p>;
  if (runs.length === 0) return <p className="m-0 text-sm text-muted-foreground">No Runs yet.</p>;

  const groups = groupJobRunAttempts(runs);
  return (
    <div className="grid gap-2">
      {groups.map((group) => (
        <ExecutionButton key={group.rootId} attempts={group.attempts} selectedRunId={selectedRunId} onSelectRun={onSelectRun} />
      ))}
    </div>
  );
}

/** One execution and its tries: its date, one dot per try, and the latest try's transcript on click. */
function ExecutionButton({
  detail,
  attempts,
  selectedRunId,
  onSelectRun,
}: {
  detail?: string;
  attempts: { _id: Id<"runs">; status: string; createdAt: number }[];
  selectedRunId: Id<"runs"> | null;
  onSelectRun: (runId: Id<"runs">) => void;
}) {
  const latestAttempt = attempts[attempts.length - 1];
  return (
    <ExecutionCard
      createdAt={attempts[0].createdAt}
      detail={detail}
      selected={attempts.some((attempt) => attempt._id === selectedRunId)}
      onClick={() => onSelectRun(latestAttempt._id)}
    >
      <span className="flex items-center gap-1.5" aria-label={`${attempts.length} attempts`}>
        {attempts.map((attempt, index) => (
          <span
            key={attempt._id}
            role="img"
            aria-label={`Attempt ${index + 1}: ${runStatus(attempt.status).label}`}
            title={`Attempt ${index + 1}: ${runStatus(attempt.status).label}`}
            className={cn("size-2 rounded-full", STATUS_DOTS[runStatus(attempt.status).tone])}
          />
        ))}
      </span>
      <span>{attempts.length} {attempts.length === 1 ? "attempt" : "attempts"}</span>
    </ExecutionCard>
  );
}

/** One Run or execution under its parent, the same for Missions, Jobs and Standalone Runs: date, optional detail, status line. */
function ExecutionCard({
  createdAt,
  detail,
  selected,
  className,
  onClick,
  children,
}: {
  createdAt: number;
  detail?: string;
  selected: boolean;
  className?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <RunButton selected={selected} layout={cn("grid grid-cols-[minmax(0,1fr)] gap-1", className)} onClick={onClick}>
      <span>{formatExecutionDate(createdAt)}</span>
      {detail ? <span className="truncate">{detail}</span> : null}
      <span className="flex min-w-0 items-center gap-2 text-muted-foreground">{children}</span>
    </RunButton>
  );
}

export const STANDALONE_KIND_LABELS: Record<StandaloneGroup["kind"], string> = {
  generation: "Recipe generation",
  suggestion: "Family suggestion",
};

const STANDALONE_KIND_ICONS: Record<StandaloneGroup["kind"], typeof Layers> = { generation: Layers, suggestion: Shapes };

/** The Agent's Standalone Runs (Recipe Generations, Family Suggestions): one parent per kind, like a Job, then one execution per operation with its tries. */
export function StandaloneList({
  groups,
  selectedRunId,
  onSelectRun,
}: {
  groups: StandaloneGroup[] | undefined;
  selectedRunId: Id<"runs"> | null;
  onSelectRun: (runId: Id<"runs">) => void;
}) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<StandaloneGroup["kind"]>>(new Set());
  if (groups === undefined) return <LogsStatePanel title="Loading" description="Fetching this Agent's Runs." />;
  if (groups.length === 0) return <LogsStatePanel title="Nothing yet" description="This Agent has not run on its own yet." borderless />;
  const kinds = (Object.keys(STANDALONE_KIND_LABELS) as StandaloneGroup["kind"][]).filter((kind) => groups.some((group) => group.kind === kind));
  return (
    <div className="grid min-w-0 gap-3">
      {kinds.map((kind) => {
        const Icon = STANDALONE_KIND_ICONS[kind];
        const expanded = !collapsed.has(kind);
        return (
          <ParentCard
            key={kind}
            title={STANDALONE_KIND_LABELS[kind]}
            icon={(
              <span aria-hidden="true" className="flex size-7 shrink-0 items-center justify-center rounded-md bg-brand-violet/15 text-brand-violet">
                <Icon className="size-4" />
              </span>
            )}
            expanded={expanded}
            onToggle={() => setCollapsed((current) => {
              const next = new Set(current);
              if (expanded) next.add(kind);
              else next.delete(kind);
              return next;
            })}
          >
            {expanded ? (
              <div className="grid gap-2">
                {groups.filter((group) => group.kind === kind).map((group) => (
                  <ExecutionButton key={group.rootId} detail={group.detail} attempts={group.attempts} selectedRunId={selectedRunId} onSelectRun={onSelectRun} />
                ))}
              </div>
            ) : null}
          </ParentCard>
        );
      })}
    </div>
  );
}

function groupJobRunAttempts(runs: JobRunSummary[]) {
  const byId = new Map(runs.map((run) => [run._id, run]));
  const grouped = new Map<Id<"runs">, JobRunSummary[]>();
  for (const run of runs) {
    let root = run;
    const visited = new Set<Id<"runs">>();
    while (root.resumedFromRunId && byId.has(root.resumedFromRunId) && !visited.has(root._id)) {
      visited.add(root._id);
      root = byId.get(root.resumedFromRunId)!;
    }
    const attempts = grouped.get(root._id) ?? [];
    attempts.push(run);
    grouped.set(root._id, attempts);
  }
  return [...grouped.entries()]
    .map(([rootId, attempts]) => ({
      rootId,
      attempts: attempts.sort((left, right) => left.createdAt - right.createdAt),
    }))
    .sort((left, right) => right.attempts[0].createdAt - left.attempts[0].createdAt);
}

function formatExecutionDate(timestamp: number): string {
  const date = new Date(timestamp);
  const monthDay = date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const time = date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return `${monthDay} · ${time}`;
}

function JobTypeIcon({ jobType }: { jobType: string }) {
  const image = JOB_IMAGES[jobType];
  return image ? (
    <Image src={image} alt="" width={28} height={28} className="size-7 shrink-0 rounded-md object-cover" />
  ) : (
    <Workflow aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
  );
}

/** One Run parent (a Mission or Job): its name, icon and disclosure control. */
function ParentCard({
  title,
  icon,
  expanded,
  onToggle,
  action,
  children,
}: {
  title: string;
  icon?: ReactNode;
  expanded: boolean;
  onToggle: () => void;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
      <div className="flex min-w-0 items-center gap-2">
        <Button
          variant="ghost"
          type="button"
          onClick={onToggle}
          className="min-w-0 flex-1 justify-start gap-2 px-1 hover:bg-transparent"
        >
          {expanded ? <ChevronDown aria-hidden="true" className="size-4 shrink-0" /> : <ChevronRight aria-hidden="true" className="size-4 shrink-0" />}
          {icon}
          <span className="text-sm font-semibold text-foreground">{title}</span>
        </Button>
        {action}
      </div>
      {children}
    </div>
  );
}

/** The loading / empty / listed states an expanded Run list goes through,
 * shared by Missions and jobs. `children` renders one Run — the two differ
 * only in what they put inside the button. */
function RunList<Run>({
  runs,
  children,
}: {
  runs: Run[] | undefined;
  children: (run: Run) => ReactNode;
}) {
  if (runs === undefined) {
    return <p className="m-0 text-sm text-muted-foreground">Loading runs…</p>;
  }
  if (runs.length === 0) {
    return <p className="m-0 text-sm text-muted-foreground">No Runs yet.</p>;
  }
  return <div className="grid gap-2">{runs.map((run) => children(run))}</div>;
}

function RunButton({
  selected,
  layout,
  onClick,
  children,
}: {
  selected: boolean;
  layout: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      type="button"
      variant={selected ? "default" : "secondary"}
      onClick={onClick}
      className={cn(layout, "h-auto justify-start whitespace-normal py-2 text-left")}
    >
      {children}
    </Button>
  );
}
