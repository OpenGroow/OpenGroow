"use client";

import { use, useState } from "react";
import Link from "next/link";
import { useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/opengroow/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { NativeSelect } from "@/components/ui/native-select";
import { formatSourceDate } from "@/src/components/source-status-pill";
import { useAssignSource } from "@/src/components/creative-family-source-actions";
import { isActiveFamily, sourceTitle } from "@/src/lib/creative-library";
import { FormatBadge, SourceThumbnail, useSourcePlatforms, useThumbnailRequests } from "@/src/components/source-visuals";
import { isFiltered, SourceExplorationControls, SourceViews, type SourceExploration } from "@/src/components/source-exploration";
import { useExploredSources } from "@/src/hooks/use-explored-sources";
import { FamilySuggestionBanner, SuggestFamiliesButton } from "@/src/components/family-suggestion";

// Sources that belong to no Creative Family, each with a family picker (ADR-082), with the sorts and filters of All
// Sources (ADR-102). The ticked Sources are the batch of a Family Suggestion (ADR-103), the default batch otherwise.

const PAGE_SIZE = 25;

type Props = { params: Promise<{ instanceId: string }> };

export function CreativeUnclassifiedPage({ params }: Props) {
  const { instanceId } = use(params);
  return <CreativeUnclassifiedContent instanceId={decodeURIComponent(instanceId)} />;
}

export function CreativeUnclassifiedContent({ instanceId }: { instanceId: string }) {
  const families = useQuery(api.creative_families.list, { instanceId });
  const [exploration, setExploration] = useState<SourceExploration>({});
  const { results, loading, hasMore, loadingMore, loadMore } = useExploredSources(
    api.creative_families.listUnclassified,
    { instanceId, ...exploration },
    PAGE_SIZE,
  );
  const { assign, error } = useAssignSource(instanceId);
  const platformFor = useSourcePlatforms(instanceId);
  useThumbnailRequests(instanceId, results);
  const destinations = (families ?? []).filter(isActiveFamily);
  const [selected, setSelected] = useState<string[]>([]);
  const toggle = (id: string) => setSelected((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));

  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-8">
      <div className="grid gap-4">
        <Link
          href={`/projects/${encodeURIComponent(instanceId)}/library`}
          className="flex w-fit items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" />
          Creative Library
        </Link>
        <PageHeader
          title="Unclassified Sources"
          description="Sources that belong to no Creative Family yet."
          action={<SuggestFamiliesButton instanceId={instanceId} selected={selected} onStarted={() => setSelected([])} />}
        />
        <FamilySuggestionBanner instanceId={instanceId} />
      </div>
      {error ? <p role="alert" className="m-0 text-sm text-destructive">{error}</p> : null}
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap lg:justify-end">
        <SourceExplorationControls instanceId={instanceId} value={exploration} onChange={setExploration} className="h-11 sm:w-44" />
      </div>
      {loading ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : results.length === 0 ? (
        <p className="text-sm text-muted-foreground">{isFiltered(exploration) ? "No Sources match these filters." : "No unclassified Sources."}</p>
      ) : (
        <ul className="grid gap-3">
          {results.map((source) => (
            <li key={source._id}>
              <Card className="flex flex-col gap-4 px-5 py-3 lg:flex-row lg:items-center">
                <div className="flex min-w-0 flex-1 items-center gap-4">
                  <Checkbox aria-label={`Select ${sourceTitle(source)}`} checked={selected.includes(source._id)} onCheckedChange={() => toggle(source._id)} />
                  <SourceThumbnail source={source} className="size-20" />
                  <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1">
                    <Link
                      href={`/projects/${encodeURIComponent(instanceId)}/sources/${encodeURIComponent(source._id)}`}
                      className="w-fit max-w-full truncate text-base font-semibold text-foreground"
                    >
                      {sourceTitle(source)}
                    </Link>
                    <div className="flex flex-wrap items-center gap-3">
                      <FormatBadge source={source} platform={platformFor(source)} />
                      <SourceViews performance={source.performance} sort={exploration.search ? undefined : exploration.sort} />
                      <span className="text-sm text-muted-foreground tabular-nums">{formatSourceDate(source.createdAt)}</span>
                    </div>
                  </div>
                </div>
                <NativeSelect
                  aria-label={`Family for ${sourceTitle(source)}`}
                  className="h-11 lg:w-56"
                  value=""
                  onChange={(event) => {
                    const familyId = event.target.value;
                    if (!familyId) return;
                    assign(source._id, familyId);
                  }}
                >
                  <option value="">Choose a family…</option>
                  {destinations.map((family) => (
                    <option key={family._id} value={family._id}>
                      {family.name}
                    </option>
                  ))}
                </NativeSelect>
              </Card>
            </li>
          ))}
        </ul>
      )}
      {hasMore ? (
        <Button type="button" variant="outline" className="w-fit justify-self-end" disabled={loadingMore} onClick={loadMore}>
          Load more
        </Button>
      ) : null}
    </div>
  );
}
