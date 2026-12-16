This project uses [Convex](https://convex.dev) as its backend.

When working on Convex code, **always read `apps/convex/_generated/ai/guidelines.md` first** for important guidelines on how to correctly use Convex APIs and patterns. The file contains rules that override what you may have learned about Convex from training data.

- `commands` — downstream orders (Dashboard → OpenClaw). Keyed by Convex `_id` for idempotency.
- `events` — upstream signals (OpenClaw → Dashboard). De-duped on `(instanceId, eventId)`.
- `projects` — the Project as its own entity: stable id, owner, display name, settings (ADR-066).
- `instances` — the runtime of a Project: lifecycle state for each OpenClaw VM (provisioning → running → stopped), linked by `projectId`.
- `connectTickets` — short-lived tickets for the `openclaw-connect` relay pairing flow.

## Node-only code

If a Convex-related module needs Node APIs such as `node:fs`, `node:path`, `node:url`, or any other Node-only runtime function, always split it:

- keep the Node implementation in a Node-only entrypoint
- move shared types into a type-only or shared subpath
- make browser/client/dashboard code import only the shared or type-only subpath

Do not expose Node-only imports from a package entrypoint that is also consumed by the dashboard or other bundled frontend code, otherwise the bundler may try to resolve those modules in the wrong runtime.

## Field names Convex refuses

Convex refuses a field name (an object key or a record key) that is empty, starts with `$` or `_`, is longer than 1024 characters or holds a character outside printable ASCII (0x20-0x7E). Two kinds of JSON can hold such keys, and they are stored differently (ADR-094):

- A JSON Schema read from an MCP or shipped as a Schema Override (`$ref`, `$defs`, `$schema`, `$id` are legitimate) is stored as a **JSON string** (`mcpToolSchemas.*SchemaJson`, canonical, sorted keys) and parsed on read. It is never altered; its fingerprint is the sha256 of that canonical text. A test that reads such a value across `t.run` returns JSON text and parses it outside.
- A Technical Recipe is stored as a **native Convex object** (`technicalRecipe` is `v.record(v.string(), v.any())`: schema, function arguments, queries, Recipe Snapshots, Provided and Bundled Recipes, production runs, the Dashboard). There is no codec and no serialisation specific to it; two recipes are the same when they are structurally equal, key order aside (`sameJson`).
- **Known MVP limitation (of OpenGroow's storage, not of the MCP standard).** A Technical Recipe holds native tool arguments, so a tool whose arguments need a key Convex refuses (`_meta`, `$ref`, ...) cannot have such a key in a recipe. OpenGroow refuses it explicitly and early, with a JSON Pointer, rather than letting a Convex function fail: `technicalRecipe /scenes/0/elements/0/meta/_x: key "_x" cannot be stored by Convex (MVP limitation: ...)`. The one pure function is `technicalRecipeKeyProblem` (`packages/agent-templates/src/technical-recipe-keys.ts`, RFC 6901 escaping `~0` / `~1` in the pointer). Package validation, Bundled Recipe provisioning, proposal generation, Recipe saves and the Dashboard editor enforce this restriction.
- Dev deployments that ran an earlier state of this branch may hold Recipe rows written as **text**: they are not read any more (there is no tolerant read) and must be deleted or reset.

### Upgrading from proprietary production

Before rolling out the native engine, check each deployment for current or staged Templates with version 3 production, a Recipe Provider, or the retired internal schema tool. Drain Runs and Schedules pinned to these Templates and update the packages before upgrading. An owner can still read historical Missions, manifests and Publications.

The bootstrap runs `migrations:runAll`. It keeps each former catalogue Recipe and its Versions under the same IDs, preserves the description previously used as creative instructions, clears the retired schema cache, and clears the pause reason of a Schedule whose Provided Recipe was withdrawn without changing its status. The storage fields these migrations read stay in the schema so that Convex can load existing rows before they run. A Recipe carries no validation verdict (ADR-110): no migration revalidates or pauses anything, and the tool schema is checked when a Recipe is saved and when a Run is dispatched.

### Recipe file property rename

Bundled Recipe files use `parameters`; new packages containing `technicalRecipe` are rejected. The `renameInstalledRecipeParameters` migration renames the property in previously stored `templateFiles`, preserving arguments and recalculating each installed package digest. It runs before Bundled Recipe provisioning during bootstrap. For an already-running deployment, run `migrations:migrateInstalledRecipeParameters` against that deployment before reopening the Dashboard. Internal Recipe Versions and Mission snapshots retain their existing fields.
