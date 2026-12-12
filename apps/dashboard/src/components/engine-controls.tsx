"use client";

import Link from "next/link";
import { useState } from "react";
import { Brain, CalendarDays, CalendarRange, ExternalLink, Pause, Pencil, Play, Radio, Settings, Layers as Stack, type LucideIcon } from "lucide-react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { hasRecurrence } from "@opengroow/protocol/marketing-loop";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { StatusBadge, STATUS_DOTS } from "@/components/opengroow/status-badge";
import { cn } from "@/lib/utils";
import { refusalMessage } from "@/src/lib/convex-error";
import { projectPagePath } from "@/src/lib/project-paths";
import { formatCadence } from "@/src/components/instance-schedules-page";
import { RecurrenceForm } from "@/src/components/recurrence-form";
import { StrategicConfigurationForm, StrategicConfigurationSummary } from "@/src/components/strategic-configuration-form";

// The controls of the Marketing Loop (ADR-108, PRD strategic-cycles §9, issue #430): The Engine is the one place where
// the loop is operated. The strategic configuration, the activation of the Jobs, the recurrence and Run Now of those
// that keep one, and the link to the Schedules, which stay outside cycles. The Jobs page only inspects.

type JobRow = {
  _id: string;
  type: string;
  label: string;
  agentName: string;
  state: "active" | "paused";
  running: boolean;
  unit: "daily" | "weekly" | "monthly";
  dayOfWeek?: number;
  dayOfMonth?: number;
  hour: number;
  minute: number;
  timezone: string;
};

/**
 * What Run Now is named after: the Strategic Review runs standalone (it updates the Strategic Memory and never
 * continues a cycle), and Content Planning has none: "Prepare next cycle" and "Regenerate draft" replace it.
 */
const runLabelOf = (job: JobRow) => (job.type === "content_planning" ? null : job.type === "strategic_review" ? "Review" : job.label);

/** One icon per kind of Job, a generic one for the others. */
const JOB_ICONS: Record<string, LucideIcon> = { source_enrichment: Stack, strategic_review: Brain, content_planning: CalendarRange };

function JobControls({ job, onError }: { job: JobRow; onError: (message: string | null) => void }) {
  const pause = useMutation(api.jobs.pause);
  const resume = useMutation(api.jobs.resume);
  const runNow = useMutation(api.jobs.runNow);
  const [editing, setEditing] = useState(false);
  const recurring = hasRecurrence(job.type);
  const runLabel = runLabelOf(job);
  const jobId = job._id as Id<"jobs">;
  const Icon = JOB_ICONS[job.type] ?? Settings;

  async function attempt(action: () => Promise<unknown>, fallback: string): Promise<void> {
    onError(null);
    try {
      await action();
    } catch (error: unknown) {
      onError(refusalMessage(error, fallback));
    }
  }

  return (
    <li className="grid gap-2 border-b border-border py-3 last:border-b-0">
      <div className="flex items-center gap-3">
        <span aria-hidden="true" className="grid size-10 shrink-0 place-content-center rounded-lg border border-border bg-muted/40 text-status-warning">
          <Icon className="size-5" />
        </span>
        <div className="grid min-w-0 flex-1 gap-0.5">
          <span className="flex flex-wrap items-center gap-2 text-sm font-semibold">
            {job.label}
            {job.state === "paused" ? <StatusBadge tone="neutral" label="Paused" /> : null}
            {job.running ? <StatusBadge tone="progress" label="Running" /> : null}
          </span>
          <span className="truncate text-xs text-muted-foreground">
            {job.agentName} · {recurring ? `${formatCadence(job)} (${job.timezone})` : "When a Strategic Cycle is prepared"}
          </span>
        </div>
        <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", STATUS_DOTS[job.state === "active" ? "active" : "neutral"])} />
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`${job.state === "active" ? "Pause" : "Resume"} ${job.label}`}
            title={job.state === "active" ? "Pause" : "Resume"}
            onClick={() => void attempt(() => (job.state === "active" ? pause({ jobId }) : resume({ jobId })), "Failed to update the Job.")}
          >
            {job.state === "active" ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
          </Button>
          {recurring ? (
            <Button type="button" variant="ghost" size="icon-sm" aria-label={`Edit recurrence of ${job.label}`} title="Edit recurrence" onClick={() => setEditing((open) => !open)}>
              <CalendarDays aria-hidden="true" />
            </Button>
          ) : null}
          {runLabel ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={`Run ${runLabel} now`}
              disabled={job.running}
              title={job.running ? "This job is already running." : "Run now"}
              onClick={() => void attempt(() => runNow({ jobId }), `Failed to run ${job.label}.`)}
            >
              <Play aria-hidden="true" className="text-accent-foreground" />
            </Button>
          ) : null}
        </div>
      </div>
      {editing && recurring ? <RecurrenceForm job={job} onDone={() => setEditing(false)} /> : null}
    </li>
  );
}

export function EngineControls({ instanceId }: { instanceId: string }) {
  const jobs = useQuery(api.jobs.listByInstance, { instanceId }) as JobRow[] | undefined;
  const [editingConfiguration, setEditingConfiguration] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const active = jobs?.filter((job) => job.state === "active").length ?? 0;
  return (
    <div id="engine-controls" className="grid gap-4">
      <Card aria-label="Strategic configuration" className="gap-4 px-5 py-4">
        <div className="flex items-center justify-between gap-3">
          <h2 className="m-0 flex items-center gap-2.5 text-xl font-semibold">
            <Pencil aria-hidden="true" className="size-5 text-muted-foreground" />
            Strategic configuration
          </h2>
          <Button type="button" variant="outline" size="sm" aria-label="Edit strategic configuration" onClick={() => setEditingConfiguration((open) => !open)}>
            <Pencil aria-hidden="true" />
            Edit
          </Button>
        </div>
        <StrategicConfigurationSummary instanceId={instanceId} />
        {editingConfiguration ? <StrategicConfigurationForm instanceId={instanceId} onDone={() => setEditingConfiguration(false)} /> : null}
      </Card>
      <Card aria-label="Automations" className="gap-2 px-5 py-4">
        <div className="flex items-center justify-between gap-3">
          <h2 className="m-0 flex items-center gap-2.5 text-xl font-semibold">
            <Settings aria-hidden="true" className="size-5 text-muted-foreground" />
            Automations
          </h2>
          {jobs && jobs.length > 0 ? (
            <span className="flex items-center gap-2 text-sm">
              <span aria-hidden="true" className={cn("size-2 rounded-full", STATUS_DOTS.active)} />
              {active} active
            </span>
          ) : null}
        </div>
        {jobs === undefined ? (
          <p className="m-0 text-sm text-muted-foreground">Loading…</p>
        ) : jobs.length === 0 ? (
          <p className="m-0 text-sm text-muted-foreground">No Job yet. Jobs appear when an Agent with scheduled capabilities is activated.</p>
        ) : (
          <ul className="m-0 grid list-none p-0">
            {jobs.map((job) => (
              <JobControls key={job._id} job={job} onError={setError} />
            ))}
          </ul>
        )}
        {error ? (
          <p role="alert" className="m-0 text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <Link href={projectPagePath(instanceId, "jobs")} className="inline-flex w-fit items-center gap-1.5 text-sm text-tone-blue underline underline-offset-4">
          View job history
          <ExternalLink aria-hidden="true" className="size-3.5" />
        </Link>
        <p className="m-0 text-xs text-muted-foreground">
          <Link href={projectPagePath(instanceId, "schedules")} className="underline underline-offset-4">
            Schedules
          </Link>{" "}
          run outside cycles: they are never part of a Strategic Cycle.
        </p>
      </Card>
    </div>
  );
}
