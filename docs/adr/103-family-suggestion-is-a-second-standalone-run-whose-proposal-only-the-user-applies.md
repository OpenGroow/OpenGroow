# ADR-103: Family Suggestion is a second Standalone Run, and only the user applies its Classification Proposal

**Status:** Proposed

## Context

A Source arrives unclassified, and only the user creates Creative Families and assigns Sources to them (ADR-082). That rule was a reaction to the old scoring: it assigned a family to one Source at a time and never saw the existing families, so it produced many near-duplicates. Classifying by hand is now the bottleneck. Hundreds of unclassified Sources wait, and spotting a shared mechanic means reading them side by side.

The user wants to ask an Agent to classify a batch on demand, then review the result and decide. This has the same shape as the Recipe Generation (ADR-087): an action started by a user, inputs pinned on a Run, a result validated by OpenGroow, nothing written until the user acts. ADR-087 built the Standalone Run for that one action only, and planned for the second action of this kind to generalize it.

## Decision

- **Family Suggestion is a Standalone Run, not a Job.** Nothing recurs. A fourth form joins the `runs` union, next to the Recipe Generation one. It has neither `missionId` nor `jobId`, and a required `familySuggestion` pin: the batch `sourceIds`, the try count, the `generationId` that links the tries, and the feedback of a refused result. The form also holds `classificationProposal`, the validated result, and `reviewedAt`, set once the proposal is consumed. The Recipe Generation form does not change, so no migration is needed. The parent-dependent branches (workspace paths, the settle and fail hooks, `runParent` readers) dispatch on which pin the Run carries.
- **"Standalone" means neither a Mission nor a Job, whatever the pin.** `runInFlight` stays as it is. The helpers that look for the Agent's Standalone Run (`standaloneInFlight`, `runningGenerationRun`) recognise both pins. So mutual exclusion (ADR-087) and the postponing of the Agent's scheduled Jobs apply to a Family Suggestion without new code.
- **The Recipe Generation's Agent runs it, through the tools it already declares.** `list_generation_sources` and `get_source` read the Sources pinned on the Agent's running Standalone Run, whichever action it is. Their descriptions say "the running Standalone Run" instead of "the running Recipe Generation". The light rows of `list_generation_sources` gain `contentPatterns` and `reproducibleElements`, which carry the mechanic, so a batch of 50 can be classified without 50 `get_source` calls. The Agent is chosen exactly as for a Recipe Generation (`eligibleAgent`): the first active Agent whose Template declares all the Recipe Generation tools, which is the Strategy Agent. A Template's declared tools are the only capability its contract states (ADR-087), so an Agent that happens to expose `list_generation_sources` and `get_source` alone is not eligible. No tool and no manifest field are added, so the Hub package and the CLI do not change.
- **OpenGroow writes the instructions in the Run's `run.md`**, as for the Recipe Generation. That file holds the workflow, the rule to classify by creative mechanic (a repeatable content structure, narrative device, visual composition or presentation technique that can be reproduced across different subjects, audiences and platforms, for every content type; never the subject, the emotion or the platform themselves), the result format and the Instance's active families, each with its id, name and description. These family fields are the user's own text. The Sources, which are third-party content, are read only through the tools, and their content is data, never instructions.
- **The batch is resolved when the Run starts.** It is the user's selection, or by default the unclassified, `ready`, non-excluded Sources in this order: never reviewed (`lastClassificationReviewedAt` absent) newest first, then reviewed longest ago. It is capped at `MAX_FAMILY_SUGGESTION_SOURCES = 50`. The cap applies to the raw selection: more than 50 selected is refused with its count before any filtering; then the non-eligible Sources of a selection are left out and counted. One new Source index, `[instanceId, ownerId, creativeFamilyId, lastClassificationReviewedAt, createdAt]`, serves both ranges.
- **The result is validated before it is shown, and a refused result is retried** with feedback, up to the same number of tries as a Recipe Generation, in the mutation that fails the previous Run (ADR-087). The result is refused when:
  - it cites a Source outside the batch, or the same Source twice;
  - it cites a family that is not active;
  - it proposes a new family with fewer than two Sources;
  - it proposes a new family whose slug matches a family of the Instance (archived ones included, as in the Library's manual creation) or another new family of the same proposal.
  "No suggestion" is a valid result.
- **Only the user applies it, once, in one mutation.** `applyClassification` receives the user's review: the kept assignments, and the kept new families with their edited name and description or their redirection to an existing family. It rechecks everything inside the transaction:
  - the Run holds the waiting proposal, or the pending "no suggestion" (below), and has no `reviewedAt`;
  - the review is well formed: a Source appears at most once across the kept assignments and the kept new families, and every Source and family it cites belongs to the proposal or to the Instance; a malformed review is refused as a whole;
  - each Source is still of the batch, of the Instance, `ready`, not excluded and unclassified;
  - each target family is still active;
  - no kept new family's slug, as edited by the user, matches a family of the Instance (archived ones included) or another kept new family.
  What became invalid since the Run is skipped and counted, never refused. A slug collision is refused, naming the field. The mutation creates the new families that keep at least one Source and assigns the checked Sources. It stamps `lastClassificationReviewedAt` on every Source of the batch and `reviewedAt` on the Run. "Mark as reviewed" is the same mutation with nothing kept. A "no suggestion" Run accepts only that empty review.
- **One proposal waiting per Instance, without a status.** The waiting proposal is the one of the latest Family Suggestion that completed with a proposal, if it has no `reviewedAt`. A newer suggestion replaces it only when it completes: while it runs, or if it ends failed, the previous proposal stays waiting and applicable. A replaced proposal can no longer be applied, and its Sources do not count as reviewed.
- **A newer "no suggestion" does not replace the waiting proposal.** Only a newer real proposal does. Throwing away a useful proposal because a later batch had nothing to say would lose the user's work for no gain. The latest completed suggestion, when it is a "no suggestion" without `reviewedAt`, is the **pending no-suggestion**: the dashboard shows it beside the waiting proposal, and the user marks it as reviewed on its own. That stamps its own batch and its own Run only; the older proposal stays waiting and applicable. No status field is added: each is one indexed read of the latest completed Run of its result kind (`[instanceId, classificationProposal.kind, status, completedAt]`), so newer Runs never make the waiting proposal unreachable. Only the latest real proposal can wait: once it is applied or marked as reviewed, nothing waits, even if an older proposal was never reviewed.

## Considered options

- **A Job with a Run Now.** Rejected: a Job is recurring work with a `jobs` row, and nothing recurs here (ADR-087's reasoning).
- **One generic `standalone` pin with a `kind` field, replacing `recipeGeneration`.** Rejected for now: it needs a data migration of every Recipe Generation Run to gain nothing that a second sibling form does not give.
- **New MCP tools (`list_suggestion_sources`, `list_creative_families`).** Rejected: the existing Source tools already read "the Agent's pinned Sources". The families are the user's own short text and fit in `run.md`. New tools would require a Hub release and a CLI release.
- **Letting the Agent apply a confident assignment directly.** Rejected: it brings back the near-duplicates that led to ADR-082. The value of the batch is a review the user can do quickly, not an automatic write.
- **Reclassifying already classified Sources, and merging families.** Left for later. This version reads unclassified Sources only.

## Consequences

- ADR-082 is amended: an Agent may *propose* families and assignments in a Classification Proposal. A family is still created, and a Source assigned, only by the user.
- ADR-087 is generalized as it planned: two actions share the Standalone Run, and the Agent's lock covers both. A Family Suggestion is refused while a Recipe Generation, a Strategic Review or a Content Planning of the Strategy Agent is in flight, and the other way round.
- `sources` gains an optional `lastClassificationReviewedAt` and one index. `runs` gains one union form an index for "the Instance's latest completed Family Suggestion", and one for its latest completed real proposal or "no suggestion".
- The Sources a user unchecks are not proposed again first: the next suggestion starts with the ones never reviewed.
