# ADR-104: A dedicated Recipe Agent runs the Recipe Generation, which always starts from an existing recipe pinned at its version

**Status:** Proposed. Amends ADR-087 (which Agent runs a Recipe Generation, and what it returns).

## Context

ADR-087 gave the Recipe Generation to the Strategy Agent because it was then the only Agent reading the Internal MCP, not because generating a recipe is a strategic act. The generation's `run.md` never reads the Strategic Memory or the performance: it turns an idea and Sources into a recipe. ADR-103 had already moved the Family Suggestion to the Source Agent for the same reason. The Agent was also picked by the tools it declares, so any Template declaring the same list could be picked instead.

The generation also wrote a whole Technical Recipe, guided by the input schema and loosely by an existing recipe ("follow its shape, not its idea"). In practice the recipes that work are the Bundled Recipes and Custom Recipes already tested. Writing one from the schema alone is where the generation fails most, and nothing guaranteed that the parts of a reused recipe that did not need to change were kept.

## Decision

- **A Recipe Agent** (`@opengroow/recipe`, a system Template) runs the Recipe Generation, and only that. It is optional and runs no Job. OpenGroow selects it by Template id. The six Internal MCP tools remain a check of its release, with a clear message. The Strategy Agent no longer declares `list_generation_sources`, `get_source` or `get_production_recipe`, which only a generation used. The method stays in the `run.md` written by OpenGroow; the Template carries no generation instructions.
- **A generation always starts from a recipe the user picks, the Starting Recipe.** Two uses share `generateRecipe`:
  - **Adapt** starts from a Bundled or Custom Recipe and yields a new, independent Custom Recipe.
  - **Modify** starts from a Custom Recipe and yields its next version.
  Creation from the schema alone is removed, from the generation and by hand: a Custom Recipe comes from Duplicate or Adapt, and Modify gives it its next versions. Every creative Mission type declares at least one Bundled Recipe (ADR-091), so there is always a recipe to start from. The proposal keeps the Starting Recipe's target.
- **The Starting Recipe's version is pinned on the Run** at the start. The Agent reads that version, and the review compares with it. A Modify is refused at save time if the recipe received a newer version since. A generation whose Starting Recipe was deleted fails without retry.
- **The Agent returns changes, not a recipe.** It returns the Technical Recipe changes as a flat map of JSON Pointer to new value, the format a Production Agent already uses for its Production Content (ADR-094). Each entry replaces an existing value or adds a key under an existing object. There is no removal or array insertion: the Agent replaces the parent instead. Two entries may not overlap, so the result does not depend on their order. The name, description, instructions and constraints come back whole. OpenGroow applies the changes to the pinned version and validates the complete result against the Effective Tool Schema. A result identical to the Starting Recipe is refused. An editorial change alone (name, description, instructions or constraints) is a valid proposal.
- **OpenGroow computes what changed**, deterministically, between the pinned version and the review form as the user edits it. It is shown in plain words, with labels from the input schema. The JSON Pointers are listed in an advanced section.
- **A recipe's name and description are metadata, not versioned content.** Renaming a Custom Recipe or changing its description writes no Recipe Version. A Bundled Recipe stays read-only in full.
- No inheritance between recipes, no communication between Agents, no new Job.

## Consequences

- A Project needs an active Recipe Agent to generate. Installing it by default belongs to onboarding.
- A generation no longer delays the Strategic Review or the Content Planning: the one-Run-per-Agent rule of ADR-087 now applies to the Recipe Agent's Runs.
- What the Agent does not cite is kept as it was by construction, and the user approves a visible difference, not a whole recipe.
- Recipe Snapshots keep the name a recipe had when the Mission was created. Attribution follows the recipe id and version, so a rename changes neither. Views of a recipe that still exists show its current name.

## Rejected

- **Keeping the Strategy Agent**: it would hold a design task that reads none of its strategic knowledge, and a generation would keep delaying its Jobs.
- **Selecting the Agent by declared tools**: an older Strategy release still declares them and could be picked.
- **Freeform Recipes or a Recipe Provider as the starting point**: they were retired by ADR-094, and a native MCP exposes no catalogue.
- **The Agent returning the whole Technical Recipe**: an unintended change could only be seen in the difference, not prevented.
- **A JSON Patch (RFC 6902) engine**: removals and array insertions are rare, and replacing the parent covers them.
- **Locking values of a Bundled Recipe against adaptation**: that would be a form of inheritance. A Template that needs a fixed value constrains it in its Schema Override.
