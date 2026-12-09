"use client";

import { useState } from "react";
import { useMutation } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { WEEKDAYS } from "@/src/components/instance-schedules-page";
import { extractConvexErrorMessage } from "@/src/lib/convex-error";

// The recurrence of a Job, edited from the Jobs page and the Marketing Loop page.

type Unit = Doc<"jobs">["unit"];
type Recurring = Pick<Doc<"jobs">, "unit" | "dayOfWeek" | "dayOfMonth" | "hour" | "minute"> & { _id: string };

export function RecurrenceForm({ job, onDone }: { job: Recurring; onDone: () => void }) {
  const setFrequency = useMutation(api.jobs.setFrequency);
  const [unit, setUnit] = useState<Unit>(job.unit);
  const [dayOfWeek, setDayOfWeek] = useState(job.dayOfWeek ?? 1);
  const [dayOfMonth, setDayOfMonth] = useState(job.dayOfMonth ?? 1);
  const [hour, setHour] = useState(job.hour);
  const [minute, setMinute] = useState(job.minute);
  const [error, setError] = useState<string | null>(null);

  async function save(): Promise<void> {
    setError(null);
    const frequency =
      unit === "weekly"
        ? { unit, dayOfWeek, hour, minute }
        : unit === "monthly"
          ? { unit, dayOfMonth, hour, minute }
          : { unit, hour, minute };
    try {
      const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      await setFrequency({ jobId: job._id as Id<"jobs">, frequency, timezone });
      onDone();
    } catch (err: unknown) {
      setError(extractConvexErrorMessage(err, "Failed to save the recurrence."));
    }
  }

  return (
    <div className="grid gap-3 rounded-xl border border-border bg-card p-3">
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid gap-1 text-xs font-semibold text-muted-foreground">
          Repeat
          <NativeSelect name="unit" value={unit} onChange={(e) => setUnit(e.target.value as Unit)}>
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
            <option value="monthly">Monthly</option>
          </NativeSelect>
        </label>
        {unit === "weekly" ? (
          <label className="grid gap-1 text-xs font-semibold text-muted-foreground">
            Day of week
            <NativeSelect
              name="dayOfWeek"
              value={dayOfWeek}
              onChange={(e) => setDayOfWeek(Number(e.target.value))}
            >
              {WEEKDAYS.map((name, idx) => (
                <option key={name} value={idx}>
                  {name}
                </option>
              ))}
            </NativeSelect>
          </label>
        ) : null}
        {unit === "monthly" ? (
          <label className="grid gap-1 text-xs font-semibold text-muted-foreground">
            Day of month
            <Input
              name="dayOfMonth"
              type="number"
              min={1}
              max={31}
              value={dayOfMonth}
              onChange={(e) => setDayOfMonth(Math.max(1, Math.min(31, Number(e.target.value))))}
              className="w-24"
            />
          </label>
        ) : null}
        <label className="grid gap-1 text-xs font-semibold text-muted-foreground">
          Hour
          <Input
            name="hour"
            type="number"
            min={0}
            max={23}
            value={hour}
            onChange={(e) => setHour(Math.max(0, Math.min(23, Number(e.target.value))))}
            className="w-20"
          />
        </label>
        <label className="grid gap-1 text-xs font-semibold text-muted-foreground">
          Minute
          <Input
            name="minute"
            type="number"
            min={0}
            max={59}
            value={minute}
            onChange={(e) => setMinute(Math.max(0, Math.min(59, Number(e.target.value))))}
            className="w-20"
          />
        </label>
        <Button type="button" onClick={() => void save()}>
          Save
        </Button>
      </div>
      {error ? <p className="m-0 text-sm text-destructive">{error}</p> : null}
    </div>
  );
}
