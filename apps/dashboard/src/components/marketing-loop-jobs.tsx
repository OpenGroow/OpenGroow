"use client";

import { useState } from "react";
import Link from "next/link";
import { useMutation } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import {
  LOOP_PHASE_LABELS,
  LOOP_PHASES,
  SINGLE_JOB_TYPE_LABELS,
  type LoopPhase,
  type SingleJobType,
} from "@opengroow/protocol/marketing-loop";
import { Card } from "@/components/ui/card";
import { NativeSelect } from "@/components/ui/native-select";
import { refusalMessage } from "@/src/lib/convex-error";

export type SingleTypeView = {
  type: SingleJobType;
  phase: LoopPhase;
  chosenJobId: string | null;
  jobs: Array<{ _id: string; templateId: string; agentName: string; state: "active" | "paused" }>;
};

/** The Job that performs each single type, under its Loop phase. */
export function MarketingLoopJobs({ instanceId, singleTypes }: { instanceId: string; singleTypes: SingleTypeView[] }) {
  return LOOP_PHASES.map((phase) => {
    const types = singleTypes.filter((entry) => entry.phase === phase);
    if (types.length === 0) return null;
    return (
      <Card key={phase} className="grid gap-4 p-6">
        <h3 className="m-0 text-lg font-semibold">{LOOP_PHASE_LABELS[phase]}</h3>
        {types.map((entry) => (
          <SingleTypeChoice key={entry.type} instanceId={instanceId} entry={entry} />
        ))}
      </Card>
    );
  });
}

function SingleTypeChoice({ instanceId, entry }: { instanceId: string; entry: SingleTypeView }) {
  const chooseJob = useMutation(api.marketing_loop.chooseJob);
  const [error, setError] = useState<string | null>(null);
  const label = SINGLE_JOB_TYPE_LABELS[entry.type];
  const project = `/projects/${encodeURIComponent(instanceId)}`;
  const chosen = entry.jobs.find((job) => job._id === entry.chosenJobId);

  if (!chosen) {
    return (
      <p className="m-0 text-sm text-muted-foreground">
        No Agent provides {label} yet. Activate one on the{" "}
        <Link href={`${project}/agents`} className="text-primary underline underline-offset-4">
          Agents
        </Link>{" "}
        page.
      </p>
    );
  }

  async function choose(jobId: string): Promise<void> {
    setError(null);
    try {
      await chooseJob({ jobId: jobId as Id<"jobs"> });
    } catch (err: unknown) {
      setError(refusalMessage(err, `Failed to choose the ${label} Job.`));
    }
  }

  return (
    <div className="grid gap-1">
      <label className="grid gap-1 text-xs font-semibold text-muted-foreground">
        {label}
        <NativeSelect name={entry.type} className="sm:w-80" value={chosen._id} onChange={(e) => void choose(e.target.value)}>
          {entry.jobs.map((job) => (
            <option key={job._id} value={job._id}>
              {job.agentName}
            </option>
          ))}
        </NativeSelect>
      </label>
      {chosen.state === "paused" ? (
        <p className="m-0 text-sm text-muted-foreground">
          This Job is paused. Resume it on the{" "}
          <Link href={`${project}/jobs`} className="text-primary underline underline-offset-4">
            Jobs
          </Link>{" "}
          page.
        </p>
      ) : null}
      {error ? <p role="alert" className="m-0 text-sm text-destructive">{error}</p> : null}
    </div>
  );
}
