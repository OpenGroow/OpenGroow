# ADR-095: A manual Source submission starts URL ingestion without a Social Engagement Mission

**Status:** Accepted

## Context

Users need to add a specific social publication as a Source by pasting its URL. The existing SourceJob starts from completed Mission Runs of an Agent, then normalizes the Agent's observations and may hand a Source off to an asynchronous enrichment. Requiring a Social Engagement Agent would couple a user-submitted URL to an Agent and its `engage` Mission, even though the user is only asking OpenGroow to analyze the publication.

## Decision

- The Sources page has one primary **Add source** action at the upper right. It opens a modal that accepts one publication URL; the URL is the only user-provided input.
- A dedicated manual intake starts processing from that URL. It does not require the user to select a Social Engagement Agent and does not create or run an `engage` Mission.
- The URL is resolved against declared Source Platforms; only recognized publication URLs are processed. The processor fetches and normalizes the available content into the existing common marketing representation and origin-specific Source Analysis.
- A new Source appears immediately with status `processing`. If its declaration requires asynchronous enrichment, the existing enrichment handoff and completion behavior applies. Once it is `ready`, the existing Source scoring Job handles it.
- A publication that cannot be accessed fails with a visible reason. A failed manual submission can be retried immediately from the Source detail.
- Manual submissions deduplicate by publication across the Project. Submitting a URL already represented in that Project does not create another Source.
- The Source remains inspiration only; submission never creates a Mission from it (ADR-089).

## Considered options

- **Reuse the Social Engagement Agent's SourceJob as the entry point.** Rejected: the existing SourceJob consumes completed Mission Runs and would require an Agent even though URL submission is not an `engage` task.
- **Create a Mission for each pasted URL.** Rejected: Source ingestion is background processing, not reviewable work requested of an Agent, and no Mission should be created from a Source.

## Consequences

- The existing Source schema, enrichment lifecycle, status display and scoring remain the domain pipeline for manually submitted URLs.
- OpenGroow gains a user-triggered intake path alongside the scheduled SourceJob path. The manual path must preserve ownership, Source validation and declared-platform URL restrictions.
- Project-level deduplication prevents a post submitted manually from being duplicated by a later SourceJob run.
