"use client";

import Link from "next/link";
import { useState } from "react";
import { useMutation } from "convex/react";
import { Activity, CalendarDays, Play, ScrollText } from "lucide-react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { LoopOperation } from "@opengroow/protocol/loop-view";
import { StatusBadge } from "@/components/opengroow/status-badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { formatCadence } from "@/src/components/instance-schedules-page";
import { formatInstant, PageLink } from "@/src/components/loop-item";
import { RecurrenceForm } from "@/src/components/recurrence-form";
import { extractConvexErrorMessage } from "@/src/lib/convex-error";
import { runLogsHref, runTraceHref } from "@/src/lib/instance-path";

const KIND_LABELS: Record<LoopOperation["kind"], string> = { job: "Job", mission: "Mission", automatic: "Automatic step", manual: "Your action" };

const LINK = "inline-flex items-center gap-1.5 text-sm text-primary underline underline-offset-4";

/** One operation of a Loop phase: who does it, when it runs, and the existing actions of its Job. */
export function MarketingLoopOperation({ instanceId, operation }: { instanceId: string; operation: LoopOperation }) {
  const { name, kind, performers, trigger, lastAt, nextAt, path, job } = operation;
  const runNow = useMutation(api.jobs.runNow);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const recurrence = "recurrence" in trigger ? trigger.recurrence : null;

  async function run(): Promise<void> {
    setError(null);
    try {
      await runNow({ jobId: job!.id as Id<"jobs"> });
    } catch (caught: unknown) {
      setError(extractConvexErrorMessage(caught, `${name} could not be run.`));
    }
  }

  return (
    <li>
      <Card size="sm" className="gap-2 px-4">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="m-0 text-base font-semibold">{name}</h3>
          <span className="text-xs text-muted-foreground">{KIND_LABELS[kind]}</span>
          {job?.running ? <StatusBadge tone="progress" label="Running" /> : null}
          {job?.state === "paused" ? <StatusBadge tone="neutral" label="Paused" /> : null}
        </div>
        <p className="m-0 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
          {performers.length > 0 ? <span>{performers.join(", ")}</span> : null}
          <span>{"when" in trigger ? trigger.when : `${formatCadence(trigger.recurrence)} (${trigger.recurrence.timezone})`}</span>
          {lastAt !== undefined ? <span>Last: {formatInstant(lastAt)}</span> : null}
          {nextAt !== undefined ? <span>Next: {formatInstant(nextAt)}</span> : null}
        </p>
        {job?.error ? <p className="m-0 break-words text-sm text-status-error">Last execution failed: {job.error}</p> : null}
        <div className="flex flex-wrap items-center gap-3 empty:hidden">
          {job ? (
            <Button type="button" size="sm" variant="accent" disabled={job.running} onClick={() => void run()}>
              <Play aria-hidden="true" />
              Run now
            </Button>
          ) : null}
          {job && recurrence ? (
            <Button type="button" size="sm" variant="outline" onClick={() => setEditing((open) => !open)}>
              <CalendarDays aria-hidden="true" />
              Edit recurrence
            </Button>
          ) : null}
          {job?.latestRunId ? (
            <>
              <Link href={runLogsHref(instanceId, job.templateId, job.latestRunId)} className={LINK}>
                <ScrollText aria-hidden="true" className="size-4" />
                View logs
              </Link>
              <Link href={runTraceHref(instanceId, job.templateId, job.latestRunId)} className={LINK}>
                <Activity aria-hidden="true" className="size-4" />
                View trace
              </Link>
            </>
          ) : null}
          {path ? (
            <span className="text-sm">
              <PageLink instanceId={instanceId} path={path} />
            </span>
          ) : null}
        </div>
        {editing && job && recurrence ? <RecurrenceForm job={{ ...recurrence, _id: job.id }} onDone={() => setEditing(false)} /> : null}
        {error ? <p role="alert" className="m-0 text-sm text-destructive">{error}</p> : null}
      </Card>
    </li>
  );
}
