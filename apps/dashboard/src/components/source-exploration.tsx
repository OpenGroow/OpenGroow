"use client";

import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { useQuery } from "convex/react";
import type { FunctionArgs } from "convex/server";
import { api } from "@convex/_generated/api";
import type { SourceStatus } from "@/src/components/source-status-pill";
import { SearchField } from "@/components/opengroow/filter-bar";
import { NativeSelect } from "@/components/ui/native-select";
import { useSourceFilterOptions } from "@/src/hooks/use-source-filter-options";
import { agentLabel } from "@/src/lib/mission-type";
import { formatCount, formatRate, type SourcePerformance } from "@/src/lib/source-performance";

// Exploring Sources (ADR-102): the sort and the filters are applied by the server across the whole library. A page is
// bounded in rows read, so a filter that matches few Sources can return short or empty pages before the end: the list
// keeps loading until it has a page's worth of rows or the server says it is done. A search of the summaries comes by
// relevance, with the same filters: the sort is disabled while it is active.

export type SourceExploration = Omit<FunctionArgs<typeof api.sources.listByInstance>, "instanceId" | "paginationOpts">;
export type SourceSort = NonNullable<SourceExploration["sort"]>;

const SEARCH_DELAY_MS = 250;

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
  exploration.status !== undefined ||
  exploration.sourceId !== undefined ||
  exploration.templateId !== undefined ||
  exploration.search !== undefined;

/** "all" in a select is the filter left out. */
function choice<T extends string>(value: string): T | undefined {
  return value === "all" ? undefined : (value as T);
}

function withChoice(exploration: SourceExploration, key: keyof SourceExploration, value: string | undefined): SourceExploration {
  const next = { ...exploration };
  // A blank search is no search: the server trims it too.
  if (value === undefined || value.trim() === "" || (key === "sort" && value === "collected")) delete next[key];
  else Object.assign(next, { [key]: value });
  return next;
}

/** The summary search field, the sort and the filter selects. The platforms are the Source types the Project's Templates declare one for. */
export function SourceExplorationControls({
  instanceId,
  value,
  onChange,
  className,
}: {
  instanceId: string;
  value: SourceExploration;
  onChange: Dispatch<SetStateAction<SourceExploration>>;
  className: string;
}) {
  const [searchInput, setSearchInput] = useState(value.search ?? "");
  const search = searchInput.trim() || undefined;
  useEffect(() => {
    if (search === value.search) return;
    if (search === undefined) {
      onChange((previous) => withChoice(previous, "search", undefined));
      return;
    }
    const timer = window.setTimeout(() => {
      onChange((previous) => withChoice(previous, "search", search));
    }, SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [search, value.search, onChange]);

  const platforms = useQuery(api.source_platforms.forInstance, { instanceId }) ?? [];
  const agents = useQuery(api.project_agents.listByInstance, { instanceId }) ?? [];
  const sourceIds = useSourceFilterOptions(instanceId, "sourceId");
  const storedTemplateIds = useSourceFilterOptions(instanceId, "templateId");
  const namesByType = new Map(platforms.map((platform) => [platform.sourceId, platform.name]));
  for (const sourceId of sourceIds) {
    if (!namesByType.has(sourceId)) namesByType.set(sourceId, sourceId);
  }
  const types = [...namesByType.entries()];
  // Two Source types of the same platform would read the same: the type tells them apart.
  const typeLabel = ([sourceId, name]: [string, string]) =>
    types.filter(([, other]) => other === name).length > 1 ? `${name} (${sourceId})` : name;
  const templateIds = [...new Set([...agents.map((agent) => agent.templateId), ...storedTemplateIds])].sort();
  return (
    <>
      <SearchField
        label="Search summaries"
        placeholder="Search summaries"
        className="sm:w-56"
        value={searchInput}
        onChange={setSearchInput}
      />
      <NativeSelect aria-label="Sort sources" title={search === undefined ? undefined : "Search results come by relevance"} disabled={search !== undefined} className={className} value={value.sort ?? "collected"} onChange={(event) => onChange(withChoice(value, "sort", event.target.value))}>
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
