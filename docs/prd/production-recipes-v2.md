# PRD — Production Recipes V2: Technical Configuration & Content Generation

Decision: ADR-092 (amends ADR-083, ADR-087, ADR-091). Builds on `docs/prd/recipe-first-production.md`.

**Note (ADR-094):** the fixed MCP contract of §5 is retired by `docs/prd/generic-mcp-integration.md`; it stays the implemented model until that PRD's roadmap reaches step 7.

**Status:** Implemented (tickets #233 to #246 merged, clean-up #247). Deployment order and the manual steps that remain: `docs/ROLLOUT_PRODUCTION_RECIPES_V2.md`.

## 1. Context

Today a Production Recipe is creative text. The technical configuration of a production lives in the Template's markdown and in Mission fields, the Production Agent retypes it into a manifest and calls the MCP itself, and OpenGroow stores nothing of what was sent. The Default Recipe exists to give "freeform" content, which cannot hold a technical configuration. A Mission has no Brief of its own.

## 2. Objectives

- A recipe carries the complete technical configuration, validated by the MCP, so the same configuration reproduces the same structure every time.
- The Production Agent writes content only and cannot change the configuration.
- OpenGroow assembles the Production Manifest deterministically, stores it on the Run, and keeps it readable.
- Every creative Mission selects a recipe explicitly. No Default Recipe.
- Versions, snapshots, analytics attribution and the Strategic Memory are unchanged.

## 3. Out of scope

Variables, Fixed/Guided/Automatic modes, a Compiler in OpenGroow, Production Skills, Recipe Testing, marketplace, creating a Mission from a Planned Content. A Mission type that does not declare `production` keeps its current pipeline (§7.12).

### Recipe Editor: scope and limits

OpenGroow is a marketing orchestrator, not a media editor. The Recipe Editor of this version offers exactly:

- a JSON editor of the Technical Recipe;
- a text editor of the Creative Instructions;
- editing a recipe by AI in natural language: the owner describes the change and Recipe Generation (§7.9) returns a complete proposal from the existing recipe (`baseRecipeId`), which the owner reviews in the editor and saves as the next Version;
- validation by the MCP (§7.1), whose issues the editor shows as they are;
- reading the real productions of a recipe (§7.13).

Non-goals, for the editor and for OpenGroow as a whole:

- no graphical editor, and no form generated from the Recipe Schema beyond what is needed to show its issues;
- no layout engine, and no visual description language of OpenGroow's own: the only language is the MCP's Recipe Schema;
- no dynamic preview of a recipe or of a content in OpenGroow. If a preview is introduced later, it is the production MCP's responsibility, exposed as an MCP capability, never rendered by OpenGroow;
- no interpretation of the Technical Recipe by OpenGroow beyond storing, validating through the MCP and submitting it.

## 4. Vocabulary

Two equations, used everywhere (code, UI, docs):

- **Production Recipe = Technical Recipe + Creative Instructions.**
- **Production Manifest = Technical Recipe + Production Content + `schemaVersion`.**

| Term | Meaning |
|---|---|
| **Technical Recipe** | The complete technical configuration, valid against the Recipe Schema. **Not an entity**: no table, no identity, no lifecycle. It is the `technicalRecipe` part of a Recipe Version. |
| **Creative Instructions** | `instructions` and `constraints` of a Recipe Version: guidance text, never validated. |
| **Recipe Version** | One immutable save of a Production Recipe: Technical Recipe + Creative Instructions. Never patched. |
| **Recipe Schema** / **Content Schema** | What the MCP accepts as a Technical Recipe / expects as Production Content for one Technical Recipe (`get_content_schema`). |
| **Production Content** | What the Production Agent writes, valid against the Content Schema. |
| **Production Manifest** | What OpenGroow submits to the MCP. Always written in full: "manifest" alone means the Template manifest. On the wire the MCP names the Technical Recipe `recipe` and the Production Content `content`. |
| **Mission Brief** | The user's intention for one Mission. |

A permanent prompt is Technical Recipe; a generation instruction is Creative Instructions; a generated prompt is Production Content.

**Glossary and domain docs to update when this ships** (checked against `GLOSSARY.md`, which today has no Technical Recipe, Creative Instructions, Production Content or Production Manifest): redefine Production Recipe, Recipe Version, Recipe Snapshot, Bundled Recipe, Recipe Proposal, Recipe Generation, Mission Brief; remove Default Recipe; add the six new terms. _Avoid_: "technical configuration" or "recipe config" as a noun, "freeform", "Default Recipe", a bare "manifest" or "content" for the production's, and any table or entity for the Technical Recipe.

## 5. MCP contract

Fixed names, not declared: `get_recipe_schema()`, `validate_recipe(recipe)`, `get_content_schema(recipe)`, `validate_manifest(manifest)`. The production tool is declared (`produceTool`) and takes the Production Manifest and an idempotency key.

- Every schema response carries `schemaVersion`, an opaque string (`"2"`, `"2.1"`, `"2025-01"`): never parsed or compared, only copied verbatim. The Production Manifest repeats it as the same string; a number is a `schema_version_mismatch` for the MCP. A missing one is an explicit failure (`schema_version_missing`), never a default.
- **Errors use the existing MCP error contract v1** (`errorCategory`, `errorCode`, `isRetryable`, `retry`, `issues`). The four classes OpenGroow tells apart are fixed:

  | Class | `errorCategory` / `errorCode` | OpenGroow's reaction |
  |---|---|---|
  | Recipe invalid | `validation` / `recipe_invalid` | The Run fails (`recipe_invalid`). The Agent never runs again. |
  | Content invalid | `validation` / `content_invalid`, with `issues` | The Agent writes the content again with the issues, within its budget. |
  | Version mismatch | `conflict` / `schema_version_mismatch`, with the supported `schemaVersion` | The Run fails (`schema_version_mismatch`) and the version's validation is recorded as stale (§7.1). The Agent never runs again. |
  | Transient | `external_api` or `database`, `isRetryable: true`, or no answer, timeout, 5xx | The same stored Production Manifest is submitted again (§7.7). |

  Anything else, or an answer that cannot be read, is a terminal failure, never a retry. `idempotency_conflict` (same key, different Production Manifest) is also terminal.
- **`produceTool` is idempotent by key, enforced by the MCP, not by its clients.** The key is the Run id. The MCP enforces uniqueness atomically per Project: any number of concurrent or repeated submissions with one key start one production and all get the same job; the same key with a different Production Manifest is `idempotency_conflict`; a key outlives its job record. This is a precondition to declare `production` on a server, checked by a contract test that submits concurrently. Nothing in `mcp-compat-tests` shows it today.
- OpenGroow calls these tools from Convex actions (`callMcpTool`, `resolveTemplateMcpEndpoint`, the Project's key). No mutation calls an MCP. `callMcpTool` today throws the envelope as text: it throws a typed error carrying the parsed envelope instead, which the production code classifies and `tryRecoverJobFailureFromToolError` already half does.

## 6. Template contract (`schemaVersion: 3`)

- A Mission type may declare `production: { server, produceTool }`. Only a creative type may.
- A recipe file may declare `technicalRecipe` (an object) and `schemaVersion`. `default` is removed from the recipe declaration and its "exactly one" rule; `prompt` stays accepted only by readers of older versions.
- A creative Mission type that declares `production` ships at least one complete Bundled Recipe, each with a `technicalRecipe`. A Mission type without `production` ships recipes with Creative Instructions only, as today.
- A server named by `production` is Convex-only for the whole Template: the validator refuses a Template where a Mission type without `production` declares an External Job or review on it.
- A Template's `defaultSchedule` for a creative type names a Bundled Recipe by id (`recipe: <id>`).
- The validator (`groowhub-cli`) checks these keys; it cannot reach the MCP, so it does not check `technicalRecipe` against the schema.

## 7. Behaviour

1. **Immutability and validation.** A Recipe Version is never patched: its `technicalRecipe`, `instructions` and `constraints` are written once at insertion (the code has no `patch` of `productionRecipeVersions` today, and this stays true). Validation is a separate append-only table, `recipeVersionValidations`: `{ recipeId, version, status: accepted | rejected | stale, schemaVersion, validatedAt, issues? }`. A version is **usable** when its latest record is `accepted`. A Custom recipe is saved through a Node action that calls `validate_recipe` and then a mutation that inserts the Version and its `accepted` record together; a rejection inserts nothing. Revalidating an unchanged version appends a record, never a Version.
2. **Bundled Recipes.** Provisioning (a mutation) inserts the Version with no record; a scheduled action validates it and appends the record. Until then it cannot be selected for a `production` Mission type, and its Schedules are paused with the existing reason `recipe unavailable`.
3. **Recipe Schema cache.** Keyed by Project, Template and server, with `schemaVersion` and fetch date. Refreshed when the Recipe Editor opens, a version is saved or a Template updates. When the MCP cannot be reached the editor shows the cached schema read-only and Save is disabled. No stored draft: the draft is the form. The cache never decides validity.
4. **Mission creation.** Unchanged rule (explicit compatible recipe, snapshot), plus: for a `production` type the version taken must be usable. The snapshot also copies `technicalRecipe` and its `schemaVersion`. A `brief` is accepted and stored on the Mission.
5. **Dispatch.** For a `production` Mission type the dispatch action first refuses the Run (`isolation_pending`) if the Agent's stored `mcpServerKeys` still contain the production server (§7.8). It then calls `get_content_schema` with the snapshot's Technical Recipe; a recipe or version error ends the Run here, before the Agent has run. It renders three sections in `context.md`: `Production Recipe` (Creative Instructions only), `Mission Brief`, `Content Schema`. The Content Schema is therefore kept in the Run's existing context snapshot (ADR-050) and not stored a second time. The Template's markdown for such a type no longer mentions the MCP.
6. **Agent result.** The result file is `{ status: "success", content, publishable }` or `failed`. `decideReconciliation` returns a new `submitProduction` decision, handled in `reconcileRun`.
7. **Submission** (in `reconcileRun`):
   1. A mutation **claims** the submission (`run.production.submitClaimedAt`, a short lease): the 10 s tick has no per-Run guard today, so two overlapping ticks must not both submit. The lease expires, so a crashed submitter does not block the Run.
   2. Assemble the Production Manifest from the snapshot's Technical Recipe, the Production Content and `schemaVersion`, and **store it on the Run** (`run.production.manifest`, size-capped; over the cap the Run fails `manifest_too_large`) before any call.
   3. `validate_manifest`, then `produceTool` with the Run id as key. Success: `markAwaitingJob` with the `jobId` and the `publishable` text part. Polling, timeouts and the `publish.resource` fetch are unchanged.
   4. Failures follow the table of §5. **Content**: the existing invalid-output path (`markFailedRetryable`, issues fed back through `context.md`, bounded by `MAX_RETRYABLE_JOB_FAILURES`). **Recipe, version, anything else**: `markFailed`, no resume, no Agent run, and a message telling the owner to fix the recipe. A manual Mission retry fails fast at dispatch (§7.5) until the recipe is fixed. **Transient**: the Run stays `running`, `run.production.submitAttempts` is incremented, and the same stored Production Manifest is submitted at the next tick, with the shared bounded-retry primitive (ADR-033); the budget spent, the Run fails `production_submit_failed`, which the Mission page offers to retry. The Production Agent is never run again for a failure that is not about the content.
8. **Isolation.** The runtime's MCP servers are one list for the whole Project (`openclaw.json`, `mcp.servers`, edited by `mergeMcpServers` and `removeMcpServers` in `control-socket-mcp.js`), not per Agent. A server named by `production` is left out of `resolveMcpServers` and gets no Authorization header in `mergeRuntimeMcpServers`. On Template update and in `reconcile` (ADR-054) the keys an Agent should expose are recomputed; keys no longer exposed are removed with `RUNTIME_MCP_SERVERS_REMOVE` (a key another active Agent still exposes stays, as at deactivation), and the Agent's `mcpServerKeys` is updated only when the removal is confirmed. `removeMcpServers` deletes the whole entry, so the Authorization header goes with it. The only other credential channel (`deliverRequirementToInstance`, a file in the runtime volume) is declared by a requirement that no `production` Template marks. After this the production credentials exist only in the Agent's configuration in Convex. Two safeguards make it a guarantee: the dispatch refusal of §7.5, and an acceptance test that reads `openclaw.json` after the resynchronisation.
9. **Recipe Generation.** The proposal gains `technicalRecipe` and an optional `baseRecipeId`. The Agent reads the Recipe Schema through a new Internal MCP tool (`get_recipe_schema`, served from the cache or live) and an existing recipe through `get_production_recipe`. The result is validated with `validate_recipe` in the action that persists it (`persistRecipeProposal`); a refusal uses the existing three-try loop with the reasons. The generation rules stop forbidding technical fields in the instructions and say they belong in `technicalRecipe`, and nowhere else.
10. **Default Recipe removed.** `isDefault` leaves the schema (widen, migrate, narrow), `defaultRecipeOf`, the Schedule backfill in `settleSchedules`, `createDefaults`' lookup, the Composer and Schedule form preselection, `list_production_recipes`' `isDefault` and the Strategy prompt line "prefer the Recipe with `isDefault: true`". A Schedule keeps its recipe.
11. **Mission Brief.** `brief` (optional, 4000 characters, the limit of Planned Content briefs) on `missions` and `schedules`, copied at creation. The form has a text area. Technical Mission fields made redundant by the Technical Recipe (a video format, a text position) are removed from the Template's `fields`.
12. **Legacy and rollout.** A stored Template version below `schemaVersion: 3` is outdated, as in ADR-091. Rollout: the MCP contract (errors, idempotency); the product reader and a new `groowhub-cli`; the CLI pin and the version 3 Templates in both hub repositories; one deployment with the pipeline, the isolation and the Default removal; then the Template updates, which provision the recipes and run the isolation resynchronisation.
13. **Reading the Production Manifest.** It stays on its Run for as long as the Run exists (no Run is deleted today). The Mission and Run pages show it read-only, with the schema version and the submission attempts. A new read-only Internal MCP tool, `get_production_manifest(runId)`, returns it to an Agent that analyses performance (Publications already expose their `runId`). It holds the Technical Recipe and the Production Content only, never a credential.

## 8. Data

- `productionRecipeVersions`: optional `technicalRecipe` and its `schemaVersion`, written at insertion. Old versions untouched; `prompt` stays readable and is no longer written.
- `recipeVersionValidations`: new, append-only (§7.1).
- `missions.recipeSnapshot`: optional `technicalRecipe` and its `schemaVersion`. No existing field is renamed or removed.
- `missions`, `schedules`: optional `brief`.
- `runs`: optional `production`: `{ manifest, submitAttempts, submitClaimedAt }`.
- A cache table of Recipe Schemas.
- No field on `publications`: attribution stays the snapshot.

## 9. Traceability, analytics and Strategic Memory

- **The chain.** Publication → Run (`publications.runId`, the Run that produced the output sent, copied from `missions.lastResultRunId`; absent on Publications older than ADR-084) → Mission (`runs.missionId`; `publications.missionId` always) → Recipe Snapshot (`missions.recipeSnapshot`) → Recipe Version (`recipeId` and `version`, index `by_recipe_version`). For a `production` Mission the Run is the one that holds the Production Manifest. The snapshot carries a full copy of the version, Technical Recipe included, so the chain stays readable after a recipe is deleted with its versions (ADR-090).
- **Analytics by recipe** reads `recipeSnapshot.recipeId` and `version` (`recipe_usage.ts`, `summarizeByRecipe`). A Technical Recipe edit is a new Version, so its effect is measured apart. Nothing in these readers changes.
- **Strategic Memory** references `recipeIds` and `publicationIds`. Identities are unchanged: no recipe row is created or replaced by this change.

## 10. Legacy recipes

- Bundled: the Template author adds `technicalRecipe`; provisioning appends a Version only when the content changed.
- Custom, written before V2: no automatic conversion. The Recipe Editor offers "complete the technical part", which copies a Bundled recipe's Technical Recipe, lets the user edit it and saves the next Version (history kept). Recipe Generation can also do it.
- A `freeform` Bundled recipe is kept by completing it, or dropped from the Template, in which case it becomes Custom (ADR-091).
- Snapshots and Missions are never rewritten; a Mission pinned to an outdated version starts no new Run.

## 11. Acceptance criteria

- No Recipe Version is ever modified after insertion; the validation of a version is a separate record; a version without an `accepted` latest record is selected by no `production` Mission, Schedule or Planned Content.
- The four error classes of §5 are told apart; a recipe, version or unreadable-answer failure never starts the Production Agent again, and a content failure always does, within its budget; a transient failure never does.
- Concurrent submissions of one Run, from OpenGroow or replayed after a crash, start one production and give one job (contract test against the MCP, and a server test with overlapping ticks).
- After the resynchronisation, the Project's `openclaw.json` has no entry, hence no Authorization header, for the production server, including for an Agent activated before this change; until then a `production` Run is refused. The Agent's `mcpServerKeys` no longer lists it.
- The Production Manifest sent is exactly the snapshot's Technical Recipe, the Production Content and `schemaVersion`; it is on the Run, shown in the dashboard and returned by `get_production_manifest`, and holds no credential.
- For a Publication of a `production` Mission, Publication → Run → Mission → Recipe Snapshot → Recipe Version resolves, and the Run's Production Manifest is the one of the Run the Publication names; it still resolves, from the snapshot, after the recipe is deleted.
- Analytics by recipe, by version and by platform, the recipe usage counters and the Strategic Memory references return the same figures before and after the migration on the same data; attributed Publications stay attributed and unattributed ones stay unattributed.
- The glossary and the domain docs use Production Recipe = Technical Recipe + Creative Instructions and Production Manifest = Technical Recipe + Production Content + `schemaVersion`; no table or entity exists for the Technical Recipe.
- Selecting a recipe is mandatory in the Composer, Schedules and Planned Contents, with no preselection. A Mission type without `production` behaves as before.

## 12. Test plan

- **Server:** versions never patched (a test that fails on any `patch`); validation records (accepted, rejected, stale, revalidation, unvalidated Bundled and its Schedule pause); Production Manifest assembly (byte-equality with the snapshot); `submitProduction` for each error class and for a budget spent; the claim with overlapping ticks and an expired lease; replay after a crash with the same key; the recipe error at dispatch before the Agent runs; no MCP call in a mutation; Brief copied on retry and revision; Default removal migration with existing Schedules untouched; resynchronisation of an active Agent (key removed, `mcpServerKeys` updated, reference counts, failure keeps the dispatch refusal); `get_production_manifest`; Recipe Generation with `technicalRecipe`, a refused proposal retried.
- **Runtime:** `fake-openclaw` after a removal has no entry and no header; the same check on a real gateway, including whether a running session still lists the tools (open point).
- **Package:** `production` and `technicalRecipe` validation, the Convex-only rule, `default` refused from version 3, version 2 readable.
- **Dashboard:** no preselection, Brief field, Technical Recipe editor and offline read-only state, "complete the technical part", the Production Manifest view.
- **Regression:** a Mission type without `production` end to end; a fixture of attributed and unattributed Publications with Strategic Memory references read before and after.
- **Contract (with the MCP):** the error classes, concurrent idempotent `produce`, `schemaVersion` mismatch.

## 13. Implementation plan

1. MCP contract: the four tools, `schemaVersion`, the error classes, idempotency under concurrency. Nothing starts before this is agreed and the contract tests exist.
2. Template contract: `production`, `technicalRecipe`, no `default`, the Convex-only rule, `schemaVersion: 3`; `groowhub-cli` release.
3. Schema, widen step: `technicalRecipe` on versions and the snapshot, `recipeVersionValidations`, Brief, `runs.production`, the schema cache.
4. `callMcpTool` typed errors and the error classifier.
5. Recipe save and validation actions, cache, Bundled validation, compatibility check.
6. Default Recipe removal and the Schedule `recipe: <id>`.
7. Brief: rendering, forms, Template fields cleanup.
8. Dispatch sections, `submitProduction`, the claim, the Production Manifest on the Run.
9. Isolation: server exposure, credentials, resynchronisation, the dispatch refusal.
10. Recipe Editor: Technical Recipe, offline read, complete-the-technical-part; Production Manifest view and `get_production_manifest`.
11. Recipe Generation: tool, proposal, validation, rules.
12. Hub: version 3 Templates with complete Bundled Recipes, markdown reduced to "read the recipe and the Brief, write the content", Strategy prompt.
13. Rollout and clean-up: deployment, Template updates, migration narrowing `isDefault`; deletion of the former pipeline once no Template uses it.
14. Documentation: glossary (§4), domain docs, `TEMPLATE_DEVELOPMENT.md`.

## 14. Open points

- The exact wire shape of the MCP error codes of §5 and of the idempotency answer, to fix with the MCP.
- Whether `get_recipe_schema` needs a Project key. If it does, the editor of a recipe whose Agent was deleted works from the cache only.
- Whether the OpenClaw gateway needs a reload for a removed server to leave a running session; `removeMcpServers` only edits the file. To be tested on the real gateway (§12).
- Whether the cron guarantees one tick at a time; the claim of §7.7 makes the answer not matter for correctness.
