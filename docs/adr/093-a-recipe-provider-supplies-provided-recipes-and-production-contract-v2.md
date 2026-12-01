# ADR-093: A Template may declare a Recipe Provider; Provided Recipes are Production Recipes whose technical part comes from the MCP; the production contract is v2

**Status:** Superseded by ADR-094 (the Recipe Provider, Provided Recipes and the fixed production contract v2 are retired; they stay documented while a Template depends on them). Was: Proposed. Amends ADR-091 (a Template no longer needs a Bundled Recipe if it declares a Recipe Provider; the retire-to-Custom rule is unchanged for Bundled Recipes) and ADR-092 (the contract gains `get_job_status`, `get_video`, `list_recipes`, `revision` and resolved recipes, and loses every alias).

## Context

ADR-092 gives each Template static Bundled Recipes. A product-specific recipe (a given site, a given app) cannot live in a universal Template, and the production MCP, which owns the Recipe Schema, is the natural owner of its catalogue. The two production MCPs (Video MCP, demo-video-mcp) must also be driven by one contract, not two.

## Decision

- **The consistency of the target architecture outranks backward compatibility.** No field, alias, tool or behaviour is kept only for former consumers. Historical data (Runs, Missions, Publications, Recipe Snapshots) is never deleted or rewritten. The Recipe Versions of a Freeform Recipe that the migration deletes go with it, as ADR-090 has it for any deleted recipe; the Snapshots of the Missions that used it keep their own full copy, so they stay readable.
- **Production contract v2** (`mcp-compat-tests/docs/production-contract.md`): `jobId` only (`Run` stays an OpenGroow concept), `get_job_status`, `get_video` as the only source of `videoUrl`, `revision` on `get_recipe_schema`, resolved recipe returned by `validate_recipe`, and an optional `list_recipes`. A Template's `review.path` is not declared by new Templates.
- **`recipeProvider: true`** on a Template manifest (`schemaVersion` 3) says that the server named by `production` exposes `list_recipes`. The tool is mandatory only then. A Template needs at least one Bundled Recipe or `recipeProvider: true`. Provisioning is Convex-only with the same isolation as the production server.
- **A Provided Recipe is a Production Recipe** carrying `provided: { server, id }` and `withdrawnAt` on the existing `productionRecipes`; no new table. Its identity is (Project, Template, Mission type, server, id). Its versions are the resolved `technicalRecipe` of the catalogue plus `instructions`/`constraints` (the description serves as context if absent). A new Version is written only when content changes, which includes the technical recipe.
- **Availability and technical compatibility are independent.** A recipe is withdrawn only after a complete, successful `list_recipes` that lacks its id; a failed or unreadable call changes nothing. A withdrawn recipe keeps its identity, origin and versions, is labelled, is no longer selectable and can be duplicated to Custom; its Schedules are paused with their own reason. Compatibility is the validation record (accepted, rejected, stale). Selectable = available and compatible. The Strategy Internal MCP exposes origin and availability and omits withdrawn recipes. Bundled recipes keep their retire-to-Custom rule (a deliberate asymmetry: a Template is not a catalogue owner).
- **Provisioning** triggers on install, update, activation and backfill. An action reads the catalogue (no mutation calls the MCP), then a mutation applies it. The recipe is validated with `validate_recipe` and the resolved recipe is what is stored.
- **One production Mission type per Template** (`produce_video`), no payload field: the recipe fixes the structure and the Mission Brief carries the intent. Two universal Templates exist: Video (Video MCP) and Demo (demo-video-mcp). Neither bundles product-specific recipes.
- **No inter-Agent communication, no schema copy**: OpenGroow reads the catalogue and the schemas of its Template's server only.

## Consequences

The manifest key sets (`manifest-keys.ts`) change, so the reader, `groowhub-cli` and the `schemaVersion` bump ship together, in the order of ADR-091's rollout. `list_recipes` of the Video MCP may fail with `provider_unavailable` when a nested Provider is down; OpenGroow then changes nothing.
