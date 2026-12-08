"use client";

import Link from "next/link";
import { useState } from "react";
import { ExternalLink, Play } from "lucide-react";
import { useMutation } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/opengroow/status-badge";
import type { PlannedContentView } from "@/src/components/content-plan-types";
import { refusalMessage } from "@/src/lib/convex-error";

// The production of an approved Planned Content (ADR-100): its Mission, or the action that creates it and the reason
// the last attempt was refused.

const FIXES = {
  agent: { path: "agents", label: "Open Agents" },
  publisher: { path: "publishers", label: "Open Publishers" },
  recipe: { path: "recipes", label: "Open Recipes" },
  template_update: { path: "agents", label: "Update the Agent" },
} as const;

export function ContentProduction({ content }: { content: PlannedContentView }) {
  const start = useMutation(api.production_start.start);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const project = `/projects/${encodeURIComponent(content.instanceId)}`;
  const { production, startError, missionDeleted } = content;

  if (production && !missionDeleted) {
    return (
      <Link href={`${project}/missions/${production.missionId}`} className="flex w-fit items-center gap-2 text-sm underline">
        <ExternalLink aria-hidden="true" className="size-4" />
        Open Mission
      </Link>
    );
  }

  const startProduction = async () => {
    setError(null);
    setStarting(true);
    try {
      // A refused creation is recorded on the content, so it shows through `startError`.
      await start({ contentId: content._id as Id<"plannedContents"> });
    } catch (caught) {
      setError(refusalMessage(caught, "Production could not be started."));
    } finally {
      setStarting(false);
    }
  };
  const fix = startError?.fix ? FIXES[startError.fix] : null;
  // Nothing starts automatically after the publication date; a deleted Mission was not missed.
  const missed = !production && content.publicationAt <= Date.now();

  return (
    <div className="grid justify-items-start gap-2">
      {missionDeleted ? <StatusBadge tone="neutral" label="Mission deleted" /> : null}
      {missed ? <StatusBadge tone="warning" label="Missed" /> : null}
      <Button type="button" size="sm" disabled={starting} onClick={() => void startProduction()}>
        <Play aria-hidden="true" />
        Start production
      </Button>
      {error ?? startError ? (
        <p role="alert" className="m-0 text-sm text-destructive">
          {error ?? startError!.message}{" "}
          {!error && fix ? (
            <Link href={`${project}/${fix.path}`} className="underline">
              {fix.label}
            </Link>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}
