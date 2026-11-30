# ADR-092: A Production Recipe is a Technical Recipe plus Creative Instructions, and OpenGroow assembles the Production Manifest

**Status:** Accepted, implemented (epic #221, rollout and clean-up #247; see `docs/ROLLOUT_PRODUCTION_RECIPES_V2.md`). Amended by ADR-093 (contract v2, superseded) and by ADR-094 (the fixed MCP contract is replaced by native tool discovery; OpenGroow validates the structural contract; the Technical Recipe becomes a tree of Fixed, Generated and Reference parameters; the Production Manifest becomes the final native arguments, one per production). The mechanisms below stay in force while a Template depends on them. Amends ADR-083 (the technical/creative split, the verbatim prompt), ADR-087 (what a Recipe Proposal carries) and ADR-091 (the Default Recipe; the Production Manifest and the structure of recipes leave its "out of scope" list).

## Context

A Production Recipe holds creative text only (`prompt`, `instructions`, `constraints`). The technical configuration of a production (scenes, layouts, components, styles, providers, dimensions) lives in the Template's markdown, retyped by the Production Agent into a manifest it sends to the MCP itself. Three problems follow: the same technical choice is spread over Mission fields, prose and the MCP; nothing stops the Agent from altering it; and OpenGroow never stores what was sent (ADR-050 reads it back from a transcript). ADR-091 also keeps a special Default Recipe that produces "freeform" content, which a technical configuration cannot be.

## Vocabulary

- **Production Recipe** = **Technical Recipe** + **Creative Instructions**. The Technical Recipe is not an entity: it has no table, no identity and no lifecycle. It is the `technicalRecipe` part of a Recipe Version, next to the Creative Instructions (`instructions`, `constraints`).
- **Production Manifest** = Technical Recipe + **Production Content** + `schemaVersion` (an opaque string, copied verbatim from the MCP's answer into the Version, the Recipe Snapshot and the manifest; never parsed or compared). On the wire the MCP names the first two `recipe` and `content`.
- **Recipe Schema** and **Content Schema** are the MCP's. The word "manifest" alone keeps its meaning of Template manifest: the Production Manifest is always written in full.

## Decision

- **The Technical Recipe is the complete technical configuration, valid against the Recipe Schema the MCP exposes.** A permanent prompt (a verbatim one) belongs to it; a prompt the Agent generates belongs to the Production Content; the guidance on how to write it belongs to the Creative Instructions. New versions keep no `prompt` field; old versions keep theirs.
- **The Production Agent writes only the Production Content**, from the Creative Instructions, the **Mission Brief** (new, first-class on Missions and Schedules) and the **Content Schema**, which the MCP derives from the Technical Recipe (`get_content_schema`) and OpenGroow renders into the Run's context.
- **OpenGroow assembles the Production Manifest by code**, from the Recipe Snapshot's Technical Recipe and the Production Content. The Agent never sees or sends it. The MCP validates, resolves and executes it. OpenGroow holds no compiler, no variable system, no Production Skill and no copy of the MCP's rules.
- **Recipe Versions stay immutable, in full.** A version is never patched, neither its Technical Recipe nor its Creative Instructions. Its validation is a separate append-only record, written by the action that calls the MCP.
- **A fixed MCP contract**: `get_recipe_schema`, `get_content_schema`, `validate_recipe`, `validate_manifest`; only the production tool name is declared (`production: { server, produceTool }`). Failures use the MCP error contract v1 with four classes OpenGroow tells apart: recipe invalid, content invalid, schema version mismatch, transient. Only a content failure makes the Agent write again; a recipe or version failure ends the Run and a transient one retries the submission only.
- **`produceTool` is idempotent by Run id, guaranteed by the MCP**, including concurrent submissions. OpenGroow stores the Production Manifest on the Run before submitting and claims the submission so one submitter runs at a time; the MCP's guarantee covers what a claim cannot.
- **The MCP is the source of truth; OpenGroow keeps a versioned cache of the Recipe Schema.** The cache serves reading and offline viewing. A version is usable only with an accepted validation record. The cache never validates.
- **A server named by `production` is not exposed to the Agent.** It is left out of the runtime's MCP servers with its credentials, removed from Agents already running, and a `production` Run is refused while the Agent still holds it.
- **The Production Manifest stays on the Run** and can be read (dashboard, Internal MCP), so a Publication can be traced to what was produced and the recipes can be improved.
- **Migration is per Template server, then per Mission type.** A Mission type without `production` keeps the former pipeline (the Agent calls the MCP); the path is deleted when no Template uses it.
- **No Default Recipe.** The forms preselect nothing; a Template's default Schedule names its recipe by id. A Template ships several complete Bundled Recipes.
- **Recipe Generation produces a complete Technical Recipe and Creative Instructions**, from nothing or from an existing recipe, and OpenGroow validates the result with `validate_recipe` before showing it.

## Consequences

- A Template version is `schemaVersion: 3`. Older versions stay readable and are refused for new Runs (the ADR-091 "outdated" mechanism); the rollout order of ADR-091 applies, with the MCP contract first.
- Identities, versions, Recipe Snapshots, the analytics attribution and the Strategic Memory references are unchanged: fields are added, none is renamed or removed from a stored snapshot.
- The traceability chain Publication, Run, Mission, Recipe Snapshot, Recipe Version is kept, and the snapshot carries a full copy, so it still reads after a recipe is deleted (ADR-090).
- A recipe written before this change has no Technical Recipe: it is unusable for a `production` Mission type until the user completes it (a new Version, history kept).
- The runtime's MCP servers are one list for the whole Project (`openclaw.json`), not per Agent: removing a server removes it from every Agent of the Project, and a key another active Agent still exposes stays.
- Rejected: the Agent sending the manifest with a post-check (not a guarantee); OpenGroow validating against the schema itself (it would copy the MCP's rules); patching a version to record its validation; a stored draft state for recipes (the draft stays the form).
