"use client";

import Link from "next/link";
import { useState } from "react";
import { CalendarDays, Ellipsis, ExternalLink, Pencil, Play, Settings, Workflow } from "lucide-react";
import Image from "next/image";
import { useMutation, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { hasRecurrence } from "@opengroow/protocol/marketing-loop";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { JOB_IMAGES } from "@/src/components/job-images";
import { StatusBadge, STATUS_DOTS } from "@/components/opengroow/status-badge";
import { cn } from "@/lib/utils";
import { refusalMessage } from "@/src/lib/convex-error";
import { projectPagePath } from "@/src/lib/project-paths";
import { formatCadence } from "@/src/components/instance-schedules-page";
import { RecurrenceForm } from "@/src/components/recurrence-form";
import { StrategicConfigurationForm, StrategicConfigurationSummary } from "@/src/components/strategic-configuration-form";

// The controls of the Marketing Loop (ADR-108, PRD strategic-cycles §9, issue #430): The Engine is the one place where
// the loop is operated. The strategic configuration, the activation of the Jobs, the recurrence and Run Now of those
// that keep one. The Jobs page only inspects.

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
  const image = JOB_IMAGES[job.type];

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
      <div className="flex items-center gap-4">
        <span aria-hidden="true" className="relative grid size-12 shrink-0 place-content-center overflow-hidden rounded-xl border border-border bg-muted/40 text-muted-foreground">
          {image ? <Image src={image} alt="" fill sizes="48px" className="object-cover" /> : <Workflow className="size-5" />}
        </span>
        <div className="grid min-w-0 flex-1 gap-0.5">
          <span className="flex flex-wrap items-center gap-2 text-base font-semibold">
            {job.label}
            {job.running ? <StatusBadge tone="progress" label="Running" /> : null}
          </span>
          <span className="truncate text-sm text-muted-foreground">
            {recurring ? `${formatCadence(job)} · ${job.timezone}` : "On cycle preparation"}
          </span>
        </div>
        <Switch
          checked={job.state === "active"}
          aria-label={`${job.state === "active" ? "Pause" : "Resume"} ${job.label}`}
          onCheckedChange={() => void attempt(() => (job.state === "active" ? pause({ jobId }) : resume({ jobId })), "Failed to update the Job.")}
          className="h-7 w-12 data-[checked]:bg-tone-green/45"
          thumbClassName="size-6 data-[checked]:translate-x-[1.25rem]"
        />
        {recurring || runLabel ? (
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={`More actions for ${job.label}`} />}>
              <Ellipsis aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              {recurring ? (
                <DropdownMenuItem aria-label={`Edit recurrence of ${job.label}`} onClick={() => setEditing((open) => !open)}>
                  <CalendarDays aria-hidden="true" />
                  Edit recurrence
                </DropdownMenuItem>
              ) : null}
              {runLabel ? (
                <DropdownMenuItem
                  aria-label={`Run ${runLabel} now`}
                  disabled={job.running}
                  onClick={() => void attempt(() => runNow({ jobId }), `Failed to run ${job.label}.`)}
                >
                  <Play aria-hidden="true" />
                  Run now
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          // Keeps the switches of every row in one column.
          <span aria-hidden="true" className="size-8 shrink-0" />
        )}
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
          <h2 className="m-0 flex flex-wrap items-center gap-3 text-xl font-semibold">
            <Settings aria-hidden="true" className="size-5 text-muted-foreground" />
            Automations
            {jobs && jobs.length > 0 ? (
              <span className="inline-flex items-center gap-2 rounded-full border border-tone-green/40 bg-tone-green/10 px-3 py-1 text-sm font-normal">
                <span aria-hidden="true" className={cn("size-2 rounded-full", STATUS_DOTS.active)} />
                {active} active
              </span>
            ) : null}
          </h2>
          <Link href={projectPagePath(instanceId, "jobs")} className="inline-flex items-center gap-1.5 text-sm text-tone-blue underline-offset-4 hover:underline">
            View job history
            <ExternalLink aria-hidden="true" className="size-3.5" />
          </Link>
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
      </Card>
    </div>
  );
}
