# PRD — Create Video V2: a Generic Video Agent with Provided Recipes, end to end

First functional milestone of `docs/prd/production-recipes-v2-programme.md`. Decisions: ADR-092, ADR-093. Contract: `production-contract.md` (v2) of the private `OpenGroow/mcp-compat-tests` repository. Terms are defined in `GLOSSARY.md` and `docs/domain/marketing-engine.md` (Production Recipe, Technical Recipe, Creative Instructions, Production Content, Production Manifest, Recipe Provider, Provided Recipe, Bundled Recipe, Recipe Snapshot, Mission Brief).

## 1. Context

Production Recipes V2 (ADR-092) is merged: a recipe is a Technical Recipe plus Creative Instructions, and OpenGroow assembles the Production Manifest. ADR-093 (proposed) completes it: the production MCP owns a catalogue of recipes, one contract v2 drives every production MCP, and a Template may declare a Recipe Provider.

Today the three repositories do not yet meet on that contract:

- The Generic Video MCP accepts the V2 manifest but still exposes `runId`, `get_run_status` and `runSuccessStatus`, and has no `list_recipes` or `revision`.
- demo-video-mcp implements the full contract v2 on an unmerged integration branch.
- OpenGroow submits the V2 manifest but follows the Job through the former External Job path and reads `review.path`.
- The former video Templates still provision automatic Freeform Recipes and several Mission types.

## 2. Goal

One Agent, **Generic Video**, with **one Mission type** (`produce_video`, displayed "Create Video"). Its recipes are fetched from the **catalogue of the Project's Generic Video MCP**. Among them, two simple composite recipes delegate one Scene to demo-video-mcp: a letter capture and a chat mock. OpenGroow only ever talks to the Generic Video MCP; the delegation happens between the two MCPs.

## 3. Non-goals

- Roadmap items R1 to R6 of the Generic Video MCP (speech synthesis, synchronised captions, audio engine, audio-driven durations, graphic primitives, Content constraints), Kokoro, Narrative Marketing.
- **Replacing the former production deployment.** Accepting this milestone is not the production switch. The switch keeps the capability parity gate (`capability-transfer.md` of demo-video-mcp) and is tracked on its own.
- Inter-Agent communication, schema copies, a second production abstraction, backward-compatibility aliases.
- Moneyprinterturbo (aligned separately).

## 4. Principles

- The consistency of the target architecture outranks backward compatibility: no alias, no field kept for former consumers. Historical data (Runs, Missions, Publications, Recipe Snapshots, Recipe Versions) is never deleted or rewritten.
- The engine of a production MCP knows no product or client: a recipe specific to a product is configuration in the Project's catalogue, never code.
- One contract, one executable definition (`mcp-compat-tests`).

## 5. The target journey

1. **Activation.** Install and activate the Generic Video Template in a Project. Its manifest declares `production: { server, produceTool: "produce_video" }`, `recipeProvider: true` and one Mission type, no Bundled Recipe.
2. **Synchronisation.** OpenGroow reads `list_recipes`, validates each recipe with `validate_recipe` and stores the resolved recipe as a Provided Recipe (a Version only when content changes). A manual Refresh repeats it.
3. **Selection.** In Create Mission the user picks a selectable recipe (available and compatible) and writes a Mission Brief.
4. **Content.** The Production Agent receives the Creative Instructions, the Brief and the Content Schema (`get_content_schema`) and writes the Production Content; OpenGroow validates the manifest (`validate_manifest`) and, on `content_invalid`, returns the issues to the Agent.
5. **Submission.** OpenGroow assembles `{ schemaVersion, recipe, content }`, stores it on the Run and submits it with the Run id as idempotency key.
6. **Delegation.** For a composite recipe the Generic Video MCP produces the delegated Scene through demo-video-mcp (read-only tools to validate, the production tool to produce, keyed `${jobId}:${elementId}`).
7. **Follow-up.** OpenGroow polls `get_job_status`, then `get_video` for the only `videoUrl`, and shows the video in the Mission review.

## 6. Work by repository

### mcp-compat-tests (private)
- The contract document, the fake production MCP v2 and the contract tests are published.
- Targets `video` and `demo`; a fake in Provider mode; configurable catalogue (empty, invalid, transient failure).
- The v1 video tests are removed. **The tests of the other MCPs (seo, social, enrich) stay**; without a server or key they skip cleanly.
- History scanned and anonymised before publication; no project name, URL or key.

### video-mcp
- Contract v2 alignment and the Recipe Catalog: `jobId` only, `get_job_status`, no `runSuccessStatus`, `revision`, `validate_recipe` returns the resolved recipe, `list_recipes` from the Project catalogue. Past Jobs stay readable.
- Scene duration that follows a reference Asset.
- `delegated` source: Providers configured per Project, schema composed dynamically, asynchronous validation through read-only tools only, nested issues prefixed by the delegating Element, `provider_unavailable` is transient and never `content_invalid`.
- Two catalogue recipes of the Project, **configured, not coded**: Letter Capture and Chat Mock, each one Scene with one delegated Element.

### demo-video-mcp
- PR "Demo Videos through the Production contract v2" is finalised (CI fixed, acceptance issue, merge). Its merge triggers no deployment (the repository runs only CI on push to `main`, with no deployment workflow, webhook or environment).
- It keeps `letter-capture` and `chat-mock`; the marketing composition is deleted; the former data migrates with the drain-and-migrate procedure.

### OpenGroow
- **Production client v2**: `get_job_status`, `get_video`, schema cache by `revision`, resolved recipe stored, error classes, bounded retries, v1 servers refused.
- **Template contract**: `recipeProvider`, `manifest-keys.ts`, `groowhub-cli` release; a Template needs a Bundled Recipe or `recipeProvider: true`.
- **Provided Recipes**: `provided` and `withdrawnAt` on `productionRecipes`; provisioning by an action that reads, then a mutation that applies; idempotent; a failed call changes nothing.
- **Lifecycle**: withdrawal only after a complete successful catalogue lacking the id; never converted to Custom; Schedules paused with their own reason; selectable = available and compatible; Refresh; Internal MCP exposes origin and availability.
- **Dashboard**: origin, availability, Refresh.
- **Migration** (section 8).

### groowhub / private-groowhub
- Generic Video Template at `schemaVersion` 3, one Mission type.
- The former video Templates of the private hub are deactivated (not deleted).

## 7. Interfaces to freeze

| Tool | Notes |
|---|---|
| `get_recipe_schema` | `{ schemaVersion, revision, schema }`; the schema describes configured capabilities, not live health |
| `validate_recipe` | returns the **resolved** recipe; OpenGroow stores it |
| `get_content_schema` | depends on the Technical Recipe and the Project configuration only |
| `validate_manifest` | order of checks: version, recipe, content; never produces |
| `produce_video` | `{ manifest, idempotencyKey }` returns `{ jobId, deduplicated }`; key unique per Project |
| `get_job_status` | `pending`, `running`, `completed`, `failed`; no other value |
| `get_video` | the only source of `videoUrl`; `video_not_ready` before completion |
| `list_recipes` | mandatory only for a Template with `recipeProvider: true`; complete or error, never a partial list |

Removed everywhere: `runId`, `get_run_status`, `runSuccessStatus`, `get_manifest_schema`, `get_project_status`, `review.path` for a production Mission type.

## 8. Migration to the Generic Video Agent

Run once per deployment, restartable, idempotent, with a dry-run.

- **Deleted**: the Bundled Recipes with id `freeform` that the former video Templates provisioned automatically. Selection is by origin and Template, never by name.
- **Never deleted**: any Custom Recipe, including a Custom Recipe duplicated from a Freeform one, and any recipe created by a user. Creating Custom Recipes stays possible.
- **Deactivated, not deleted**: the Agents of the former video Templates and their Mission types in each Project; they start no new Run. The Templates are deactivated in the private hub.
- **Preserved**: every historical reference (Runs, Missions, Publications, Snapshots, Versions). A Mission whose Freeform Recipe was deleted still shows its Snapshot and its Publication chain.
- Schedules pointing to a deleted recipe or a former Mission type are paused with an explicit reason, never switched.
- No deployment environment variable is set or removed.

## 9. Acceptance of the milestone

A recorded manual end-to-end test with real services: activation, synchronisation (including the letter and chat recipes), selection, Brief, Content (with one rejected-then-corrected), submission, delegation, Job follow-up, video displayed; then Refresh after removing a recipe from the catalogue (withdrawn, Schedule paused); then the migration (dry-run and real run) on a Project holding Freeform, Bundled and Custom Recipes. The shared suite is green on the fake and on both real servers.

## 10. Production switch (separate)

Replacing the former production deployment waits for the parity gate: every capability deleted from demo-video-mcp lives in the Generic Video MCP or has an accepted, recorded gap (speech, captions, audio, audio-driven durations, graphic primitives, Content constraints, delegated source, reference assets available). Deployment order: contract, servers, OpenGroow reader and `groowhub-cli` release, CLI pin, Template versions, enforcement; no server is deployed while OpenGroow still calls it with v1 names.

## 11. Dependencies and parallelism

```
mcp-compat-tests ─┬─ video-mcp: contract + catalogue ─┬─ delegated source ─ catalogue recipes ─┐
                  │            reference-duration ────┘                                        │
                  ├─ OpenGroow: client v2 ─┐                                                   │
                  │  Template contract ────┴─ Provided Recipes ─┬─ lifecycle ─┬─ migration ──┤
                  │            └ Generic Video Template ────────┘  dashboard ──┘              │
                  └─ demo-video-mcp: PR merged ────────────────────────────────────────── acceptance
```

Parallel from the start: shared suite, reference-duration, demo PR, ADR-093 review. Parallel once the suite is published: Generic Video MCP contract and catalogue, OpenGroow client v2, Template contract (against the fake). Critical path: suite, Generic Video MCP contract, delegated source, catalogue recipes, acceptance.

## 12. Branches

| Repository | Integration branch |
|---|---|
| OpenGroow | `integration/create-video-v2` |
| video-mcp | `integration/production-recipes-v2` |
| demo-video-mcp | `integration/production-recipes-v2` (existing) |
| groowhub | `feat/generic-video-template` |
| private-groowhub | `feat/retire-former-video-templates` |
| mcp-compat-tests | `main` |

Ticket branches `ticket/<n>` merge into the integration branch; each integration branch merges into `main` after the milestone acceptance.

## 13. Risks and open points

- The v1 names in the Generic Video MCP and the External Job path of OpenGroow are the only blocking incompatibility: no compatibility layer is planned.
- The Refresh action is per Agent by default; per Project if simpler.
- A Provided Recipe edited by a user: default proposal is read-only plus "Duplicate to Custom", so a sync never overwrites a user Version.
- The delegation test needs the real demo server and the `recipes[]` of demo-video-mcp.
- The reference assets of the former marketing composition must be available to the Generic Video MCP before the production switch, not before the milestone.

---

# Spec: Create Video V2

The sections above give the context and the work by repository. This part states the problem, the user stories, the decisions and the testing seams in the project's spec format.

## Problem Statement

A user who wants to produce videos with OpenGroow faces several former video Templates, each with its own Mission types and automatically provisioned Freeform Recipes. The recipes live in the Template, not where the production capability lives, so a recipe specific to a product cannot be offered without a new Template. The two video MCP servers do not speak the same contract: one still uses the former run vocabulary, the other implements the new contract on an unmerged branch. OpenGroow follows a production through a former path, so it cannot drive a server that implements only the new contract. A video that combines a generated clip and a delegated capture cannot be produced and followed from one place.

## Solution

One Generic Video Agent with one Mission type, "Create Video". Its recipes come from the catalogue of the Project's Generic Video MCP and appear in OpenGroow as Provided Recipes. The user selects a recipe, writes a Mission Brief and gets a video: the Production Agent writes the Production Content, OpenGroow validates and submits the Production Manifest, the Generic Video MCP delegates a Scene to the demo MCP when the recipe says so, and OpenGroow follows the Job and shows the video. The former video Templates are deactivated and their automatic Freeform Recipes removed, without touching the user's Custom Recipes or any history. Replacing the former production deployment is a separate step that waits for functional parity.

## User Stories

1. As a marketer, I want one Agent with one "Create Video" Mission type, so that I do not choose between several former video Templates.
2. As a marketer, I want the recipes of my Project's video catalogue to appear in OpenGroow by themselves, so that I can produce without writing JSON.
3. As a marketer, I want to refresh the recipes on demand, so that a recipe added to the catalogue is available at once.
4. As a marketer, I want a refresh that fails to change nothing, so that a temporary MCP outage never empties my recipe list.
5. As a marketer, I want a refresh that finds nothing new to write nothing, so that my recipe history stays clean.
6. As a marketer, I want to see where a recipe comes from (Bundled, Custom, Provided), so that I know who maintains it.
7. As a marketer, I want a recipe that left the catalogue to stay visible and labelled "withdrawn", so that my history stays understandable.
8. As a marketer, I want a withdrawn recipe to be impossible to select, so that I never produce from a recipe that no longer exists upstream.
9. As a marketer, I want to duplicate a withdrawn recipe to a Custom Recipe, so that I can keep using what it did.
10. As a marketer, I want a recipe whose type my Project does not allow shown as incompatible with the reason, so that I know what to configure.
11. As a marketer, I want to select a recipe and write a Mission Brief when I create a Mission, so that I state this video's intent without editing the recipe.
12. As a marketer, I want a Schedule to carry its recipe and Brief, so that recurring videos keep my intention.
13. As a marketer, I want a Schedule whose recipe was withdrawn to pause with its own clear reason, so that nothing is produced from a missing recipe.
14. As a marketer, I want a paused Schedule never to switch to another recipe by itself, so that I decide what replaces it.
15. As a marketer, I want a returning recipe not to resume my Schedules silently, so that I resume them on purpose.
16. As a marketer, I want to produce a video that combines a letter capture or a chat mock with generated media, so that one Mission covers the whole video.
17. As a marketer, I want to see the video in the Mission review once it is produced, so that I can validate it before publishing.
18. As a marketer, I want to read the Production Manifest actually submitted, so that I know what was produced.
19. As a marketer, I want my Custom Recipes untouched by the migration, so that nothing I wrote is lost.
20. As a marketer, I want to keep creating Custom Recipes, so that I can still write my own.
21. As a marketer, I want old Runs, Missions and Publications to keep their recipe Snapshot after the migration, so that I can still explain past results.
22. As a marketer, I want analytics by recipe to stay valid after the migration, so that my performance history is not broken.
23. As a recipe author, I want my recipe's Technical Recipe stored as the MCP resolved it, so that a later change of a default does not alter past productions.
24. As a recipe author, I want an invalid catalogue recipe reported with the MCP's issues, so that I know what to fix in the catalogue.
25. As the Production Agent, I want the Content Schema derived from the selected recipe, so that I write only valid Content.
26. As the Production Agent, I want the issues of a rejected Content returned, so that I can correct it.
27. As the Production Agent, I want no access to the production MCP or its credentials, so that I cannot change the technical configuration.
28. As the operator, I want a production submission to be idempotent, so that a retry never produces two videos.
29. As the operator, I want a transient error at submission retried with the same key, so that a brief outage does not fail the Run.
30. As the operator, I want a Job that ended `failed` to be final unless the error is retryable, with bounded retries, so that cost and delay stay under control.
31. As the operator, I want an MCP that only speaks the former vocabulary refused with an explicit error, so that I never run against an incompatible server.
32. As the operator, I want a dry-run of the migration, so that I see what would be deleted and deactivated before it happens.
33. As the operator, I want the migration to be restartable and idempotent, so that an interruption is safe.
34. As the operator, I want the former video Templates deactivated in the hub, so that only the Generic Video Agent remains in my workflow.
35. As the operator, I want the milestone accepted separately from the production switch, so that the switch waits for functional parity.
36. As a Template author, I want to declare a Recipe Provider with one key, so that my Template needs no Bundled Recipes.
37. As a Template author, I want the validator to reject a Template with neither a Bundled Recipe nor a Recipe Provider, so that I learn it before publication.
38. As an MCP author, I want one executable contract suite, so that my server and OpenGroow's tests agree.
39. As an MCP author, I want a fake production MCP in Provider mode, so that I can test delegation without the real server.
40. As an MCP author, I want a catalogue that fails as a whole rather than returning part of it, so that clients never act on a partial list.
41. As the owner of the Generic Video MCP, I want product-specific recipes to be configuration in the Project's catalogue, so that the engine stays generic.
42. As a strategist, I want the Strategy Agent to see each recipe's origin and availability, and no withdrawn recipe, so that it plans only with usable recipes.

## Implementation Decisions

- **Contract**: one production contract (version 2) with eight tools, a job identifier only, four job statuses, one source of the video URL, a schema revision, a resolved recipe returned by validation, and an optional catalogue. No alias or former name is kept anywhere.
- **Production client in OpenGroow**: follows Jobs and fetches the video through the contract tools, caches the Recipe Schema by revision, stores the resolved recipe, classifies errors (recipe invalid, content invalid, version mismatch, transient, idempotency conflict) and refuses a server that answers with former names. The Run id stays the idempotency key.
- **Retries**: a transient error at submission is retried with the same key; a Job that ended `failed` is final, and a new attempt uses a new key only for a retryable error, bounded in number and delay.
- **Template contract**: a Template declares `production` and may declare `recipeProvider`; it needs at least one Bundled Recipe or a Recipe Provider; the provider key is rejected below the new Template version. One production Mission type, `produce_video`, displayed "Create Video", no payload field. The server named by `production` stays isolated from the Agent.
- **Provided Recipes**: the existing recipe storage gains an origin (server and id) and a withdrawal marker; no new table. A recipe's identity is Project, Template, Mission type, server and id. Provisioning is an action that reads and validates, then a mutation that applies; no mutation calls an MCP. Triggers: install, update, activation, backfill and a manual Refresh (per Agent by default).
- **Availability and compatibility are independent**: a recipe is withdrawn only after a complete, successful catalogue that lacks its id. Selectable means available and compatible. A withdrawn recipe is never converted to Custom automatically and can be duplicated to Custom by the user.
- **Schedules** of a withdrawn recipe pause with a dedicated reason and never switch; they are resumed manually.
- **Dashboard**: shows origin, availability and the Refresh result; Provided Recipes are read-only with "Duplicate to Custom" so that a sync never overwrites a user Version (proposal to confirm).
- **Strategy Internal MCP**: exposes origin and availability and omits withdrawn recipes. Bundled Recipes keep their retire-to-Custom rule.
- **Migration**: one-off, restartable, idempotent, with a dry-run. It deletes only automatically provisioned Freeform Bundled Recipes of the former video Templates (selected by origin and Template), never a Custom Recipe; it deactivates the former video Agents and their Mission types; it pauses affected Schedules; it never rewrites history or Snapshots.
- **Generic Video MCP**: contract alignment and Project recipe catalogue; Scene duration following a reference Asset; `delegated` source with Providers configured per Project and a schema composed dynamically; two catalogue recipes (letter capture, chat mock) as configuration, with no product-specific code.
- **demo-video-mcp**: finish and merge its contract v2 branch, keep letter capture and chat mock, delete the marketing composition, migrate former data through the drain-and-migrate procedure.
- **Shared suite**: the contract document, the fake production MCP (with a Provider mode and a configurable catalogue) and the contract tests live in one private repository; the video-specific former tests are removed, the tests of the other MCPs stay and skip cleanly without a server.
- **Hubs**: a Generic Video Template at the new Template version; the former video Templates of the private hub are deactivated, not deleted.
- **Branches**: one integration branch per repository (see above); ticket branches merge into it.

## Testing Decisions

A good test checks external behaviour through a public entry point and survives a refactor: no assertion on internal functions, table layout or call order beyond what the contract states.

Four seams, one per layer:

1. **OpenGroow journey, against the fake production MCP.** Convex tests drive the whole path: provisioning, selection, Brief, Content generation and validation, submission, Job follow-up, video retrieval, withdrawal, Schedules, migration. Prior art: the production manifest, production failures, production recipes and production MCP isolation tests, and the in-test fake production MCP helper. The shared fake replaces that helper's former shapes.
2. **MCP servers, through the shared contract suite.** The same tests run against the fake, then against the Generic Video MCP and demo-video-mcp when `RUN_REAL_CONTRACT=1`; calls that spend money need `RUN_EXPENSIVE=1`. Prior art: the existing contract tests of the shared repository. The suite must fail against a server that still returns the former names.
3. **Hub validation.** The `groowhub-cli` validator tests cover the provider key, the version rule and the "Bundled Recipe or Provider" rule. Prior art: its existing validator tests.
4. **Manual end-to-end acceptance with real services** (OpenGroow issue #258), recorded on the issue: activation, synchronisation, selection, Brief, Content, submission, delegation, follow-up, video, withdrawal, migration on a Project with Freeform, Bundled and Custom Recipes.

Not tested through new seams: internal helpers, storage layout, UI styling beyond the origin and availability states.

## Out of Scope

- Roadmap items R1 to R6 of the Generic Video MCP, Kokoro, synchronised captions, audio engine, graphic primitives, Content constraints, Narrative Marketing.
- Replacing the former production deployment: it keeps the parity gate and is tracked separately.
- Moneyprinterturbo alignment.
- Inter-Agent communication, schema copies, compatibility aliases.
- Editing a Provided Recipe in place.

## Further Notes

- Epic: OpenGroow/OpenGroow#251, children #252 to #258; other repositories: mcp-compat-tests#1, groowhub#31, private-groowhub#33, video-mcp#34 (plus #23, #24, #31 of video-mcp), demo-video-mcp PR #132 and #133 (parity gate).
- ADR-093 (PR #250) is still proposed; the Template contract and Provided Recipe work waits on its acceptance.
- Open points: Refresh per Agent or per Project; read-only Provided Recipes; the exact list of former video Templates in the private hub.
