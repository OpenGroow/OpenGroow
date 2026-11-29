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
