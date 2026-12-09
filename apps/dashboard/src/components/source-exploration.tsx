"use client";

import { useEffect, useState } from "react";
import { usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReference } from "convex/server";
import { api } from "@convex/_generated/api";
import { NativeSelect } from "@/components/ui/native-select";
import { agentLabel } from "@/src/lib/mission-type";
import { formatCount, formatRate, type SourcePerformance } from "@/src/lib/source-performance";

// Exploring Sources (ADR-102): the sort and the filters are applied by the server across the whole library. A page is
// bounded in rows read, so a filter that matches few Sources can return short or empty pages before the end: the list
// keeps loading until it has a page's worth of rows or the server says it is done.

export type SourceSort = "collected" | "views" | "engagementRate" | "shareRate" | "saveRate";
type SourceStatus = "processing" | "ready" | "failed" | "unavailable";

/** What the server is asked for; a filter left out matches everything. */
export type SourceExploration = { sort?: SourceSort; status?: SourceStatus; sourceId?: string; templateId?: string };

const SORTS: ReadonlyArray<{ id: SourceSort; label: string; rate?: { key: keyof SourcePerformance; label: string } }> = [
  { id: "collected", label: "Recently collected" },
  { id: "views", label: "Most viewed" },
  { id: "engagementRate", label: "Highest Engagement Rate", rate: { key: "engagementRate", label: "Engagement Rate" } },
  { id: "shareRate", label: "Highest Share Rate", rate: { key: "shareRate", label: "Share Rate" } },
  { id: "saveRate", label: "Highest Save Rate", rate: { key: "saveRate", label: "Save Rate" } },
];

const STATUSES: ReadonlyArray<{ id: SourceStatus; label: string }> = [
  { id: "processing", label: "Processing" },
  { id: "ready", label: "Ready" },
  { id: "failed", label: "Failed" },
  { id: "unavailable", label: "Unavailable" },
];

export const isFiltered = (exploration: SourceExploration): boolean =>
  exploration.status !== undefined || exploration.sourceId !== undefined || exploration.templateId !== undefined;

/** "all" in a select is the filter left out. */
function choice<T extends string>(value: string): T | undefined {
  return value === "all" ? undefined : (value as T);
}

function withChoice(exploration: SourceExploration, key: keyof SourceExploration, value: string | undefined): SourceExploration {
  const next = { ...exploration };
  if (value === undefined || (key === "sort" && value === "collected")) delete next[key];
  else Object.assign(next, { [key]: value });
  return next;
}

/** The sort and filter selects. The platforms are the Source types the Project's Templates declare one for. */
export function SourceExplorationControls({
  instanceId,
  value,
  onChange,
  className,
}: {
  instanceId: string;
  value: SourceExploration;
  onChange: (next: SourceExploration) => void;
  className: string;
}) {
  const platforms = (useQuery(api.source_platforms.forInstance, { instanceId }) ?? []) as Array<{ sourceId: string; name: string }>;
  const agents = (useQuery(api.project_agents.listByInstance, { instanceId }) ?? []) as Array<{ templateId: string }>;
  const types = [...new Map(platforms.map((platform) => [platform.sourceId, platform.name])).entries()];
  // Two Source types of the same platform would read the same: the type tells them apart.
  const typeLabel = ([sourceId, name]: [string, string]) =>
    types.filter(([, other]) => other === name).length > 1 ? `${name} (${sourceId})` : name;
  const templateIds = [...new Set(agents.map((agent) => agent.templateId))].sort();
  return (
    <>
      <NativeSelect aria-label="Sort sources" className={className} value={value.sort ?? "collected"} onChange={(event) => onChange(withChoice(value, "sort", event.target.value))}>
        {SORTS.map((sort) => (
          <option key={sort.id} value={sort.id}>{sort.label}</option>
        ))}
      </NativeSelect>
      <NativeSelect aria-label="Filter by status" className={className} value={value.status ?? "all"} onChange={(event) => onChange(withChoice(value, "status", choice(event.target.value)))}>
        <option value="all">All statuses</option>
        {STATUSES.map((status) => (
          <option key={status.id} value={status.id}>{status.label}</option>
        ))}
      </NativeSelect>
      <NativeSelect aria-label="Filter by platform" className={className} value={value.sourceId ?? "all"} onChange={(event) => onChange(withChoice(value, "sourceId", choice(event.target.value)))}>
        <option value="all">All platforms</option>
        {types.map((type) => (
          <option key={type[0]} value={type[0]}>{typeLabel(type)}</option>
        ))}
      </NativeSelect>
      <NativeSelect aria-label="Filter by agent" className={className} value={value.templateId ?? "all"} onChange={(event) => onChange(withChoice(value, "templateId", choice(event.target.value)))}>
        <option value="all">All agents</option>
        {templateIds.map((templateId) => (
          <option key={templateId} value={templateId}>{agentLabel(templateId)}</option>
        ))}
      </NativeSelect>
    </>
  );
}

/**
 * A paginated Source list explored with `exploration`. `loading` is true while nothing is shown yet but the server
 * has not said it is done: an empty page before the end is never "no results".
 */
export function useExploredSources<Row>(
  query: FunctionReference<"query">,
  args: Record<string, unknown>,
  pageSize: number,
): { results: Row[]; loading: boolean; hasMore: boolean; loadingMore: boolean; loadMore: () => void } {
  const { results, status, loadMore } = usePaginatedQuery(query, args, { initialNumItems: pageSize }) as {
    results: Row[];
    status: string;
    loadMore: (numItems: number) => void;
  };
  // The rows wanted on screen; reset when the sort or a filter changes (the query starts over).
  const key = JSON.stringify(args);
  const [wanted, setWanted] = useState({ key, rows: pageSize });
  const wantedRows = wanted.key === key ? wanted.rows : pageSize;
  useEffect(() => {
    if (status === "CanLoadMore" && results.length < wantedRows) loadMore(pageSize);
  }, [status, results.length, wantedRows, loadMore, pageSize]);
  return {
    results,
    loading: status === "LoadingFirstPage" || (results.length === 0 && status !== "Exhausted"),
    hasMore: status === "CanLoadMore" || status === "LoadingMore",
    loadingMore: status === "LoadingMore",
    loadMore: () => {
      setWanted({ key, rows: results.length + pageSize });
      loadMore(pageSize);
    },
  };
}

/** The views of a Source, always shown so a rate reads against its audience, and the rate it is sorted by. */
export function SourceViews({ performance, sort }: { performance?: SourcePerformance; sort?: SourceSort }) {
  const rate = SORTS.find((entry) => entry.id === sort)?.rate;
  const rateValue = rate ? performance?.[rate.key] : undefined;
  return (
    <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground tabular-nums">
      <span>{performance?.views === undefined ? "Views unknown" : `${formatCount(performance.views)} views`}</span>
      {rate && rateValue !== undefined ? <span>{`${rate.label} ${formatRate(rateValue)}`}</span> : null}
    </span>
  );
}
