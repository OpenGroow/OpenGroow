# ADR-102: Source Performance is a projection of a Source's collected metrics, kept by OpenGroow and indexed for a few sorts

**Status:** Proposed

## Context

A social Source carries the counts its Agent collected (`viewCount`, `likeCount`, `commentCount`, `shareCount`, `saveCount`). They are stored inside `analysis`, whose schema each Template declares (ADR-051). Convex cannot index fields of a value it does not know the shape of, so today the Sources page sorts only the rows it has already loaded. Its filters (status, Agent, platform, search) are also applied in the browser, so they are wrong as soon as there is more than one page.

The users need to find posts with interesting observed performance across their whole Source library, without OpenGroow claiming that one post is better than another (ADR-101).

## Decision

- **One projection, one function.** `performance` is stored on the Source next to `analysis`. It holds the known counts and the rates derived from them: Engagement Rate, Share Rate, Save Rate, Comment Rate and Like Rate. One pure function computes it from `analysis`. OpenGroow writes it whenever it writes `analysis`: at ingestion, at the end of an Enrichment and for a manual submission. A migration fills it on existing Sources. It is never a second source of truth: `analysis` stays the record, and an Agent never writes or computes a rate.
- **Collected counts are not rewritten.** An Enrichment reads them and may fill one that is not stored yet, by copying it from its analysis output (the only source of counts for a manual submission). It never changes a stored count. OpenGroow enforces this when it merges the result.
- **Missing is not zero.** A count that was not collected is absent, never `0`. A rate exists only when `views > 0` and its count is known. The **Engagement Rate is strict**: it needs views and all four interactions (likes, comments, shares, saves). It is never computed over a subset, never capped at 100 %, and it is not a score. Rates are stored as fractions and shown as percentages.
- **Five sorts, all descending.** Recently collected (`createdAt`, the default, on its existing index), Most viewed, Highest Engagement Rate, Highest Share Rate and Highest Save Rate. Each performance sort has one index `[instanceId, ownerId, performance.<key>]`. A Source without the value sorts last. The other counts and rates are shown but cannot be used as a sort. The view count stays visible on every row, so that a rate is read against its audience size.
- **Filters on the server.** Status, platform (the Source type) and Agent filter the paginated query on the index of the selected sort. Each page is bounded with `maximumRowsRead` and `maximumBytesRead`. A selective filter can return a short or empty page that is not the end: the list keeps loading until the query says it is done.
- **Search on the summary only.** A Convex `searchIndex` on `marketing.summary`, with the same filters, returns results by relevance. While a search is active, the sort is disabled, and the page states what the search covers.
- **Collected and Observed.** `createdAt` is when OpenGroow collected the Source. `capturedAt` is when its metrics were observed. Performance is always shown with its Observed date.

## Considered options

- **Compute rates at read time.** Rejected: a sort over the whole library cannot be indexed.
- **An index for every count and rate.** Rejected: ten indexes are written on every Source for sorts nobody asked for.
- **Sort a bounded scan of recent Sources on the server.** Rejected: a Source can weigh tens of kilobytes (`raw`), which limits the scan to a few hundred rows and makes the order depend on it.
- **An Engagement Rate over the interactions available.** Rejected: rates built from different interactions would be sorted together as if they were comparable.

## Consequences

- The `sources` table gains four indexes and one search index.
- The dashboard, the Creative Family statistics and the MCP planning and generation tools read `performance` and compute nothing themselves.
- The publication date of the original post is not known (no field holds it), so it cannot be sorted or filtered on; its normalization at ingestion is a separate piece of work.
