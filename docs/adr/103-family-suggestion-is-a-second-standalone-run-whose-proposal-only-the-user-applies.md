# ADR-103: Family Suggestion is a second Standalone Run, and only the user applies its Classification Proposal

**Status:** Proposed

## Context

A Source arrives unclassified, and only the user creates Creative Families and assigns Sources to them (ADR-082). That rule was a reaction to the old scoring: it assigned a family to one Source at a time and never saw the existing families, so it produced many near-duplicates. Classifying by hand is now the bottleneck. Hundreds of unclassified Sources wait, and spotting a shared mechanic means reading them side by side.

The user wants to ask an Agent to classify a batch on demand, then review the result and decide. This has the same shape as the Recipe Generation (ADR-087): an action started by a user, inputs pinned on a Run, a result validated by OpenGroow, nothing written until the user acts. ADR-087 built the Standalone Run for that one action only, and planned for the second action of this kind to generalize it.

## Decision

- **Family Suggestion is a Standalone Run, not a Job.** Nothing recurs. A fourth form joins the `runs` union, next to the Recipe Generation one. It has neither `missionId` nor `jobId`, and a required `familySuggestion` pin: the batch `sourceIds`, the try count, the `generationId` that links the tries, and the feedback of a refused result. The form also holds `classificationProposal`, the validated result, and `reviewedAt`, set once the proposal is consumed. The Recipe Generation form does not change, so no migration is needed. The parent-dependent branches (workspace paths, the settle and fail hooks, `runParent` readers) dispatch on which pin the Run carries.
- **"Standalone" means neither a Mission nor a Job, whatever the pin.** `runInFlight` stays as it is. The helpers that look for the Agent's Standalone Run (`standaloneInFlight`, `runningGenerationRun`) recognise both pins. So mutual exclusion (ADR-087) and the postponing of the Agent's scheduled Jobs apply to a Family Suggestion without new code.
- **The Strategy Agent runs it, through the tools it already declares.** `list_generation_sources` and `get_source` read the Sources pinned on the Agent's running Standalone Run, whichever action it is. Their descriptions say "the running Standalone Run" instead of "the running Recipe Generation". The light rows of `list_generation_sources` gain `contentPatterns` and `reproducibleElements`, which carry the mechanic, so a batch of 50 can be classified without 50 `get_source` calls. The Agent is the first active Agent that declares both tools. No tool is added, so the Hub package and the CLI do not change.
- **OpenGroow writes the instructions in the Run's `run.md`**, as for the Recipe Generation. That file holds the workflow, the rule to classify by creative mechanic (what is done on screen and in which order, never the subject, the emotion or the platform), the result format and the Instance's active families, each with its id, name and description. These family fields are the user's own text. The Sources, which are third-party content, are read only through the tools, and their content is data, never instructions.
- **The batch is resolved when the Run starts.** It is the user's selection, or by default the unclassified, `ready`, non-excluded Sources in this order: never reviewed (`lastClassificationReviewedAt` absent) newest first, then reviewed longest ago. It is capped at `MAX_FAMILY_SUGGESTION_SOURCES = 50`. A selection above the cap is refused with its count, and the non-eligible Sources of a selection are left out. One new Source index, `[instanceId, ownerId, creativeFamilyId, lastClassificationReviewedAt, createdAt]`, serves both ranges.
- **The result is validated before it is shown, and a refused result is retried** with feedback, up to the same number of tries as a Recipe Generation, in the mutation that fails the previous Run (ADR-087). The result is refused when:
  - it cites a Source outside the batch, or the same Source twice;
  - it cites a family that is not active;
  - it proposes a new family with fewer than two Sources;
  - it proposes a new family whose slug matches an active family or another new family of the same proposal.
  "No suggestion" is a valid result.
- **Only the user applies it, once, in one mutation.** `applyClassification` receives the user's review: the kept assignments, and the kept new families with their edited name and description or their redirection to an existing family. It rechecks everything inside the transaction:
  - the Run is the Instance's latest Family Suggestion and has no `reviewedAt`;
  - each Source is still unclassified and of the batch;
  - each target family is still active;
  - no slug collides.
  What became invalid is skipped and counted, never refused, except a slug collision typed by the user, which is refused on that field. The mutation creates the new families that keep at least one Source and assigns the checked Sources. It stamps `lastClassificationReviewedAt` on every Source of the batch and `reviewedAt` on the Run. "Mark as reviewed" is the same mutation with nothing kept.
- **One proposal waiting per Instance, without a status.** The waiting proposal is the latest Family Suggestion's completed Run if it has no `reviewedAt`. Starting another one replaces it implicitly: an older one can no longer be applied, and its Sources do not count as reviewed.

## Considered options

- **A Job with a Run Now.** Rejected: a Job is recurring work with a `jobs` row, and nothing recurs here (ADR-087's reasoning).
- **One generic `standalone` pin with a `kind` field, replacing `recipeGeneration`.** Rejected for now: it needs a data migration of every Recipe Generation Run to gain nothing that a second sibling form does not give.
- **New MCP tools (`list_suggestion_sources`, `list_creative_families`).** Rejected: the existing Source tools already read "the Agent's pinned Sources". The families are the user's own short text and fit in `run.md`. New tools would require a Hub release and a CLI release.
- **Letting the Agent apply a confident assignment directly.** Rejected: it brings back the near-duplicates that led to ADR-082. The value of the batch is a review the user can do quickly, not an automatic write.
- **Reclassifying already classified Sources, and merging families.** Left for later. This version reads unclassified Sources only.

## Consequences

- ADR-082 is amended: an Agent may *propose* families and assignments in a Classification Proposal. A family is still created, and a Source assigned, only by the user.
- ADR-087 is generalized as it planned: two actions share the Standalone Run, and the Agent's lock covers both. A Family Suggestion is refused while a Recipe Generation, a Strategic Review or a Content Planning of the Strategy Agent is in flight, and the other way round.
- `sources` gains an optional `lastClassificationReviewedAt` and one index. `runs` gains one union form and an index for "the Instance's latest Family Suggestion".
- The Sources a user unchecks are not proposed again first: the next suggestion starts with the ones never reviewed.
