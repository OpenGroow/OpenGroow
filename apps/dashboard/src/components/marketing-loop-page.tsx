"use client";

import { use } from "react";
import { useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import { SINGLE_JOB_TYPE_LABELS, type SingleJobType } from "@opengroow/protocol/marketing-loop";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/opengroow/page-header";
import { MarketingLoopHeader, type LoopOverview } from "@/src/components/marketing-loop-header";
import type { SingleTypeView } from "@/src/components/marketing-loop-jobs";
import { MarketingLoopPhase } from "@/src/components/marketing-loop-phase";
import { MarketingLoopSettings, type LoopSettingsView } from "@/src/components/marketing-loop-settings";

// The Marketing Loop page (ADR-097): the state of the loop, its seven phases and the Project's loop settings.

type Props = { params: Promise<{ instanceId: string }> };

type LoopView = {
  settings: LoopSettingsView;
  singleTypes: SingleTypeView[];
  pausedByMigration: Array<{ jobId: string; type: SingleJobType; agentName: string }>;
};

export function MarketingLoopPage({ params }: Props) {
  const { instanceId } = use(params);
  return <MarketingLoopContent instanceId={decodeURIComponent(instanceId)} />;
}

export function MarketingLoopContent({ instanceId }: { instanceId: string }) {
  const loop = useQuery(api.marketing_loop.get, { instanceId }) as LoopView | null | undefined;
  const overview = useQuery(api.loop_phases.get, { instanceId }) as LoopOverview | null | undefined;

  return (
    <div className="grid min-w-0 gap-8">
      <PageHeader title="Marketing Loop" description="What is set up, what runs by itself, and what needs you." />
      {loop === undefined || overview === undefined ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
      {loop && overview ? (
        <>
          <MarketingLoopHeader instanceId={instanceId} overview={overview} settings={loop.settings} />
          {loop.pausedByMigration.length > 0 ? (
            <Card className="grid gap-2 p-6">
              <p className="m-0 text-base font-semibold">Paused by the upgrade</p>
              <p className="m-0 text-sm text-muted-foreground">
                A Project now runs one Job of each of these types. These duplicates were paused:
              </p>
              <ul className="m-0 pl-5 text-sm">
                {loop.pausedByMigration.map((job) => (
                  <li key={job.jobId}>
                    {SINGLE_JOB_TYPE_LABELS[job.type]} of {job.agentName}
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}
          {overview.phases.map((phase) => (
            <MarketingLoopPhase key={phase.phase} instanceId={instanceId} view={phase} overview={overview} singleTypes={loop.singleTypes} />
          ))}
          <section aria-label="Settings" className="grid gap-3">
            <h2 className="m-0 text-xl font-semibold">Settings</h2>
            <MarketingLoopSettings instanceId={instanceId} settings={loop.settings} />
          </section>
        </>
      ) : null}
    </div>
  );
}
