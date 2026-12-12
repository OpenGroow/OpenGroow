"use client";

import Link from "next/link";
import { useState } from "react";
import { CalendarDays, Layers, Pause, Play } from "lucide-react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { hasRecurrence } from "@opengroow/protocol/marketing-loop";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { StatusBadge } from "@/components/opengroow/status-badge";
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

function JobControls({ job, onError }: { job: JobRow; onError: (message: string | null) => void }) {
  const pause = useMutation(api.jobs.pause);
  const resume = useMutation(api.jobs.resume);
  const runNow = useMutation(api.jobs.runNow);
  const [editing, setEditing] = useState(false);
  const recurring = hasRecurrence(job.type);
  const runLabel = runLabelOf(job);
  const jobId = job._id as Id<"jobs">;

  async function attempt(action: () => Promise<unknown>, fallback: string): Promise<void> {
    onError(null);
    try {
      await action();
    } catch (error: unknown) {
      onError(refusalMessage(error, fallback));
    }
  }

  return (
    <li className="grid gap-2 rounded-lg border border-border px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="grid min-w-0 flex-1 gap-0.5">
          <span className="flex flex-wrap items-center gap-2 text-sm font-semibold">
            {job.agentName} · {job.label}
            {job.state === "paused" ? <StatusBadge tone="neutral" label="Paused" /> : null}
            {job.running ? <StatusBadge tone="progress" label="Running" /> : null}
          </span>
          <span className="text-xs text-muted-foreground">
            {recurring ? `${formatCadence(job)} (${job.timezone})` : "When a Strategic Cycle is prepared"}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={`${job.state === "active" ? "Pause" : "Resume"} ${job.label}`}
            onClick={() => void attempt(() => (job.state === "active" ? pause({ jobId }) : resume({ jobId })), "Failed to update the Job.")}
          >
            {job.state === "active" ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
            {job.state === "active" ? "Pause" : "Resume"}
          </Button>
          {recurring ? (
            <Button type="button" variant="outline" size="sm" aria-label={`Edit recurrence of ${job.label}`} onClick={() => setEditing((open) => !open)}>
              <CalendarDays aria-hidden="true" />
              Edit recurrence
            </Button>
          ) : null}
          {runLabel ? (
            <Button
              type="button"
              variant="accent"
              size="sm"
              aria-label={`Run ${runLabel} now`}
              disabled={job.running}
              title={job.running ? "This job is already running." : undefined}
              onClick={() => void attempt(() => runNow({ jobId }), `Failed to run ${job.label}.`)}
            >
              <Play aria-hidden="true" />
              Run now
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

  return (
    <section id="engine-controls" aria-label="Controls" className="grid gap-4">
      <h2 className="m-0 text-xl font-semibold">Controls</h2>
      <Card className="gap-3 px-5 py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="grid gap-1">
            <h3 className="m-0 text-sm font-semibold">Strategic configuration</h3>
            <StrategicConfigurationSummary instanceId={instanceId} />
          </div>
          <Button type="button" variant="outline" size="sm" onClick={() => setEditingConfiguration((open) => !open)}>
            <Layers aria-hidden="true" />
            Edit strategic configuration
          </Button>
        </div>
        {editingConfiguration ? <StrategicConfigurationForm instanceId={instanceId} onDone={() => setEditingConfiguration(false)} /> : null}
      </Card>
      <Card className="gap-3 px-5 py-4">
        <h3 className="m-0 text-sm font-semibold">Jobs</h3>
        {jobs === undefined ? (
          <p className="m-0 text-sm text-muted-foreground">Loading…</p>
        ) : jobs.length === 0 ? (
          <p className="m-0 text-sm text-muted-foreground">No Job yet. Jobs appear when an Agent with scheduled capabilities is activated.</p>
        ) : (
          <ul className="m-0 grid list-none gap-2 p-0">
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
        <p className="m-0 text-xs text-muted-foreground">
          Runs, logs and diagnosis stay on the{" "}
          <Link href={projectPagePath(instanceId, "jobs")} className="underline underline-offset-4">
            Jobs
          </Link>{" "}
          page.
        </p>
      </Card>
      <p className="m-0 text-sm text-muted-foreground">
        <Link href={projectPagePath(instanceId, "schedules")} className="underline underline-offset-4">
          Schedules
        </Link>{" "}
        run outside cycles: they are never part of a Strategic Cycle.
      </p>
    </section>
  );
}
