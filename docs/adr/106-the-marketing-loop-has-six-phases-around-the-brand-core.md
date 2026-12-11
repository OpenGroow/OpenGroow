# ADR-106: The Marketing Loop has six phases around the Brand Core

**Status:** Proposed. Amends ADR-097 (the list and order of Loop phases).

## Context

ADR-097 fixed seven Loop phases: Discover, Understand, Learn, Plan, Produce, Distribute, Measure. ADR-101 removed Source Scoring, leaving Understand with Source Enrichment alone, a step users do not tell apart from collecting Sources. The onboarding and the Overview (PRD `onboarding-and-marketing-loop`) explain and act on the loop; they need a model a new user reads in one pass, and the same one The Engine shows.

## Decision

- The Loop phases are, in order: **Discover, Plan, Create, Publish, Measure, Learn**.
- Plan, Create, Publish, Measure and Learn form the cycle; Learn closes it on Plan through the Strategic Memory, the information every Content Planning reads. Discover stands outside the cycle: the external knowledge it gathers reaches Plan as Sources. The automatic start of a planning after a scheduled Review stays governed by ADR-099.
- Understand merges into Discover: `source_ingestion` and `source_enrichment` both map to Discover. Produce is renamed Create, Distribute is renamed Publish.
- The **Brand Core** is drawn at the centre of the loop as the context of every phase, never as a phase.
- The order explains the marketing and sequences nothing: each action keeps only its own prerequisites.
- One definition in `packages/protocol` (phase ids, order, labels) is shared by Convex, The Engine, the Overview and the onboarding. Each presentation keeps its own components.
- Everything else in ADR-097 holds: the Job type is the contract, one active Job per single type, readiness derived on read, nothing about phases stored.

## Considered options

- **Keep seven phases and show six in the onboarding.** Rejected: two cuts of one loop, and two words for the same step.
- **Learn followed by Discover, with a second arrow from Learn to Plan.** Rejected: learnings do not send the Project back to collecting Sources; they inform the next plan, and Sources are an input to planning, not a step after learning.
- **Keep Learn before Plan, as ADR-097 ordered it.** Rejected: it reads as "learn before acting"; a new user expects results to be measured before they are learnt from.

## Consequences

- Phase ids change in code only: no table stores a phase, so no data moves. `marketingLoops.chosenJobs` is keyed by Job type and is unchanged.
- The Engine's ring, panels and tests are renamed and reordered; Discover's view gathers the operations and items of the former Understand.
