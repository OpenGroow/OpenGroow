"use client";

import { useEffect, useState } from "react";
import { usePaginatedQuery, type PaginatedQueryArgs, type PaginatedQueryItem, type PaginatedQueryReference } from "convex/react";

// Exploring Sources (ADR-102): a page is bounded in rows read, so a filter that matches few Sources can return short
// or empty pages before the end. The list keeps loading until it has a page's worth of rows or the server is done.

/**
 * A paginated Source list explored with `args`. `loading` is true while nothing is shown yet but the server
 * has not said it is done: an empty page before the end is never "no results".
 */
export function useExploredSources<Query extends PaginatedQueryReference>(
  query: Query,
  args: PaginatedQueryArgs<Query>,
  pageSize: number,
): { results: PaginatedQueryItem<Query>[]; loading: boolean; hasMore: boolean; loadingMore: boolean; loadMore: () => void } {
  const { results, status, loadMore } = usePaginatedQuery(query, args, { initialNumItems: pageSize });
  // The rows wanted on screen; reset when the sort or a filter changes (the query starts over).
  const key = JSON.stringify(args);
  const [wanted, setWanted] = useState({ key, rows: pageSize });
  const searching = "search" in args && Boolean(args.search);
  const wantedRows = searching ? 1 : wanted.key === key ? wanted.rows : pageSize;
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
