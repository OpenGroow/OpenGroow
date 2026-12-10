# PRD — Family Suggestion

**Status:** Approved after a grilling session, not implemented. Parent issue #386. Decisions: ADR-103 (amends ADR-082, generalizes ADR-087). Terms: **Family Suggestion**, **Classification Proposal** in `docs/domain/marketing-engine.md`.

## Problem Statement

A Source arrives unclassified, and only the user creates Creative Families and assigns Sources to them (ADR-082). That rule fixed the near-duplicate families the old scoring produced, but it leaves all the work to the user. Hundreds of unclassified Sources wait, and spotting that several of them share a mechanic means reading them side by side, one page at a time.

## Solution

From the Unclassified Sources page, the user starts a **Family Suggestion**. The Source Agent reads a batch of unclassified Sources (the selection, or by default up to 50 eligible ones) together with the Instance's active families. It returns a **Classification Proposal**: Sources to attach to existing families, and new families, each with a name, a description of the mechanic and at least two Sources. OpenGroow validates the proposal. The user reviews it on a dedicated page with every Source checked by default, adjusts it, and applies it once. Nothing is written before that.

Principles: the Agent proposes and the user decides. Families stay independent of Planning, Recipes and Performance. No score comes back. No new orchestration: the Recipe Generation's Standalone Run, lock, retry and tools are reused, on the Source Agent, which is responsible for ingesting and classifying Sources (the Strategy Agent keeps the Recipe Generation, the Content Planning and the Strategic Review).

## User Stories

1. As a Project owner, I want to start a Family Suggestion from the Unclassified Sources page, so that an Agent does the first pass of classification for me.
2. As a Project owner, I want the suggestion to read my selected Sources when I have selected some, and otherwise the unclassified Sources whose Enrichment is done, so that I can target a batch or let it choose.
3. As a Project owner, I want Sources I have never reviewed in a suggestion to come first, so that repeated suggestions do not keep showing the same Sources.
4. As a Project owner, I want a selection of more than 50 Sources to be refused with its count, and to see how many selected Sources were left out (still processing, excluded or already classified), so that nothing is dropped silently.
5. As a Project owner, I want to be told the Agent is busy when the Source Agent is already running something, so that I know why I cannot start.
6. As a Project owner, I want the Agent to classify by creative mechanic (a repeatable structure, narrative device, visual composition or presentation technique), never by subject, emotion or platform, whatever the content type, so that a family is something a Recipe can reuse.
7. As a Project owner, I want the Agent to attach Sources to my existing families before it invents new ones, so that I do not get duplicates.
8. As a Project owner, I want a new family to be proposed only when at least two Sources share it, so that the proposal does not create one family per Source.
9. As a Project owner, I want an invalid answer from the Agent to be retried automatically, so that I only ever review a consistent proposal.
10. As a Project owner, I want the Agent to be able to leave a Source unproposed, and to return no suggestion at all, so that it does not force a classification.
11. As a Project owner, I want to review the proposal on its own page, grouped by family with thumbnails and every Source checked, so that I can judge 50 Sources quickly.
12. As a Project owner, I want to uncheck a Source to leave it unclassified, or move it to another existing or proposed family, so that I fix mistakes one Source at a time.
13. As a Project owner, I want to rename a proposed family, edit its description, refuse it, or redirect it to an existing family, so that the result matches my vocabulary.
14. As a Project owner, I want to keep a proposed family even if I leave it a single Source, so that the two-Source rule constrains only the Agent.
15. As a Project owner, I want Apply to create only the families that keep at least one Source and to classify only the checked Sources, so that nothing else changes.
16. As a Project owner, I want what became invalid since the Run (a Source I classified or excluded meanwhile, a family I deleted or merged) to be skipped and counted rather than block Apply, so that the rest still goes through.
17. As a Project owner, I want a name I type that collides with an existing family or with another new family I keep to be refused on that field, so that I never create a duplicate by hand either.
18. As a Project owner, I want to close an empty or useless proposal with "Mark as reviewed", so that its Sources move behind the others.
19. As a Project owner, I want a proposal to be applied at most once, and a new suggestion to replace the one I did not apply only once it succeeds with a real proposal, so that there is only ever one proposal waiting and neither a failed suggestion nor a "no suggestion" result loses the previous one. A newer "no suggestion" result is shown beside the waiting proposal, and I can mark it as reviewed on its own without touching that proposal.
20. As a Project owner, I want the Unclassified Sources page to show that a proposal is waiting, with a link to it, so that I do not lose it.
21. As a Project owner, I want a Family Suggestion not to block my Recipe Generations, Strategic Reviews or Content Plannings, so that classifying Sources never holds up the strategy.
22. As a Project owner, I want to be told clearly when my Source Agent is missing or its Template is too old (before source@1.6.0) to run a Family Suggestion, so that I know what to update.

## Implementation Decisions

**Run (ADR-103)**
- The `runs` union gains a Standalone form with a required `familySuggestion` pin (`sourceIds`, `tryCount`, `generationId`, `feedback`), a `classificationProposal` and a `reviewedAt`. The Recipe Generation form is untouched, so no migration is needed.
- `standaloneInFlight` and `runningGenerationRun` recognise both pins. `runInFlight` is reused as is. The settle and fail hooks, the workspace paths and the `runParent` readers dispatch on the pin.
- An index `[instanceId, classificationProposal.kind, status, completedAt]` finds, in one read each, the Instance's latest completed Family Suggestion whose result is a real proposal and the latest whose result is "no suggestion". The **waiting proposal** is that latest real proposal, unless it has `reviewedAt`; an older one never comes back, even unreviewed. A suggestion that runs or fails, or that completes with "no suggestion", leaves it waiting, however many of them complete. The latest "no suggestion" is pending when it is newer than that proposal and has no `reviewedAt`.
- The **pending no-suggestion** is the latest completed Family Suggestion when its result is "no suggestion" and it has no `reviewedAt`. It is newer than the waiting proposal, if any, and is reviewed on its own. No new field and no migration.

**Start**
- A new mutation, `suggestFamilies(instanceId, sourceIds?)`, resolves the batch, picks the Project's active Source Agent (the `projectAgents` row of the system `source` Template, with a workspace, whose Template declares `list_generation_sources` and `get_source`; refused with `no_source_agent` when there is none, `source_agent_outdated` when its release predates source@1.6.0; no other Agent is chosen in its place), applies the ADR-087 checks on the Source Agent's Runs, and inserts the Run, all in one transaction.
- **Batch:** with a selection, the raw selection is refused above `MAX_FAMILY_SUGGESTION_SOURCES = 50`, before any filtering. Then only its eligible Sources (`ready`, not excluded, unclassified) are kept, and the number left out is returned. Without a selection: unclassified eligible Sources, never reviewed newest first, then reviewed longest ago, up to 50. A start with an empty batch is refused.
- `sources` gains an optional `lastClassificationReviewedAt`, and one index `[instanceId, ownerId, creativeFamilyId, lastClassificationReviewedAt, createdAt]`.

**Agent side**
- OpenGroow writes `run.md`: the workflow, the classification rule (a creative mechanic is a repeatable content structure, narrative device, visual composition or presentation technique that can be reproduced across different subjects, audiences and platforms, for every content type; never the subject, the emotion or the platform themselves), prefer existing families, at least two Sources per new family, an unproposed Source is fine, "no suggestion" is a valid outcome, the result format, and the active families (id, name, description).
- `list_generation_sources` and `get_source` read the running Standalone Run's pinned Sources, whichever action. Their descriptions are updated. The light rows gain `contentPatterns` and `reproducibleElements`. No new tool. The Source Template declares the two tools from its source@1.6.0 release, which the product must pin before a Family Suggestion can run.

**Result**
- Shape: `{ assignments: [{ sourceId, familyId }], newFamilies: [{ name, description, sourceIds }], rationale? }`, or no suggestion.
- The result is validated in the settling mutation. It is refused when:
  - a Source is outside the batch or cited twice (across assignments and new families);
  - a family is not active;
  - a new family has fewer than two Sources;
  - a new family's slug matches a family of the Instance (archived ones included, as in the Library's manual creation) or another new family of the same proposal.
- A refused result fails the Run with the reasons and inserts the next try in the same mutation, up to the Recipe Generation's maximum number of tries.

**Apply**
- A new mutation, `applyClassification(runId, review)`, takes:
  - the kept assignments `{ sourceId, familyId }`;
  - the kept new families `{ name, description, sourceIds }`;
  - the new families redirected to an existing family, as assignments.
- It refuses unless the Run has no `reviewedAt` and is the waiting proposal or the pending no-suggestion.
- On the pending no-suggestion it accepts only an empty review ("Mark as reviewed"). That stamps `lastClassificationReviewedAt` on that Run's batch and `reviewedAt` on that Run only; an older waiting proposal stays waiting, unstamped and applicable.
- It refuses a malformed review as a whole: a Source cited more than once across kept assignments and kept new families, or a Source or family that is not of the proposal or the Instance.
- It skips and counts Sources that are no longer of the batch, of the Instance, `ready`, non-excluded and unclassified, and families no longer active.
- It refuses, naming the field, a kept new family whose slug as edited matches a family of the Instance (archived ones included) or another kept new family.
- It creates the families that keep at least one Source (slug as in the Library's manual creation) and assigns the Sources. It stamps `lastClassificationReviewedAt` on every Source of the batch and `reviewedAt` on the Run.
- "Mark as reviewed" calls it with an empty review.

**Dashboard**
- Unclassified Sources page: a **Suggest families** button that uses the current selection if there is one. Before the start it shows the counts and the refusals ("Agent busy", "too many", "nothing eligible", no Source Agent, Source Agent too old). It shows a banner when a proposal is waiting or a suggestion is running, and a line when a newer "no suggestion" result is pending beside the waiting proposal.
- `/projects/[projectId]/library/suggestion`: the proposal grouped by family (existing families first, then new ones), with thumbnails, a checkbox and a family selector per Source, editable name and description, Refuse and "Merge into existing" per new family, and Apply or Mark as reviewed. After Apply it shows what was created, classified and skipped. When a newer "no suggestion" result is pending beside the waiting proposal, a short notice above it shows its rationale and its own "Mark as reviewed". When only a "no suggestion" result is pending, the page shows it alone, with "Mark as reviewed".
- The status query returns `waiting` (the waiting proposal, else the pending no-suggestion) and `pendingNoSuggestion` (a pending no-suggestion beside a waiting proposal). The review page's proposal query carries the same `pendingNoSuggestion`, with its rationale.

## Testing Decisions

- Test behavior through existing seams: what a mutation stores or refuses, what a tool returns, what the page shows. Follow `apps/convex/test/recipe_generation*.test.ts` and `creative-library-page.test.tsx`.
- Convex:
  - batch resolution: order, cap, selection refusal and left-out count;
  - the lock on the Source Agent's Runs: a Family Suggestion is refused while the Source Agent has a Run in flight, and it neither blocks a Recipe Generation nor postpones the Strategy Agent's Strategic Review or Content Planning;
  - the Agent: the Source Agent is chosen, the Strategy Agent is not, and a Source Agent whose Template lacks the two tools (a release before source@1.6.0) is refused clearly;
  - each validation rule and the retry;
  - apply: skipped and counted items (classified, excluded, no longer ready, family archived), a duplicate Source in the review, collisions against active families and between kept new families, the double-apply refusal, the replaced-proposal refusal, a failed newer suggestion or a newer "no suggestion" leaving the previous proposal applicable, marking that "no suggestion" reviewed on its own batch only, a non-empty review of a "no suggestion" refused, and the stamps on the batch only;
  - the tools serve the pinned Sources of a Family Suggestion, run by the Source Agent, and refuse outside it.
- Dashboard: review interactions (uncheck, move, edit, redirect, refuse), the payload Apply sends, the waiting-proposal banner, the pending no-suggestion notice and its own "Mark as reviewed".

## Out of Scope

- Reclassifying already classified Sources, moving misclassified ones, merging families.
- Scheduling a Family Suggestion.
- Sending example Sources of existing families to the Agent.
- Creating a new family from scratch inside the review page (the Library does it).
- Any score or performance criterion in classification.

## Tickets

1. #387 Family Suggestion Run: start a suggestion and let the Agent read its batch.
2. #388 Classification Proposal: validate the result and retry.
3. #389 Apply a Classification Proposal.
4. #390 Dashboard: Suggest families from the Unclassified Sources page.
5. #391 Dashboard: review page for the Classification Proposal.
