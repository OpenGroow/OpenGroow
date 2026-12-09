# ADR-101: Source Scoring is removed; a Source is an observation, its relevance is decided at discovery, and the user can correct its marketing representation

**Status:** Proposed

## Context

Source Scoring (ADR-052) comes from a product in which OpenGroow collected external posts, ranked them and picked the best one to reproduce. It was quality control for that automation: an LLM gave every `ready` Source three rubric scores (`productFit`, `replicability`, `creativeStrength`), and a daily job combined them with an `engagementScore` into a `replicationScore` that selected the post to produce.

That product is gone. ADR-089 removed production from a Source, and the daily engagement and replication job is no longer scheduled. Only the rubric Job still runs. Its output is now used only to order lists: `list_sources` (Content Planning), `list_generation_sources` (Recipe Generation), and the Sources page, whose default tab and sort are "Scored" and "Highest score". These orders also promote old Sources, the only ones that have a `replicationScore`. ADR-097 already lists `source_scoring` as optional and planned for removal.

OpenGroow now treats Sources as marketing intelligence: observations that help a business understand its market, audience, messaging and creative opportunities. A judgment of their overall quality or replication potential has no consumer left.

## Decision

- **No Source Scoring.** The `source_scoring` Job type, its runner, its dispatch path, its Marketing Loop slot and the rubric, engagement and replication scores are removed, together with the dead daily ranking code. No score replaces them, LLM-made or deterministic. The only performance OpenGroow shows is the objective Source Performance of ADR-102.
- **Relevance is decided when a Source is collected, not measured afterwards.** A Source collected automatically is relevant because the Agent that discovered it chose it with the Project's Brand Core in mind. That Brand Core is already in every Mission's context (ADR-018). A Source added manually is relevant because the user chose it. A Source can be relevant for its creative interest even without a direct link to the product.
- **Creative judgment stays qualitative.** The interest that `creativeStrength` tried to express as a number is carried by the Enrichment's text. One new optional field of the marketing representation, the **Performance Hypothesis**, states which factors may explain how the post performed. It is presented as a hypothesis, not a demonstrated cause.
- **The user can correct the marketing representation.** An Enrichment's analysis is a hypothesis. The user edits the fields of the marketing representation in place. OpenGroow records which fields were corrected, and a later Enrichment, a retry included, never overwrites them. There is one reference version of the intelligence: no correction layer merged at read time, no history, no restoring the AI value. Fields of the Source Analysis, which belong to the Template, are not editable in this version, and observed facts (metrics, URL, account, caption) never are.
- **Retired, not guarded.** `source_scoring` leaves the Job runners and the reserved Job types. An installed Template version that still declares it is handled like `source_routing` after ADR-089: the sync creates no Job for a type without a runner. No list of retired types and no publication check is added.
- **Neutral order.** Wherever a list was ordered by score, it is now ordered by collection or capture date, newest first. A performance order is only applied when the user asks for it (ADR-102).

## Considered options

- **Keep the scores as optional signals.** Rejected: subjective numbers shown next to objective ones would read as a quality ranking, and they cost one LLM execution per Source.
- **Replace them with a deterministic composite.** Rejected: any weighting is a hidden opinion of what "good" means. It has the same problem as the old `replicationScore`.
- **Move Product Fit into the discovering Agent as a stored score.** Rejected: the discovery decision already expresses relevance, and storing it would bring the score back under another name.
- **A correction layer kept beside the AI analysis.** Rejected: every consumer of the marketing representation would need a merging accessor, and versioning is not needed.

## Consequences

- Supersedes the scoring half of ADR-052; its routing half was already removed by ADR-089. The Source Agent Template keeps only the shared Source type declarations of ADR-095.
- Amends ADR-097: Understand holds only `source_enrichment`, and the single Job types are `strategic_review`, `content_planning` and `source_enrichment`.
- Amends ADR-095: an Enrichment adds to the stored Source except the marketing fields the user corrected.
- ADR-082 is unchanged. Its tolerance of a `creativeFamily` in a scoring result disappears together with scoring.
- A migration cancels in-flight scoring Runs, deletes the `source_scoring` Jobs and their Marketing Loop choice, and clears the stored scores. A later deployment removes the fields from the schema.
- A post an Agent liked is still the Source it collects. Separating "engage with this post" from "collect this post" is left for later.
