# PRD — OpenGroow: Template contract v3, contract v2 client, Provided Recipes

**Status: Superseded by `docs/prd/generic-mcp-integration.md` (ADR-094).** Workstreams C6 and C8 (contract v2 client, Recipe Provider, Provided Recipes) are replaced by native tool discovery, Manifest v4 and independent Recipes. What remains valid is only what the new PRD reuses: Convex-only isolation of the production server, the retain-identity-and-history rule (applied now to the conversion of Provided Recipes into Custom Recipes) and the schema cache idea (now keyed by fingerprint). Kept for history; do not implement.

Part of `docs/prd/production-recipes-v2-programme.md`. Workstreams **C6** and **C8**. Decision: ADR-093 (amends ADR-091, ADR-092). Builds on `docs/prd/production-recipes-v2.md`, whose §5 (MCP contract) is replaced by `mcp-compat-tests/docs/production-contract.md` v2. Principle: consistency over backward compatibility; historical data preserved.

## Goal

Drive any production MCP through one contract, and let a Template draw part of its recipes from its MCP's catalogue, without a second abstraction, without copying a schema and without Agents talking to each other.

## C6 — Contract v2 client and Template contract v3 (no Provider yet)

- The production client uses v2 names: `jobId`, `get_job_status`, `get_video` for `videoUrl`; statuses limited to the four values; no `runSuccessStatus`; the Run id is the idempotency key. The error classifier maps the classes of the contract, with configuration errors (terminal) separate from transient ones. A transient error at submission is retried with the same key; a Job that ended `failed` is final, and a new attempt uses a new key (contract, idempotency rule 5). An automatic new attempt after a failed Job is made only for a retryable error and is bounded in number and in delay; a terminal error never triggers one.
- Schema cache keyed by `revision`; the stored recipe is the resolved one returned by `validate_recipe`.
- `review.path` is no longer read for production Templates (the `get_video` result gives the URL). Existing Runs, Missions and Publications keep their stored URLs and Snapshots untouched.
- Template contract: `production: { server, produceTool }`, `recipeProvider: true` (optional), Convex-only isolation applied to the production server, the rule "at least one Bundled Recipe or `recipeProvider: true`". The closed key sets (`manifest-keys.ts`) change with the reader, the `groowhub-cli` release and the `schemaVersion` 3 bump in one step.
- One production Mission type per Template (`produce_video`), no payload field; the Mission Brief is the only input.
Acceptance: a Template at `schemaVersion` 3 with one Bundled Recipe and a fake v2 MCP completes a Mission end to end; a v1 server is refused with an explicit error; old Runs still display; `groowhub-cli` rejects `recipeProvider` on a Template version below 3.
Depends on: C0.

## C8 — Provided Recipes

- Data: optional `provided: { server, id }` and `withdrawnAt` on `productionRecipes`; no new table. `sameContent` includes `technicalRecipe`. A Version is written only when the content changes.
- Provisioning: an action reads `list_recipes` (no mutation calls an MCP), validates each recipe with `validate_recipe`, then a mutation applies: new recipes, new Versions, withdrawals. Triggers: install, update, activation, backfill, and a "Refresh" action. A failed, partial or unreadable answer changes nothing.
- Lifecycle: withdrawn only after a successful complete catalogue lacking the id; keeps identity, origin and Versions; labelled; not selectable; can be duplicated to Custom; its Schedules are paused with reason `recipe_withdrawn`, never switched automatically; a returning id restores availability (Schedules are resumed manually). Availability (`withdrawnAt`) and compatibility (validation record) stay separate; selectable = available and compatible.
- Instructions optional; the description is rendered as context when absent.
- The Strategy Internal MCP exposes origin and availability and omits withdrawn recipes; Bundled retire-to-Custom is unchanged.
Acceptance: provisioning is idempotent; a second identical refresh writes nothing; a changed technical recipe writes one new Version and leaves old Snapshots intact; a catalogue error leaves every recipe as it was; an empty valid catalogue withdraws the previously provided recipes; a recipe of an unconfigured type is available but incompatible; Schedules of a withdrawn recipe are paused with the distinct reason.
Depends on: C6, and C2 or C5 for a real catalogue (the fake until then).

## Documentation

Update `GLOSSARY.md`/`docs/domain/marketing-engine.md` and `templates.md` (Recipe Provider, Provided Recipe, withdrawn), `TEMPLATE_DEVELOPMENT.md`, and mark §5 of `production-recipes-v2.md` as replaced by the shared contract.

## Open point to settle during C6

Whether the "Refresh" action is per Agent or per Project (default: per Agent, the unit that owns the Template and its recipes).
