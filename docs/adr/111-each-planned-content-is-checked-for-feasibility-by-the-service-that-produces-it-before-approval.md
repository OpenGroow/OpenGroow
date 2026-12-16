# ADR-111: Each Planned Content is checked for feasibility by the service that produces it, before the plan is shown for approval

**Status:** Proposed. Amends ADR-086 (a preparation step between the planning result and the draft), ADR-100 (the production payload holds values returned by the production service) and ADR-108 (a decision may be left without content). PRD: `docs/prd/planned-content-feasibility.md`.

## Context

Content Planning invents subjects from OpenGroow's own data only (ADR-080, ADR-086). The service that produces a content may be unable to carry one: an article whose search results are dominated by another kind of page, for instance. This is found during production, after approval, when the plan can no longer change (ADR-108): the Mission fails and its target is unmet. The production Agent cannot replace the subject, which the Strategy chose, and it has no value for the inputs only its service knows (a search keyword), so it picks one unrelated to the Brief.

## Decision

- A creative Mission type may declare a **Feasibility Check**: one tool of its MCP server that starts it and one that reads its status. Without the declaration nothing changes.
- OpenGroow runs it on the Planned Contents of a planning result, before the user sees the draft. No Agent takes part in a check.
- The check does **the production planning itself**, not an estimate of it. The contract is fixed and owned by the MCP, as `statusCheck` is (ADR-034): it takes the title and the Brief and returns `feasible`, a `summary` and, when feasible, a `payload` holding what production reuses.
- `payload` may only fill keys that the Mission type's default payload declares. OpenGroow copies them into the Mission payload at Production Start, never over `publishTargets` or `publishAt`. It interprets none of them.
- Infeasible contents go back to the Strategy Agent **once** for replacements, which are checked too. A replacement keeps the decision and Content Type of the content it replaces.
- What is still infeasible is **dropped**: it is not stored in the plan. A decision left without content stays, shown as having no feasible content. When nothing is left, the preparation fails with the reasons.
- A user edit of a title or Brief checks the content again, and approval waits. If the new text is infeasible, the previous text and payload come back with the reason.
- A check that cannot run (service down or not ready, timeout, error) leaves the content **unchecked**. It stays in the plan, and production plans it as it does without a check.

## Considered options

- **Give the Strategy Agent the production MCP servers.** Rejected: it couples planning to every production service, against ADR-080 and ADR-098, and leaves the guarantee to an LLM following instructions.
- **A quick gate instead of the full planning.** Rejected: it only predicts, and production would do the same research again.
- **Show infeasible contents and let the user fix them.** Rejected: the user would rewrite subjects the Strategy is there to choose.
- **Keep dropped contents in the plan.** Rejected: nothing can be done with them.
- **Replace until every target is met.** Rejected: an unbounded loop of paid research.
- **Let the production Agent find another subject.** Rejected: a decision would be assessed on content the Strategy never asked for (ADR-108).
- **Put a keyword on the Planned Content.** Rejected: an SEO concept in the core.

## Consequences

- Preparing a cycle takes longer and costs one production planning per checked content, dropped ones included.
- A plan may hold less than the Production targets.
- A checked content still can fail in production, which ends the Mission as `failed` with the reason.
- The contract is public: it is documented in `TEMPLATE_DEVELOPMENT.md`.
