"use client";

import { useEffect } from "react";
import { usePaginatedQuery } from "convex/react";
import { api } from "@convex/_generated/api";

const PAGE_SIZE = 30;

export function useSourceFilterOptions(instanceId: string, field: "sourceId" | "templateId"): string[] {
  const { results, loadMore, status } = usePaginatedQuery(api.sources.filterOptions, { instanceId, field }, { initialNumItems: PAGE_SIZE });
  useEffect(() => {
    if (status === "CanLoadMore") loadMore(PAGE_SIZE);
  }, [status, loadMore]);
  return results;
}
