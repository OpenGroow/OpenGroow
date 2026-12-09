# ADR-097: The Marketing Loop is a fixed phase model over existing Job types, with no capability layer and no workflow engine

**Status:** Proposed

## Context

Jobs, Missions, Publications and performance collection already form a marketing cycle, but nothing represents it: the user cannot tell whether it is complete, and the pieces run on unrelated recurrences. A capability catalogue declared by Templates (`capability`, `contractVersion`) was proposed to make Agents interchangeable. Each Job type, however, already has a runner in OpenGroow that fixes its inputs, validates its result and persists it.

## Decision

- The **Marketing Loop** is seven fixed **Loop phases** defined in OpenGroow code: Discover, Understand, Learn, Plan, Produce, Distribute, Measure.
- **The Job type is the contract.** OpenGroow maps each Job type to a phase: `source_ingestion` → Discover; `source_enrichment` and `source_scoring` → Understand; `strategic_review` → Learn; `content_planning` → Plan. A Template implements a phase's Job by declaring its type. No `capability` or `contractVersion` field is added, and the loop reads the Job type, not the manifest `lifecycle`.
- The other operations are OpenGroow's own and already exist or are added to the same code: Production Start (ADR-100) and Missions (Produce), Publications (Distribute), analytics readings (Measure).
- **One active Job per type** for `strategic_review`, `content_planning`, `source_enrichment` and `source_scoring`. The choice is stored per Project and made by the user. A second compatible Agent gets its Job `paused`; installing or activating never replaces the chosen one. `source_ingestion` is cumulative.
- `source_scoring` is listed as optional and nothing in the loop depends on its result: its removal is planned.
- **The loop adds no publishing path.** The Publisher, `publishAt`, the review `publish` action and `autoPublish` are unchanged; approving a planned deliverable uses them (ADR-100).
- No switch turns the loop on: it operates when its Agents and Jobs are enabled. Readiness is two separate readings, never one status: configuration readiness and feedback coverage. They are derived on read; no loop or phase status is stored.

## Considered options

- **A capability catalogue declared by Templates.** Rejected: a second name for the Job type, with a version nothing would negotiate.
- **A workflow engine or an orchestration Agent.** Rejected: two dependencies (planning after a review, production before a date) do not justify either.
- **Deriving the phase from `lifecycle`.** Rejected: it is optional and declared by the Template, so a third-party package could place its Job anywhere, and `source_enrichment` declares none.

## Consequences

- A new kind of loop work needs a new Job type and runner in OpenGroow.
- The loop has no settings of its own beyond the chosen Jobs: timing belongs to Jobs and Content Plans, the timezone to the Project.
