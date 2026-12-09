"use client";

import { useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { LoopOutcomes, LoopPhaseView } from "@opengroow/protocol/loop-view";
import { useInstalledPublishers } from "@/src/hooks/use-installed-publishers";
import { useProjectManifests } from "@/src/hooks/use-project-manifests";
import { PackageLogo } from "@/src/components/package-logo";
import { SingleTypeChoice, type SingleTypeView } from "@/src/components/marketing-loop-jobs";

// "Powered by": the Agents and integrations of a Loop phase, and the choice of the one that performs each single type.

export type ImageOf = (name: string) => string | undefined;

/**
 * The image of a performer: its Agent's, or the logo of its Publisher or Analytics Adapter. Read by the page, so that
 * choosing another phase does not read them again.
 */
export function useImageOf(instanceId: string, outcomes: LoopOutcomes | null | undefined): ImageOf {
  const { manifests } = useProjectManifests(instanceId);
  const agentImages = useQuery(api.template_images.agentImages, { projectId: instanceId });
  const publishers = useInstalledPublishers();
  return (name: string): string | undefined => {
    const templateId = manifests.find((manifest) => manifest.name === name)?.id;
    return (
      (templateId ? agentImages?.[templateId] : undefined) ??
      publishers?.find((publisher) => publisher.name === name)?.icon ??
      outcomes?.measure.providers.find((provider) => provider.name === name)?.icon
    );
  };
}

type Props = { view: LoopPhaseView; imageOf: ImageOf; singleTypes: SingleTypeView[] };

export function MarketingLoopAgents({ view, imageOf, singleTypes }: Props) {
  // A choice only exists where several Agents provide the same single type.
  const choices = singleTypes.filter((entry) => entry.phase === view.phase && entry.jobs.length > 1);
  const performers = [...new Set(view.operations.flatMap((operation) => operation.performers))];
  return (
    <div className="grid gap-4">
      <h3 className="m-0 text-xs font-semibold tracking-wide text-muted-foreground uppercase">Powered by</h3>
      {performers.length > 0 ? (
        <ul className="m-0 flex list-none flex-wrap gap-2 p-0 text-sm">
          {performers.map((name) => (
            <li key={name} className="flex max-w-full items-center gap-2 rounded-full bg-background/60 py-2 pr-4 pl-2.5">
              <PackageLogo icon={imageOf(name)} name={name} className="size-6 shrink-0 rounded-full object-cover" />
              <span className="truncate">{name}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 text-sm text-muted-foreground">No Agent or integration yet</p>
      )}
      {choices.map((entry) => (
        <SingleTypeChoice key={entry.type} entry={entry} />
      ))}
    </div>
  );
}
