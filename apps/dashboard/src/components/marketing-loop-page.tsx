"use client";

import { use } from "react";
import { useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import { SINGLE_JOB_TYPE_LABELS, type SingleJobType } from "@opengroow/protocol/marketing-loop";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/opengroow/page-header";
import { MarketingLoopAutomation } from "@/src/components/marketing-loop-automation";
import { MarketingLoopJobs, type SingleTypeView } from "@/src/components/marketing-loop-jobs";
import { MarketingLoopSettings, type LoopSettingsView } from "@/src/components/marketing-loop-settings";

// The Marketing Loop page (ADR-097): the Project's loop settings and the Job that performs each single type.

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

  return (
    <div className="grid min-w-0 gap-8">
      <PageHeader title="Marketing Loop" description="What runs by itself, when your contents are published, and which Agent does each step." />
      {loop === undefined ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
      {loop ? (
        <>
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
          <MarketingLoopAutomation instanceId={instanceId} settings={loop.settings} />
          <section aria-label="Settings" className="grid gap-3">
            <h2 className="m-0 text-xl font-semibold">Settings</h2>
            <MarketingLoopSettings instanceId={instanceId} settings={loop.settings} />
          </section>
          <section aria-label="Agents" className="grid gap-3">
            <h2 className="m-0 text-xl font-semibold">Agents</h2>
            <MarketingLoopJobs instanceId={instanceId} singleTypes={loop.singleTypes} />
          </section>
        </>
      ) : null}
    </div>
  );
}
