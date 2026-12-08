"use client";

import type { PlanningOptions } from "@opengroow/protocol/content-planning-config";

/** The formats one of the Project's Mission types declares but none can produce, with why (issue #356). */
export function UnavailableFormats({ unavailable }: { unavailable: PlanningOptions["unavailable"] }) {
  if (!unavailable || unavailable.length === 0) return null;
  return (
    <ul className="m-0 grid list-none gap-2 p-0 text-sm text-muted-foreground">
      {unavailable.map(({ format, reasons }) => (
        <li key={format} className="grid gap-1">
          <span className="font-medium">{format} is unavailable</span>
          {reasons.map((reason) => (
            <span key={reason}>{reason}</span>
          ))}
        </li>
      ))}
    </ul>
  );
}
