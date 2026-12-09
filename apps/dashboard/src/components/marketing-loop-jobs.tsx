"use client";

import { useState } from "react";
import { useMutation } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { SINGLE_JOB_TYPE_LABELS, type LoopPhase, type SingleJobType } from "@opengroow/protocol/marketing-loop";
import { NativeSelect } from "@/components/ui/native-select";
import { refusalMessage } from "@/src/lib/convex-error";

export type SingleTypeView = {
  type: SingleJobType;
  phase: LoopPhase;
  chosenJobId: string | null;
  jobs: Array<{ _id: string; templateId: string; agentName: string; state: "active" | "paused" }>;
};

/** The choice of the Job that performs a single type (ADR-097); nothing while no Agent provides it. */
export function SingleTypeChoice({ entry }: { entry: SingleTypeView }) {
  const chooseJob = useMutation(api.marketing_loop.chooseJob);
  const [error, setError] = useState<string | null>(null);
  const label = SINGLE_JOB_TYPE_LABELS[entry.type];
  const chosen = entry.jobs.find((job) => job._id === entry.chosenJobId);
  if (!chosen) return null;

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
        {label} Agent
        <NativeSelect name={entry.type} className="sm:w-80" value={chosen._id} onChange={(e) => void choose(e.target.value)}>
          {entry.jobs.map((job) => (
            <option key={job._id} value={job._id}>
              {job.agentName}
            </option>
          ))}
        </NativeSelect>
      </label>
      {error ? <p role="alert" className="m-0 text-sm text-destructive">{error}</p> : null}
    </div>
  );
}
