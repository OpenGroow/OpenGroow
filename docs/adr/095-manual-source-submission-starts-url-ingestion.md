# ADR-095: A manual Source submission starts URL ingestion, and an Enrichment Agent analyses publications

**Status:** Accepted

## Context

Users need to add a specific social publication as a Source by pasting its URL. Until now a Source is written by a SourceJob from an Agent's own material, and the same SourceJob hands off the long-running analysis of a publication (ADR-051). A URL submitted by a user has no such material, and must not require an Agent that engages on social networks. The Source Agent only scores Sources. ADR-065 forbids the engine from depending on a particular private analysis service.

## Decision

- **Ingesting and analysing are two responsibilities.** Whatever brings a publication (a manual submission, a SourceJob) writes the Source in `processing`. An **Enrichment Agent** completes it.
- An Enrichment Agent is any Agent Template that declares the `source_enrichment` Job. OpenGroow recognises it by that declaration, never by its name; a Project has at most one active: activating a second one is refused, as is a Template version that would turn an active Agent into a second one. The analysis server, its address and its key belong to that Template and its configuration, so another user can bring another one.
- It is a system Template installed and activated by the user, since it needs a key.
- The Job runs on a daily recurrence, and immediately on a manual submission. A Run analyses one publication at a time and chains until nothing is waiting.
- A transient failure is retried up to three times, without delay, the publications with the fewest attempts going first; after that the Source is `failed`, with its reason, and can be retried from its detail.
- The social publication Source types are declared by the Source Agent Template, present in every Project (ADR-057). Another Template can write Sources of those types: it names them in `sharedSources` with its own ingestion instructions. The Source keeps its writer, resolves its declaration from the writer first and the Source Agent second, and a publication of these types is one Source across the Project.
- A SourceJob only writes publications of these types. A Template published earlier, which declares such a type with its own analysis, keeps its declaration but not its analysis: its handoff or completion is ignored, and its Sources, including those already waiting, go to the Enrichment Agent.
- A manual submission asks only for the URL, creates no Mission (ADR-089), and deduplicates by publication across the Project.
- Without an active Enrichment Agent, **Add source** says what to activate, and Sources brought by SourceJobs wait in `processing`. It also refuses a publication type the Enrichment Agent has no analysis contract for.
- The Enrichment Agent's Template declares one external job contract (`externalJobsBySource`) per publication type, without declaring the type. Its result only adds to the stored Source: the writer, URL and capture time stay.
- Pausing the Job stops its daily recurrence only: a submission or a retry still starts it. A cancelled Run ends the chain and counts no attempt; the dashboard offers no control to stop a Job Run.
- The `source_enrichment` Job is not reserved to the `@opengroow` scope. The contract a Template follows is in [TEMPLATE_DEVELOPMENT.md](../TEMPLATE_DEVELOPMENT.md).

## Considered options

- **Process the submission with the Agent that declares the platform.** Rejected: it makes a manual submission depend on a social engagement Agent and its configuration.
- **Let OpenGroow call the analysis server itself.** Rejected: the engine would carry one service's tools and result shape, and a second place for server settings.
- **Add the analysis to the Source Agent.** Rejected: it needs no configuration today and activates by itself; a required key would end that.
- **Keep enrichment as the second phase of each SourceJob.** Rejected: every producing Template would repeat the same analysis, server and key.

## Consequences

- Amends ADR-051: enrichment is no longer the second phase of the SourceJob that wrote the Source.
- A Template that produces social publications no longer needs an analysis server or key.
- Each analysis costs an Agent session.
