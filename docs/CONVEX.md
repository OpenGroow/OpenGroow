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

Convex refuses a stored or transported field name that starts with `$` or `_` (and a record key that is empty or not printable ASCII). Two kinds of JSON hold such keys: a Technical Recipe (its fixed values are native tool arguments whose keys we do not control, such as `_meta` or `$ref`, ADR-094) and a JSON Schema (`$ref`, `$defs`, `$schema`, `$id`).

- A JSON Schema read from an MCP or shipped as a Schema Override is stored as a **JSON string** (`mcpToolSchemas.*SchemaJson`, canonical, sorted keys) and parsed on read. It is never altered; its fingerprint is the sha256 of that canonical text.
- A Technical Recipe is stored as **JSON text** too (`technicalRecipe` is a string, canonical, sorted keys), including in a function argument, a query result and a Recipe Snapshot. Serialise where it enters Convex (`serializeTechnicalRecipe`, `apps/convex/technical_recipe.ts`) and parse (`parseTechnicalRecipe`) only where it is read: the production MCP call, validation, the Dashboard editor. There is no key escaping: an object that holds such keys never crosses Convex as an object.
- **Legacy object form (compatibility rule).** Rows written before 2026-12 (and deployments that already hold them, contract v3) store a Technical Recipe as an **object**. `technicalRecipeV` is therefore `v.union(v.string(), v.record(v.string(), v.any()))` (text current, object legacy); function arguments use `technicalRecipeTextV` (text only). Never read the stored value directly: `parseTechnicalRecipe` accepts both, `canonicalTechnicalRecipe` / `technicalRecipeText` give the canonical text of either (comparisons such as `sameContent` and every query returned to the Dashboard go through them). A new write is always text; a path that copies a version (`cleanContent`, `buildRecipeSnapshot`) normalises lazily. There is no bulk migration: legacy objects can never hold `$`/`_` keys, so they are safe to read.
- A test that reads such a value across `t.run` returns JSON text and parses it outside.
