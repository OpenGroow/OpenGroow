# ADR-098: `strategic_review` and `content_planning` are open to any Template

**Status:** Proposed

## Context

The `@opengroow` scope reserves `source_ingestion`, `source_scoring`, `strategic_review` and `content_planning` so that a community package cannot capture a Project's Sources. A Strategy Agent can therefore not be replaced outside self-hosting, although the Marketing Loop relies on Agents being interchangeable. `source_enrichment` is already open (ADR-095).

## Decision

- `strategic_review` and `content_planning` leave the reserved list. `source_ingestion`, `source_scoring` and the `system` category stay reserved.
- A Template declaring one of the two must declare the Internal MCP tools and the context provider that Job needs; installation refuses it otherwise, naming what is missing.
- The result contract is the one of ADR-085 and ADR-086. OpenGroow validates every result and writes it; the Agent writes nothing (ADR-080).
- A third-party Agent becomes the Project's Job only by the user's explicit choice (ADR-097).

## Considered options

- **Keep the reservation.** Rejected: interchangeability would exist only for self-hosted installations.
- **Open every reserved Job type.** Rejected: ingestion and scoring are what the reservation protects.

## Consequences

- A third-party Strategy Agent reads the Project data those Internal MCP tools expose (Brand Core, performance, Recipes, Sources). Installing it is the user's consent.
- The contract becomes public and is documented in `TEMPLATE_DEVELOPMENT.md`; changing it now affects packages OpenGroow does not publish.
