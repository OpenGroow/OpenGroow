# PRD — Generic MCP Integration and Composable Production Recipes

**Status:** ADR-094 is accepted and supersedes ADR-092 and ADR-093. Native single-tool execution, generated values, asynchronous polling and video Review are implemented. Recipe References and multi-production planning remain on the roadmap. Replaces `docs/prd/provided-recipes.md` and the OpenGroow workstreams of `docs/prd/production-recipes-v2-programme.md`; §5 of `docs/prd/production-recipes-v2.md` is replaced by §6 and §7 below.

This document is self-contained: it is the reference for the whole implementation. Until a step of §20 ships, the mechanisms of ADR-092 and ADR-093 described in `GLOSSARY.md` and `docs/domain/marketing-engine.md` remain the implemented model and stay supported. Ids and URLs below are placeholders (`example.com`, `@example/...`).

## 1. Goal

OpenGroow integrates standard MCP servers **without modifying them**, builds Production Recipes from their native tool schemas, and composes several independent productions into one final marketing content.

An MCP does not know OpenGroow, its Recipes, its Missions or the other installed MCPs. OpenGroow alone plans, resolves parameters, composes and orchestrates.

An existing MCP is integrated through a declarative Agent Template alone whenever its capabilities allow it.

## 2. Principles

1. **MCP native first.** Use the standard mechanisms of the protocol (`tools/list`, `inputSchema`, `outputSchema`).
2. **Declarative integration.** The Template's Manifest says how OpenGroow uses a tool; it declares only what OpenGroow cannot obtain reliably from the MCP.
3. **Recipe-driven production.** A Recipe defines how the arguments of an operation are filled.
4. **Centralised orchestration.** OpenGroow owns dependencies between productions.
5. **Independent providers.** No MCP knows another MCP to take part in a composition.
6. **Deterministic execution.** Fixed values and references are resolved by code, never by an LLM.
7. **Composition is optional.** A Recipe may use one elementary capability or a complete production engine.
8. **Single production pipeline.** Every integration of the new contract runs through the same engine.
9. **Convention over declaration.** Defaults and reuse of existing building blocks come before any new field or file.

## 3. Scope

### In

Native tool discovery; schema cache; optional Schema Overrides; declarative Manifest; generic Production Recipes (Fixed, Generated, Reference); Artifact Inputs and Outputs; synchronous and asynchronous production; parallel productions with bounded concurrency; validation; persistence, resume and idempotence; Review and Publication of the final content; attribution of performance to Recipes.

### Out (MVP)

Direct REST integration; remote Recipe catalogues; recursive composition; dynamic generation of productions (loops, `repeat`, a variable number of references); conditional workflows; expression or transformation languages; a generic multi-tool workflow engine; central media storage; downloading, copying or storing media in OpenGroow; Base64 and remote-local-file transfer; selective regeneration of one production; remote cancellation of MCP jobs; a generic secret-variable system in Recipes; systematic refactoring of MCPs into primitives; portability of a Recipe across implementations of a similar contract.

The architecture must not prevent adding other integration protocols later (§21).

**Not changed by this programme:** the former pipeline of Mission types with no `production` block (the Agent calls its MCP itself, `generativeMcpCall`, External Jobs, review); operational Mission types (SEO, scraping, engagement, …).

## 4. Vocabulary

Existing terms keep their name and are redefined only where noted. See `GLOSSARY.md` once the documentation step ships.

| Term | Meaning in the target model |
|---|---|
| **MCP Server / MCP Tool / Tool Schema** | Provider of technical capabilities / one operation / the structure of its arguments (`inputSchema`) and result (`outputSchema`). |
| **Effective Tool Schema** | The schema OpenGroow works with: the Schema Override if the Template ships one, else the native schema. Versioned by content fingerprint. |
| **Agent Template / Manifest** | Distributes an integration / declares how OpenGroow uses its tools (the `production` block of a Mission type). Holds no creative configuration. |
| **Mission type** | A business capability of a Template (`generate_image`, `produce_video`). |
| **Production Recipe** | Reusable know-how to produce one content with one Mission type of one Template: a Technical Recipe plus Creative Instructions, versioned. Bundled or Custom. |
| **Technical Recipe** | The tree of parameters of one tool call, each leaf being a Fixed value, a Generated value or a Recipe Reference. Not an entity: the `technicalRecipe` part of a Recipe Version. |
| **Creative Instructions** | The business concept grouping the `instructions` and `constraints` of a Recipe (both stay at the root of the Recipe, as today; there is no `creativeInstructions` object), plus the `role` of each reference. Direction for the Production Agent, never validated. |
| **Recipe Reference** | A declared dependency of a Recipe on another Recipe version, whose output fills a parameter. Part of the Recipe Version. |
| **Mission / Mission Brief** | The concrete production objective / what this Mission must produce. |
| **Recipe Snapshot** | What the Mission froze at creation: root and referenced Recipe Versions, Template versions, Effective Tool Schema fingerprints, integration identity. No credential. |
| **Production Plan** | The identity of one generation of a Mission: the generated values for every production, the dependencies, written once by the planning step, immutable once validated. A Mission has N Plans and a current Plan. Never "the Plan" alone (Content Plan is the editorial calendar). |
| **Production Content** | The values generated by the Production Agent for one Production Plan (what the `generate` markers stand for). |
| **Production** | One operation run by the Production Engine: the root production or an intermediate one (also called **Subjob**). One record type, identified by `(Production Plan, reference key)`, with a reserved key for the root. Not a Run. |
| **Production Manifest** | The final native arguments of one tool call, assembled by code, validated against the Effective Tool Schema. One per production. A composed Mission has one Production Plan and several Production Manifests. |
| **Production Artifact** | The technical result of a production (`kind`, URL, source production), intermediate or root. Distinct from **Artifact**, the final business deliverable shown to the user, which may simply point to the root's Production Artifact (one concept, not necessarily two tables). |
| **Artifact Input / Artifact Output** | Declared location in tool arguments able to receive a Production Artifact / declared location in a tool result holding one. |
| **Production Agent** | The existing Agent. Plans creatively and writes the Production Content. |
| **Production Engine** | Code that resolves, validates and assembles Production Manifests. |
| **Orchestration** | Code that handles dependencies, execution, parallelism, persistence and resume. |

Retired by this model: Recipe Provider, Provided Recipe, Recipe Schema and Content Schema as MCP-owned contracts, and the fixed tool set of ADR-092 (`get_recipe_schema`, `get_content_schema`, `validate_recipe`, `validate_manifest`, `list_recipes`).

## 5. Responsibilities

| Actor | Responsibility | Never |
|---|---|---|
| **Production Agent** | Creative decisions; writes the Production Content, in one planning phase, from the Brief, the Creative Instructions and the Mission-type guidance of every integration involved. | Calls a production tool, orchestrates, sees credentials, returns complete arguments or markers, edits a Fixed value. |
| **Production Engine** | Deterministic resolution, JSON Schema validation, assembly of Production Manifests. | Holds business rules of an MCP; branches on a Template or an MCP. |
| **Orchestration** | Dependencies, execution, parallelism, claim, persistence, resume, limits. | Makes creative choices. |
| **MCP** | Autonomous technical execution; owns its business rules. | Knows OpenGroow, a Recipe, another MCP. |
| **Agent Template** | Declares the integration, ships optional overrides, Bundled Recipes and instruction files. | Contains the creative configuration of a particular Recipe in its Manifest. |

## 6. Tool discovery and Effective Tool Schema

OpenGroow calls `tools/list` and keeps, per tool: name, description, `inputSchema`, `outputSchema` (when present). No OpenGroow-specific tool is required. In particular a compatible MCP does not have to expose `get_recipe_schema`, `get_content_schema`, `list_recipes`, `get_production_contract`, `validate_recipe` or `validate_manifest`.

**Cache.** Schemas are fetched when an integration is installed or activated and stored persistently. They are refreshed on a Template update, on a tool-list change notification when available, and on manual request. Opening the Recipe Editor never queries the MCP.

**Schema Overrides.** A Template may ship local JSON Schema files when the native schemas are insufficient:

```yaml
production:
  schemaOverrides:
    input: schemas/produce_video.input.json
    output: schemas/produce_video.output.json
```

Both are optional and independent. An override **replaces** the corresponding schema; there is no merge. The MCP stays responsible for its real behaviour.

**Fingerprint.** Effective Tool Schemas are versioned by content fingerprint. When a relevant change is detected, Recipes using the tool are revalidated and a production whose pinned fingerprint differs is revalidated before running (never replaced silently).

## 7. Agent Template Manifest (`schemaVersion: 4`)

The `production` block of a creative Mission type is extended. Several Mission types of one Template may declare it. Version 3 stays readable and runnable until the migration of its last consumer (§17).

| Field | Required | Meaning |
|---|---|---|
| `server` | yes | MCP server declared in the Template's `mcpServers`. Convex-only: isolated from the Agent as in ADR-092. |
| `produceTool` | yes | Tool whose arguments are the Production Manifest. |
| `schemaOverrides.input` / `.output` | no | §6. |
| `artifactOutputs[]` | no | Where the Production Artifact is read: `path` (JSON Pointer into the result) and `kind`. A Mission type declares **exactly one** entry in the MVP (the list shape leaves room for several named outputs later; no name exists yet). One output is one result **value**, not necessarily one URL: for a carousel it is the ordered list of slide URLs (§11.1). The MCP may return other metadata, but only this one result is a Production Artifact. |
| `artifactInputs[]` | no | Where a Production Artifact may be placed: `path` (JSON Pointer into the arguments, `*` allowed), `kind` (accepted), optional `when`, optional `valueTemplate`. |
| `async` | no | Asynchronous lifecycle (below). |
| `idempotency.argument` | no | Name of a native argument for which the MCP really guarantees idempotence. |
| `validateTool` | no | Optional technical validation call before submission. |

The existing `publish` declaration of a Mission type is **unchanged** (no `publish.artifact`, no naming convention): see §15. Review and Publication capabilities stay independent of the artifact contract: an MCP can produce an intermediate Production Artifact without being able to publish.

### 7.1 Path grammar

- All paths are **JSON Pointers** (RFC 6901). Numeric indices are allowed in standard pointers (e.g. to read a result inside an array returned by a third-party MCP).
- The segment `*` ("each element of an array") is an OpenGroow extension **allowed on Artifact Inputs only**. Output, status and job-id pointers never contain it.
- Output pointers are rooted at the tool result (`/structuredContent/videoUrl`); input pointers at the tool arguments.
- `when` is optional: an equality of a literal value on a property of the **immediate parent object** (`{ type: video }`). No operators, no indices, no filters.
- `valueTemplate` is optional; by default OpenGroow injects the URL itself. It accepts only the placeholders `{url}` and `{kind}`.
- Two Artifact Inputs matching the same location ambiguously are refused at installation. Two inputs on the same path are **not** ambiguous when their `when` conditions are disjoint (e.g. `{ type: video }` and `{ type: image }` on `/scenes/*/elements/*/source`, Appendix A, example 2); they are when a single element could satisfy both.
- No expression language, no code.

### 7.2 Asynchronous lifecycle

```yaml
async:
  jobId: /structuredContent/jobId            # in the initial result
  poll:
    tool: get_job_status
    arguments: { id: "{jobId}" }
    status: /structuredContent/state
    success: [done]                          # strict JSON literals (strings or numbers)
    failure: [failed]
  result:                                    # optional
    tool: get_video
    arguments: { id: "{jobId}" }
```

- `{jobId}` is the only placeholder allowed in polling and result arguments.
- `success` and `failure` take literal JSON values compared strictly.
- `result` is optional: when absent, Artifact Outputs are read from the terminal polling response; otherwise from the result tool's response.
- Polling is a fixed generic loop with a maximum delay. A status that is neither success nor failure keeps being polled. A malformed response or a missing status pointer is a **contract error**, not an intermediate status. A network failure while polling is transient.
- OpenGroow does not impose tool names (`get_job_status`, `get_video`): an MCP keeps its own conventions.
- A tool declared as `async.result` must be a read operation and never starts a new paid generation.

### 7.3 Example A — synchronous production (unmodified third-party image MCP)

*Abbreviated excerpts: a real manifest also declares `category`, `label`, `payload` and `publish` on the Mission type. Complete, valid packages are in Appendix A (A.1 to A.3).*

```yaml
schemaVersion: 4
mcpServers:
  - name: image-mcp
    transport: streamable-http
    url: https://images.example.com/mcp
missionTypes:
  - type: generate_image
    kind: creative
    agentsMd: generate_image.md        # editorial guidance only (§9.2)
    production:
      server: image-mcp
      produceTool: generate_image
      artifactOutputs:
        - path: /structuredContent/image_url
          kind: image
    recipes:
      - id: product-photo
        path: recipes/generate_image/product-photo.yml
```

```yaml
# recipes/generate_image/product-photo.yml
name: Product photography
instructions: Maintain a premium brand aesthetic.
technicalRecipe:
  width: 1080
  height: 1920
  style: realistic
  prompt:
    type: generate
    prompt: Create a product photography prompt based on the Mission Brief.
```

No asynchronous configuration is needed: OpenGroow discovers the schema of `generate_image` itself.

### 7.4 Example B — asynchronous production

```yaml
missionTypes:
  - type: render_clip
    kind: creative
    agentsMd: render_clip.md
    production:
      server: clip-engine
      produceTool: render_clip
      idempotency:
        argument: clientRequestId          # reserved to the engine
      async:
        jobId: /structuredContent/jobId
        poll:
          tool: get_job_status
          arguments: { id: "{jobId}" }
          status: /structuredContent/state
          success: [done]
          failure: [failed]
        result:
          tool: get_clip
          arguments: { id: "{jobId}" }
      artifactOutputs:
        - path: /structuredContent/clipUrl
          kind: video
```

```yaml
# a Recipe of that Mission type
name: Emotional hook
instructions: Open with a close-up reaction, no text.
technicalRecipe:
  aspectRatio: "9:16"
  durationSeconds: 5
  prompt:
    type: generate
    prompt: Describe the opening shot in one sentence.
```

The engine injects a stable key into `clientRequestId`; neither the Technical Recipe nor the Agent may set that argument.

## 8. Production Recipes

A Recipe defines how the arguments of one production tool are built. It carries an identity and versions, a target (`templateId + missionType`), Creative Instructions, the Technical Recipe, and optional Recipe References. Recipes are independent of any MCP catalogue; they are Bundled (shipped in a Template package) or Custom (created, generated, duplicated or imported in a Project).

The target of a Recipe is a pair `templateId + missionType`; running one Recipe on several implementations of a similar contract is out of scope.

**Shape.** A Recipe keeps `name`, `description`, `instructions` and `constraints` at its root, as today, next to `technicalRecipe` and the optional `recipeReferences`. A Recipe of a **Project** carries its target (`templateId`, `missionType`); a Recipe **file in a Template package** does not repeat them, since the declaring Mission type gives them. **No new format field.** The existing model already tells the formats apart, and nothing is added: a Recipe Version with a `technicalRecipe` **and** a `schemaVersion` (the MCP's Recipe Schema version, written with the validation verdict) is **version 3**; a Version with a `technicalRecipe` and **no** `schemaVersion` is **version 4**; a Version with neither predates ADR-092 or belongs to a Mission type without `production`. The Effective Tool Schema fingerprint does **not** replace the format: it pins the contract a Version was validated against (validation record, Snapshot), a different question. Today both fields are independently optional in the stored schema and the "both together" rule is enforced only by the manifest validator and by the validation action, so the implementation must make the invariant explicit (one derived helper, like `isTemplateVersionRunnable`, and write-time refusal of any other combination), refuse a `schemaVersion` in a version 4 recipe file, and refuse a version 3 Version on a Mission type that declares the version 4 contract ("to migrate"). Appendix A shows both shapes.

### 8.1 Parameter kinds

- **Fixed**: a JSON value sent unchanged. The Agent cannot change it.

  ```yaml
  width: 1080
  height: 1920
  ```

- **Generated**: `{ type: generate, prompt: "<instruction>" }` (exactly the keys `type` and `prompt`). Produced from the Mission Brief, the instructions and the type expected by the Effective Tool Schema. Any JSON type is allowed, including a whole object or array:

  ```yaml
  aspectRatio: "4:5"
  slides:
    type: generate
    prompt: Create between 5 and 10 educational slides.
  ```

  This keeps creative flexibility without dynamic references. The generated value must conform to the schema and may not contain markers or references. Markers are OpenGroow-only and never reach the MCP.

- **Reference**: `{ type: recipeRef, ref: "<key>" }` (exactly the keys `type` and `ref`), where `ref` is a **local** key declared in `recipeReferences`, not a global Recipe id. It is allowed **only** at a path covered by a declared Artifact Input (§11). Native values remain allowed at those locations if they satisfy the schema and the security policy; an Artifact Input says a location **may** receive a Production Artifact, not that it must.

### 8.1.1 Marker recognition and guard-rails

A value is a marker if and only if it is an object whose key set is exactly `{type, prompt}` with `type` equal to `"generate"`, or exactly `{type, ref}` with `type` equal to `"recipeRef"`. Any other object, including a native tool argument that has a `type` discriminator such as `{ type: video, slot: main, source: ... }`, is a fixed value.

Two guard-rails. Step 1 enforces the first one at install for the markers of the Bundled Recipes of a package (`markerLiteralAmbiguity`, run where the produce tool's Effective Tool Schema is read; it walks `properties`, `items`, `oneOf`/`anyOf`/`allOf` and local `$ref` conservatively and never refuses a location it cannot resolve). Validating a whole Recipe and resolving markers, with the single-pass rule of the second guard-rail, is step 2:

1. **No silent ambiguity.** At Recipe validation, if the Effective Tool Schema accepts a marker-shaped object at a location, the Recipe is statically refused there: a native value could not be told from a marker.
2. **Single-pass resolution.** Markers are resolved once; resolved, generated and referenced values are inserted as data and never rescanned, so a generated value that looks like a marker is never interpreted.

There is no escape form (such as a `literal` wrapper) for now.

**Storage of the Technical Recipe (reversal of 2026-12-02).** A Technical Recipe is stored as a native Convex object, like on contract v3; only JSON Schemas (native tool schemas, Schema Overrides) are stored as JSON text. A key Convex cannot store (empty, starting with `$` or `_`, longer than 1024 characters, or outside printable ASCII) is refused explicitly with a JSON Pointer, early (package validation, install, editor, actions that persist a recipe). This is a **known MVP limitation of OpenGroow's storage, not a limitation of the MCP standard**.

### 8.2 Three validation states

| State | Meaning |
|---|---|
| `valid` | Every applicable constraint is verified. |
| `deferred` | Some constraints can only be verified after generated values and references are resolved. The Recipe is saveable and runnable. |
| `invalid` | At least one verifiable constraint is violated, or a required property is missing with no way to fill it. |

The form and the raw JSON editor use exactly the same validation. Full validation of the resolved arguments is mandatory before every production call (§13, phases 3 and 6). The validator is generic JSON Schema infrastructure and must handle `oneOf`, `$ref`, discriminators and conditional properties; it contains no knowledge of a particular MCP. It validates structure, never an MCP's business rules.

### 8.3 Secrets

Credentials live in the secure configuration of the integration. They are never given to the Production Agent, never stored in Recipes or Production Content, and sensitive data is masked in traces and persisted records. `writeOnly` and `format: password` are only caution signals, not a guarantee. No generic secret-variable system exists in Recipes for the MVP.

## 9. Production Plan and planning

The Production Plan is built from the Mission Brief, the root Recipe, the referenced Recipes, the Effective Tool Schemas, the Project and Brand context, and the Creative Instructions. It prepares the generated values for **all** productions and passes each production an adapted context. One planning phase keeps the productions coherent; the phase may retry an invalid output before any paid production starts (it is not strictly one LLM call).

Rules:

1. With no `generate` marker anywhere, no LLM call is made.
2. The Agent returns only the generated values, never complete arguments, never markers. It also writes the **text part of the Publishable** (caption, title, tags, …) exactly as it does today, never a media URL (§15).
3. The planner cannot change Fixed values, choose other tools, add undeclared productions, change references or bypass technical constraints.
4. The Plan is persisted before any production call, and is immutable once validated. Execution statuses live in the production records, not in the Plan.

### 9.1 Identity and resume

A Mission has N Production Plans and a current one. Every Run keeps a reference to the Plan it uses. A **technical resume** (a failure, a manual relaunch) reuses the same Plan and every production that succeeded. A **creative regeneration** is an explicit user action that creates a new Plan, new productions and new idempotency keys; earlier Plans stay readable and attributable. The identity of a production is `(productionPlanId, referenceKey)`, the root using a reserved key. Two Runs must never start the same production at once (§12.2).

### 9.2 Guidance given to the Agent

The root Agent receives, for each Mission type involved (root and referenced), and **associated with that production** so constraints of several integrations are not mixed: the Mission type description, its `agentsMd`, the tool description and the Effective Tool Schema with its property descriptions (within a size cap). OpenGroow reads them from the pinned Template packages and injects them into `context.md`. There is no `production.guidance` file. For a Mission type with `production`, `agentsMd` explains how to prepare the content (e.g. prompt syntax of an engine), not how to orchestrate or call tools; this is a documented convention (`docs/TEMPLATE_DEVELOPMENT.md`), not validated. The real guarantee is technical: the Agent has no access to the production tools.

## 10. Productions

A production is one operation run by the Production Engine. It is not a Run: a Run is an attempt by an Agent to execute a Mission, and a Mission keeps its N Runs.

### 10.1 Record

Per production: Recipe Version, integration and tool, resolved arguments (the Production Manifest, with sensitive data masked), idempotency key when supported, external job id, status, Production Artifact reference, error information, claim and submission attempts.

### 10.2 Statuses

| Status | Meaning |
|---|---|
| `pending` | Not started. |
| `submitting` | Persisted **before** the MCP call (claim and attempt), so a lost response can be detected. |
| `submitted` | The MCP accepted the submission. |
| `running` | Polling a known job. |
| `succeeded` | Production Artifact available. Kept after a later cancellation. |
| `failed` | Failed with a known cause. |
| `unknown` | Submission outcome unknown. |
| `abandoned` | Orchestration stopped; never resumes automatically. |

### 10.3 Idempotence and uncertain submission

`idempotency.argument` declares a **guarantee the MCP really provides**; the Manifest does not create it. OpenGroow injects a stable key; the argument is reserved to the engine (neither the Technical Recipe nor the Agent may set it). A technical resume keeps the same key; a voluntary regeneration uses a new identity.

| Situation | Behaviour |
|---|---|
| Job id known, polling interrupted | Resume polling of that job; never resubmit. |
| Outcome unknown, idempotency declared | Resubmit with the same key. |
| Outcome unknown, no idempotency | Never resubmit automatically: the production becomes `unknown`, the Mission `blocked` (existing status). The blocker names the production, the reason and the available actions; the user must explicitly accept the risk of double billing before a new submission. A plain manual relaunch is not an acceptance. |

An `unknown` production suspends orchestration, so the Mission never looks active indefinitely. The same rules apply to the root production.

### 10.4 Cancellation

There is no remote cancellation of MCP jobs. Cancelling a Mission stops OpenGroow's orchestration and polling; productions not yet started are not run; submitted ones may continue and incur cost, and the interface says so. Productions in progress become `abandoned` and never resume automatically. An explicit resume continues the polling of a known job id, reuses the key where a guarantee exists, or asks for an explicit decision otherwise. Stopping polling does not free the remote server's resources, so OpenGroow's concurrency limits are not an absolute guarantee on the provider side.

### 10.5 Limits

Operational constants, not architectural decisions (changing them needs no ADR; not exposed in the UI):

- 20 intermediate productions per Production Plan;
- 3 simultaneous intermediate productions per Mission;
- 6 simultaneous productions in the engine, root productions included, so Missions without intermediates cannot bypass it.

They are checked at Recipe validation and Mission creation. Composition depth is one level in the MVP.

## 11. Artifacts

### 11.1 Production Artifact

Minimum content: `kind`, source production, retrieval mechanism, optional technical metadata. A production yields exactly one Production Artifact in the MVP (the one declared by its single Artifact Output). Initial kinds: image, video, audio, article, carousel. The artifact contract is independent of the Publishing Contract. Several named outputs are a future extension.

**Value: the media vocabulary of the existing Publishable.** One Production Artifact is one result value, not necessarily one URL. Its shape reuses the closed media fields the existing model already defines per kind (`RESOURCE_PUBLISHABLE_FIELDS`, ADR-069 and ADR-073) instead of inventing a representation: `video` is a URL (`videoUrl`), or an object `{ videoUrl, coverUrl? }`; `image` is a URL (`imageUrl`) or an object `{ imageUrl?, variants? }`; `carousel` is an ordered array of URLs (`slideUrls`, 1 to 20, the first URL is the first slide) or an object `{ slideUrls?, variants? }` where `variants` is the per-platform map of ADR-073. A carousel of ten images is therefore one Production Artifact whose value is a collection, exactly as it is one Artifact in the existing model. The `path` of the Artifact Output points at that value. In the MVP an **Artifact Input** accepts only single-URL kinds (`image`, `video`, `audio`; `{url}` is the main URL); placing a collection in an input would need a placeholder for lists, a future extension. The existing `article` kind, whose MCP owns the whole Publishable (ADR-074), is not changed by this model.

### 11.2 Resolution

OpenGroow turns Production Artifacts into the native values the MCP expects. For example a video input receives:

```json
{ "type": "existing", "url": "https://provider.example.com/video.mp4" }
```

The MCP never receives a Recipe id, a production id, or an instruction to call another MCP. A reference resolves only within the **current Production Plan** and the **same Project**.

### 11.3 Storage and temporary URLs

OpenGroow is not a media store and never downloads, copies or stores media. It keeps `{kind, url, retrieved at, source}` where the source is enough to retrieve the artifact again. Before consuming an artifact (root call, Review, Publication), if `async.result` is declared, OpenGroow re-reads it to obtain a fresh URL; that call never starts a paid generation. Without a retrieval mechanism the available URL is used. If the artifact is really expired or unavailable the production reports an explicit "artifact unavailable" error; an arbitrary root-MCP error is never interpreted as artifact unavailability.

### 11.4 Network policy

Native URLs in Technical Recipes and URLs of Production Artifacts are checked against a **deployment-level policy**: loopback, cloud metadata and private networks refused by default. Exceptions are configured by the instance administrator only, as an explicit list of destinations (empty by default); no Template and no Project user can grant one. A URL invented by the LLM is not trusted. The consuming MCP stays responsible for its own SSRF protection, including DNS resolution and redirects.

## 12. Recipe composition

A Recipe may reference several Recipes to produce its inputs. A reference identifies **one distinct production occurrence**: the same Recipe may be referenced several times under different keys.

Fields of a reference (part of the Recipe Version): `key` (unique in the Recipe), `recipeId`, `recipeVersion` (pinned), `role` (creative guidance), and optional validated instructions or overrides.

Constraints (MVP): one root Recipe per Mission; the root may reference several intermediate Recipes; **intermediate Recipes cannot reference other Recipes**; no cycle; references are known before execution; the number of productions and their concurrency are limited (§10.5). A Recipe with no reference uses exactly the same pipeline.

### 12.1 Compatibility

| | Root Recipe | Referenced Recipe |
|---|---|---|
| Same Project | required | required |
| Same Template as the Mission | required | no |
| Same Mission type | required | no |
| Compatible artifact | as the production needs | required (`kind` accepted by the Artifact Input) |
| Compatible Agent/integration available | required | required |

A referenced Recipe keeps its own Template and Mission type for its execution; it just does not depend on the root Recipe's Template. That is what allows composition between independent MCPs. It is never selectable alone as the root of a Mission of another Template.

### 12.2 Pinning and reproducibility

A Mission pins, in its Recipe Snapshot: the root and referenced Recipe Versions, the version of **every Template involved**, the fingerprints of the Effective Tool Schemas, and the identity of the integration used. Pinning the Template version alone does not guarantee reproducibility, since a remote MCP can change; a divergence of contract is detected and revalidated before execution, with no silent replacement of a Template, Agent or incompatible contract. Mission creation fails if a referenced Template is not installed or active, or if its Mission type no longer declares `production` in the pinned version. Credentials are never copied to Snapshots. A claim per production prevents two Runs from submitting the same production.

### 12.3 Deletion and availability

A Recipe cannot be deleted while it is referenced by: the **latest version** of another Recipe (a pinned `recipeVersion` is checked); a Schedule (active or paused) whose Recipe's latest version references it; an unproduced Planned Content; a Mission or Run in progress. Older versions and finished Missions do not block. An older version whose dependency was deleted becomes **non-executable** but stays readable; finished Missions keep everything in their Snapshot. Migrating a Recipe to a new version never changes a reference pinned to its older versions.

Schedules and Planned Contents resolve the latest root version at Mission creation. If a dependency is **structurally** unavailable (Recipe deleted, Template uninstalled, incompatible version, Mission type no longer `production`), the Schedule is paused with an explicit reason ("reference unavailable", same mechanism as "recipe unavailable"), a Planned Content is blocked but stays readable, and nothing is replaced automatically. A transient network outage is not structural unavailability.

### 12.4 Example C — composition of two independent MCPs

Root Template: a video-composition MCP. Its Manifest declares where a video may be placed:

```yaml
schemaVersion: 4
missionTypes:
  - type: produce_video
    kind: creative
    agentsMd: produce_video.md
    production:
      server: video-composer
      produceTool: produce_video
      idempotency: { argument: requestId }
      async:
        jobId: /structuredContent/jobId
        poll:
          tool: get_job_status
          arguments: { id: "{jobId}" }
          status: /structuredContent/state
          success: [done]
          failure: [failed]
        result:
          tool: get_video
          arguments: { id: "{jobId}" }
      artifactOutputs:
        - path: /structuredContent/videoUrl
          kind: video
      artifactInputs:
        - path: /scenes/*/elements/*/source
          when: { type: video }
          kind: video
          valueTemplate:
            type: existing
            url: "{url}"
```

Recipe "Hook then Letter", written for `@example/video-composer` / `produce_video`, referencing Recipes of two other Templates:

```yaml
name: Hook then Letter
instructions: Create a coherent emotional video.
technicalRecipe:
  canvas: { aspectRatio: "9:16", fps: 30 }
  scenes:
    - duration: 5
      layout: { type: single }
      elements:
        - { type: video, slot: main, source: { type: recipeRef, ref: hook } }
    - duration: 15
      layout: { type: single }
      elements:
        - { type: video, slot: main, source: { type: recipeRef, ref: letter } }
recipeReferences:
  - key: hook
    recipeId: emotional-hook          # Template @example/clip-engine, Mission type render_clip
    recipeVersion: 2
    role: Create an emotional introduction.
  - key: letter
    recipeId: animated-letter         # Template @example/letter-video, Mission type produce_letter
    recipeVersion: 3
    role: Deliver the romantic message.
```

Execution: one planning phase writes the generated values for the three productions; the two referenced productions run in parallel (each its own Production Manifest, claim and key); their Production Artifacts are resolved into `{ type: existing, url }` at the two declared inputs; then the root Production Manifest is validated against the Effective Tool Schema and submitted. The root production's MCP assembles the referenced artifacts and returns the final deliverable. It knows neither the clip engine nor the letter engine.

## 13. Production Engine pipeline

1. **Resolve.** Load the root Recipe, resolve referenced Recipes, check versions and capability availability, load Tool Schemas, check artifact compatibility.
2. **Plan.** Analyse generated values, build the shared creative context, generate the variable arguments, persist the Production Plan.
3. **Validate.** Check Fixed values, generated values and unresolved references; validate the complete arguments of each production before it runs.
4. **Execute intermediate productions.** Create the persistent productions, run independent ones in parallel under the limits, track asynchronous ones, retrieve their artifacts. Skipped when a Recipe has no reference.
5. **Resolve artifacts.** Retrieve the needed artifacts, check their kinds, build native values, resolve references.
6. **Execute the root production.** Build the final arguments, validate against the Effective Tool Schema (and call `validateTool` if declared), run the production tool, retrieve the final artifact.
7. **Review and Publication.** Present the final Artifact; apply the Publishing Contract; attribute the Publication to the root Recipe Version; keep the information needed to analyse performance. Productions create no independent Publication.

## 14. Validation levels

1. **Integration validation** (installing or updating a Template, `groowhub-cli`, `pnpm template:validate`): declared tools exist, schemas available, override files valid, mappings and `async` declarations well formed, no ambiguous Artifact Inputs.
2. **Recipe validation** (create or edit): Fixed values, markers, references, artifact compatibility, known structural constraints; result `valid`, `deferred` or `invalid`. A Recipe with unresolved markers is never validated as a final set of MCP arguments.
3. **Execution validation** (before each production call): resolve every parameter, validate native arguments against the Effective Tool Schema, call the optional `validateTool`.

The MCP stays responsible for business constraints a schema cannot express. No OpenGroow-specific validation tool is required of an MCP.

## 15. Recipe Editor, Review, observability

**Recipe Editor.** Generates a form from the Effective Tool Schema (objects, arrays, enums, `oneOf` with discriminator, `$ref`); every parameter, leaf or whole structure, offers Fixed or Generated, and Reference only where an Artifact Input covers it and compatible Recipes exist in the Project. A raw JSON editor is always available for constructs the form cannot render, with identical validation. Opening the editor does not query the MCP.

**Review.** Only the final Artifact is reviewed and published. Intermediate Production Artifacts are read-only in the Mission detail with their Recipe Version, status, Production Manifest, result and errors; they are neither approvable nor publishable. A refusal gives one action, regeneration (new Production Plan); the user may also abandon without regenerating. Selective regeneration is out of scope.

**Feeding Review and Publishing (the public contract is unchanged).** The `publish` declaration of a Mission type (`kind`, `platforms`, `require`, `resource`, `onPublished`), the `artifact.publishable` shape per kind, the review actions and the Publisher input stay exactly as they are (ADR-069, ADR-073). In a composed production, the root production returns the final deliverable; its single Production Artifact is what the existing pipeline consumes. Checked against the current contract and the existing production flow:

- **Media, including collections and variants.** The value of the root Production Artifact is merged into the media fields of the Publishable of the Mission type's `publish.kind`, exactly where the result of the `publish.resource` fetch is merged today: OpenGroow writes it, the Agent never does. A video fills `videoUrl` (and `coverUrl`), an image `imageUrl` or `variants`, a carousel `slideUrls` or `variants`. The stored Artifact keeps the whole Publishable; the choice per channel stays in the core (`publishableForPlatform`) before any Publisher plugin is called, and plugins never see `variants`. As today, the Agent's own text fields win, and the text of a variant comes from the MCP. So carousels and per-platform variants reuse the existing model; they need neither a new Production Artifact representation nor `publish.resource.map`.
- **Text part.** `caption`, `title`, `tags`, `altText`, `link` stay written by the Production Agent in its result, as in version 3 (`{ content, publishable }`); in version 4 `content` becomes the Production Content. OpenGroow validates the merged Publishable per kind and per `require` as before, and retries the Agent with the precise per-field error.
- **Temporary URLs.** The Review and the Publisher read the URLs from the stored Publishable; when `async.result` is declared, OpenGroow can re-read the artifact for fresh URLs before Review or Publication (§11.3). No change to what they consume.
- **What the MCP must return.** The media at one location of its result, in the shape of §11.1 (a URL, an array of URLs, or an object keyed by the media fields). An MCP that scatters one deliverable over unrelated locations is not mapped by the Artifact Output; the existing `publish.resource.map` stays valid and unchanged for such a server, but it is not the way for a new integration. Whether any reference integration needs it is checked in step 3 (§22).
- **No duplicate declaration.** For a Mission type with `production`, a `publish.resource` is not needed; the validator refuses a `resource.map` that redefines a media field the Artifact Output already supplies.

**Attribution.** A Publication is attributed to the **root Recipe Version** only (ADR-084). Referenced Recipes expose informational usage (Missions using them, productions run, technical success rate, root Recipes using them), never marketing performance, to avoid double counting. The Snapshot keeps every version involved for future contribution analysis.

**Observability.** Traces and records never hold secrets; the status of every production and the current Plan are visible.

## 16. Security and isolation

Community Agent Templates are untrusted until installed and authorised. OpenGroow guarantees: Project isolation; credential isolation (credentials stay in the integration configuration, never in an Agent's context, Recipes or Snapshots); authorisation of the tools used (strictly those of the integrations concerned, including for referenced Recipes); the network policy of §11.4; protection against cross-Project artifact references (resolution only within the current Plan and Project); bounded production counts (§10.5); no arbitrary code execution in mappings; no secret in traces or persisted arguments. Creative instructions and MCP results cannot change an integration's permissions. A value the LLM generates for an Artifact Input location is subject to the same schema and network checks as any native value.

## 17. Migration and coexistence

- **The old contracts stay documented and supported while any Template depends on them** (`GLOSSARY.md` and `docs/domain/marketing-engine.md` describe the implemented model, with the target model marked). `schemaVersion` 3 and 4 coexist **only during the migration**; there is never a permanent second production pipeline, and no migration is silent.
- **Bundled Recipes**: authors ship their `schemaVersion: 4` versions; users migrate nothing by hand.
- **Custom Recipes**: no automatic transformation (none is reliable). After a Template reaches version 4 a v3 Recipe stays readable with its history, is marked "to migrate", is unusable for a v4 Mission type, and its Schedules are paused with their own reason. A "Migrate" action asks the existing Recipe Generation for a new **Recipe Version v4 of the same Recipe**, reviewed as a Recipe Proposal; identity, attribution history and Schedules are kept. Pending Planned Contents and pinned references that become incompatible are listed.
- **Former Provided Recipes**: converted to Custom Recipes keeping identity, versions and attribution history, then migrated like any Custom Recipe. The retirement migration removes provider provenance after preserving each Recipe and its versions.

| Former mechanism | Replacement |
|---|---|
| `get_recipe_schema` | Native tool discovery and Effective Tool Schema |
| `get_content_schema` | Analysis of the Recipe's generated parameters |
| Recipe Provider / Provided Recipe | Independent Recipes (Bundled or Custom) |
| Technical Recipe (valid against a Recipe Schema) | Fixed and Generated parameters validated against the tool schema |
| Production Content (valid against a Content Schema) | Resolved generated values |
| Production Manifest `recipe` + `content` | Final native tool arguments |
| Delegated Media Source / external provider discovery | Recipe Reference and OpenGroow orchestration |
| Fixed job contract (`jobId`, `get_job_status`, `get_video`) | Declarative `async` mapping |

**Removal condition.** The v3 production contract is deleted only after the five reference integrations (§19) are validated **and** a check shows that no active Template still depends on it. The historical pipeline of Mission types with no `production` is not removed by this programme.

## 18. GroowHub contributions

Three independent roles (roles of the ecosystem, not new Recipe types):

- **MCP developer**: builds a standard capability with no OpenGroow dependency.
- **Integration author**: creates an Agent Template for an existing MCP; no new MCP server needed. A package can be only:

  ```text
  community-image-generator/
    package.json
    CLAW.md
    profiles/opengroow.yml   # the Manifest
    schemas/                 # optional Schema Overrides
    workspace/               # AGENTS.md and the agentsMd files
    recipes/                 # Bundled Recipes
  ```

- **Recipe author**: creates and distributes Recipes on an existing integration; a Recipe may compose capabilities of several Templates.

## 19. Reference integrations and acceptance

Five reference integrations validate the MVP: (1) an unmodified third-party image MCP (declarative Template, synchronous); (2) a screen-demo video MCP (asynchronous video from a simple Recipe); (3) a generic video-composition MCP (composition of several video artifacts from independent Recipes); (4) a third-party narrated-video engine (native parameters and lifecycle of an existing production engine); (5) a visual-social MCP (complex structures, arrays, carousels). The main composition test uses at least two independent MCPs with no direct delegation between them. Fixtures are real responses, anonymised before being saved.

The MVP is complete when:

- an unmodified compatible third-party MCP is integrated;
- OpenGroow discovers its native Tool Schemas, and a Template can supply Schema Overrides;
- a Recipe is created from a tool schema, mixes Fixed and Generated values, and references other compatible Recipes;
- several productions run in parallel and their artifacts are resolved without any MCP-to-MCP communication;
- final arguments respect the native schemas;
- a production resumes after a partial failure without regenerating successful artifacts;
- a single final Publication is created per Mission and performance remains attributable to the Recipe Version used;
- no processing specific to a reference MCP exists in core OpenGroow.

**Genericity is demonstrated by**, not by a name-grep test in CI: contract tests common to several integrations; an unmodified third-party MCP; no execution branch specific to a Template or an MCP; and the ability to add an integration without modifying the Production Engine. Tests and fixtures may of course name the services they exercise.

## 20. Roadmap

Each step ships alone on `main`, with v3 intact, and does not start before the previous one. Each is validated by a reference integration with anonymised fixtures.

| Step | Content | Validation |
|---|---|---|
| **0 Documentation** | ADR-094, this PRD, vocabulary (marked target) in `GLOSSARY.md` and `docs/domain/`, `docs/TEMPLATE_DEVELOPMENT.md`. No code. | Review. |
| **1 Generic integration contract** | Manifest v4, native `tools/list` discovery, schema cache with fingerprints, Schema Overrides, validator in `groowhub-cli`. Fixtures: the complete packages of Appendix A.1 to A.3, kept permanently in the repository (with the existing Claw package fixtures of the agent-templates package) and used as reference tests, not as throwaway examples. | A real unmodified third-party MCP. |
| **2 Generic Production Recipes** | Technical Recipe v4, Fixed/Generated markers, three-state validation, deterministic resolution. | Contract tests on several tool schemas (`oneOf`, `$ref`, discriminators). |
| **3 Single production execution** | Synchronous and asynchronous production of a simple Recipe end to end. Introduces from the start: the identity of the Production Plan (even with only a root production), the production record, the persistent claim, idempotence, minimal retrieval of the final Production Artifact, the concurrency limits. No temporary execution model to replace later. | Image MCP (sync) and an async MCP. |
| **4 Artifact contracts** | Artifact Inputs and Outputs, compatibility, mappings, URL renewal. | Contract tests. |
| **5 Composable Recipes** | Recipe References, extension of the Production Plan to intermediate productions, parallelism, Snapshots, availability and deletion rules, Schedule pausing. | A real composition between two independent MCPs. |
| **6 Editor, Review, observability** | Schema-driven editor, inspection of intermediate productions, traces, Review, attribution. | End to end in the dashboard. |
| **7 Migration and clean-up** | Migrate existing integrations, validate the five reference integrations, delete the v3 contract once its last consumer is migrated, retire Recipe Provider and Provided Recipe from the code and the glossary. | §17 removal condition. |

## 21. Future extensions (not in the MVP)

HTTP and OpenAPI adapters; recursive composition; dependency-graph execution; multiple named Artifact Outputs; dynamic Recipe References (a variable number of items, e.g. a carousel of N images); Artifact metadata references; MCP resources and media transfer; Recipe portability between compatible implementations; selective regeneration; remote job cancellation. Each needs a real use case.

## 22. Points to confront with the implementation

Decided in principle, to be confirmed against the code and real MCPs: the exact error class for contract errors in the asynchronous lifecycle and how it maps to the existing failure classification; the size cap for the guidance injected into `context.md`; the representation of `submitting` (a status or the persisted claim and attempt); where the production records and Production Plans live in the existing Convex tables, reusing the Run model where it keeps identity and history, and without duplicating it; handling of schemas with advanced conditionals in the validator and in the form; the deployment-level network policy configuration format; the exact `kind` values; where in the existing flow the root Production Artifact value is merged into the Publishable (today `markAwaitingJob` and the `publish.resource` fetch) and whether the visual-social integration returns its slides and variants at one location of its result; the rule refusing a `publish.resource.map` that redefines a media field the Artifact Output supplies; making the Recipe Version format invariant explicit (derived helper, write-time refusal, refusal of `schemaVersion` in a version 4 recipe file, refusal of a version 3 Version on a version 4 Mission type); the fingerprint that the validation record of a version 4 Recipe Version must store next to (not instead of) the existing `schemaVersion` of version 3 records; the kind lists, which differ between Production Artifacts (image, video, audio, article, carousel) and Publishables (video, image, carousel, article).

### Divergences and open decisions found during step 1 (#269-#276)

Only the first item is a validated decision. Every other item is an implementation choice or a proposal **pending validation by the PRD owner**: it is recorded here, it does not amend the PRD.

- **Validated decision: `artifactOutputs`**: section 7 marks it optional, but the MVP rule and #270 say exactly one. A version 4 production declares exactly one Artifact Output; none or two are refused.
- **Validated decision (2026-12-01), explicitly typed markers and no key codec**: the former `$`-prefixed marker syntax and the key codec are replaced. Convex refuses stored or transported field names starting with `$` or `_`, and a Technical Recipe holds native tool arguments whose keys OpenGroow does not control (`_meta`, `$ref`, ...), so no key convention of ours can protect it. Markers become explicitly typed objects with a closed key set: `{ type: generate, prompt }` and `{ type: recipeRef, ref }` (see section 8.1.1 for the recognition rule and the two guard-rails, a static refusal of any location where the Effective Tool Schema accepts a marker-shaped object and single-pass resolution). The key codec (`key-codec.ts`, `technical_recipe_codec.ts`) is removed. **Reversed on 2026-12-02**: the Technical Recipe was briefly persisted as canonical JSON text; it is back to a native Convex object (rationale: simplicity, native Convex, the case it protected against is hypothetical), with the explicit refusal of keys Convex cannot store described in section 8.1.1. That restriction is a known MVP limitation of OpenGroow's storage, not of the MCP standard. Only native tool schemas and Schema Overrides stay JSON text. Dev rows written as text by that state must be deleted. Step 2 implements the meaning of the markers, the guard-rails and the decoding in production runs. The audit of the remaining paths is in docs/CONVEX.md.
- **Superseded by the lifecycle proposal below (kept for history)**: the public mutation `project_templates.install` has no discovery (the cache stays empty until the first refresh or activation, and only manifest headers, never the Agent `apiKey`, are sent at install); `linkFromFolder` discovers on every save (development loop); activation and update discover as best effort and only log a failure.
- **Proposed decision pending validation: discovery lifecycle for authenticated MCPs (#268).** Not validated; to confirm with the PRD owner. An MCP that needs credentials cannot always be read at install. Proposal: (1) install makes one attempt per production server; a 401/403 does not refuse the install, the Template installs and a per Agent, per server state `credentials_required` (or `credentials_rejected` when the Agent has a key) is recorded instead of an empty cache; unreachable, 5xx, malformed answers and a missing declared tool keep refusing the install (retryable where transient); (2) activation, update and manual refresh discover again with `Bearer <apiKey>` and move the state to `ready` or a precise error (`credentials_rejected`, `unreachable`, `invalid_answer`, `tool_missing`); a transient `unreachable` leaves a `ready` server `ready`; (3) the production capability is reported usable only when every production server is `ready` (`productionStatus`); (4) the public mutation `project_templates.install` records `discovery_pending` and schedules the same refresh; (5) `linkFromFolder` re-discovers only when a digest of the discovery-relevant declaration changed, other install paths always discover. Open questions: whether `credentials_rejected` at install time should refuse instead; whether a settled `credentials_required` should expire; whether the dashboard blocks Mission creation on `usable: false` or only step 2 does. The "Discovery gaps" item above is superseded by this proposal where implemented.
- **Pending validation, multi-key `when`**: the PRD speaks of one equality; the implementation accepts several keys as a conjunction (all must match).
- **Pending validation, overlap rule**: two Artifact Inputs are accepted together only if their `when` constrain one same property to different literals; `when` on different properties, or an input without `when`, is ambiguous and refused.
- **Pending validation, `poll.arguments` is required** for `async` (the PRD examples differ on the argument name, `jobId` versus `id`; any object holding only the `{jobId}` placeholder is accepted).
- **Recordings and synthetic shapes**: `apps/convex/test/fixtures/mcp/recordings/` holds real, anonymised `tools/list` answers (one JSON file each, run through every discovery, cache, override and refresh test; see its README). `apps/convex/test/fixtures/mcp/synthetic/` holds reconstructed shapes, which are NOT recordings and do not count as one. The "real recording" criterion of #276 is met only by the files of `recordings/`: present: a native video MCP, contract 2.0.0. Still missing: a recording of the demo video MCP (its local server was not reachable) and of a third-party standard MCP.

## Appendix A — Reference examples

These examples make the decisions concrete. Ids and URLs are placeholders. The Template manifest is the YAML file `profiles/opengroow.yml` of a Claw package (`package.json`, `CLAW.md`, `workspace/`, `profiles/`, `recipes/`), not a JSON file; YAML is the real form and the one used by the fixtures of step 1.

**A.1 to A.3 are complete, valid packages and are the base of the fixtures of step 1.** Every part that is not new in version 4 (`package.json`, `CLAW.md`, `kind`, `label`, `payload`, `agentsMd`, `publish`, `recipes`, the layout) was checked by running the current validator (`pnpm template:validate`) on a version 3 twin of each package, which passes; the version 4 files themselves are refused today only for `unsupported schemaVersion 4`, which is the expected state before step 1. They must be re-run through the version 4 validator once it exists. Examples A.4 to A.7 show Recipes and the resulting arguments; they are logical views, abbreviated where it says so.

### A.1 Complete package, simple synchronous MCP

An unmodified third-party MCP that generates an image synchronously. OpenGroow reads the `inputSchema` of `generate_image` with `tools/list`. The `publish` declaration is the existing one.

`package.json`

```json
{
  "name": "@example/image-generator",
  "version": "1.0.0",
  "openclaw": { "claw": "CLAW.md" }
}
```

`CLAW.md`

```markdown
---
schemaVersion: 1
agent:
  id: example--image-generator
  name: Image Generator
  description: "Generates images from a prompt through a third-party image MCP."
workspace:
  bootstrapFiles:
    AGENTS.md:
      source: workspace/AGENTS.md
---

Follow the instructions in AGENTS.md.
```

`profiles/opengroow.yml`

```yaml
schemaVersion: 4
category: marketing
mcpServers:
  - name: image-mcp
    transport: streamable-http
    url: https://images.example.com/mcp
missionTypes:
  - type: generate_image
    kind: creative
    agentsMd: generate_image.md
    label: Generate an image
    payload: '{}'
    production:
      server: image-mcp
      produceTool: generate_image
      artifactOutputs:
        - path: /structuredContent/imageUrl
          kind: image
    publish:
      kind: image
    recipes:
      - id: product-photo
        path: recipes/generate_image/product-photo.yml
```

`recipes/generate_image/product-photo.yml`

```yaml
name: Product photography
description: A realistic vertical product photo.
technicalRecipe:
  width: 1080
  height: 1920
  style: realistic
  prompt:
    type: generate
    prompt: Create a premium product photography prompt based on the Mission Brief.
instructions: Maintain a premium brand aesthetic.
constraints:
  - One product per image
```

`workspace/AGENTS.md`

```markdown
Read the Mission type file for your Mission, then the Production Recipe section and the Mission Brief.
```

`workspace/generate_image.md` (editorial guidance only)

```markdown
Write the prompt of the image from the Production Recipe and the Mission Brief. Use plain, concrete English; one subject per prompt.
```

### A.2 Complete package, composing and asynchronous video MCP

Same layout as A.1 (`package.json` named `@example/video-composer`, a `CLAW.md` for `example--video-composer`, `workspace/AGENTS.md` identical, `workspace/produce_video.md` editorial). Every additional field is present because this MCP needs it. Two Artifact Inputs share one path and are told apart by `when`; the result tool and the idempotency argument are declared because this server provides them. A Recipe that references other Recipes (A.5) is a Project Recipe: a package cannot reference Recipes of other Templates, so its Bundled Recipe uses only native values and `generate` markers.

`profiles/opengroow.yml`

```yaml
schemaVersion: 4
category: marketing
mcpServers:
  - name: video-mcp
    transport: streamable-http
    url: https://video.example.com/mcp
missionTypes:
  - type: produce_video
    kind: creative
    agentsMd: produce_video.md
    label: Produce a video
    payload: '{}'
    production:
      server: video-mcp
      produceTool: produce_video
      idempotency:
        argument: clientRequestId
      async:
        jobId: /structuredContent/jobId
        poll:
          tool: get_job_status
          arguments:
            jobId: "{jobId}"
          status: /structuredContent/status
          success: [completed]
          failure: [failed]
        result:
          tool: get_video
          arguments:
            jobId: "{jobId}"
      artifactInputs:
        - path: /scenes/*/elements/*/source
          when:
            type: video
          kind: video
          valueTemplate:
            type: existing
            url: "{url}"
        - path: /scenes/*/elements/*/source
          when:
            type: image
          kind: image
          valueTemplate:
            type: existing
            url: "{url}"
      artifactOutputs:
        - path: /structuredContent/videoUrl
          kind: video
    publish:
      kind: video
    recipes:
      - id: single-scene
        path: recipes/produce_video/single-scene.yml
```

`recipes/produce_video/single-scene.yml`

```yaml
name: Single scene
description: One vertical scene with a generated headline.
technicalRecipe:
  canvas:
    aspectRatio: "9:16"
    fps: 30
  scenes:
    - duration: 8
      layout:
        type: single
      elements:
        - type: text
          slot: main
          text:
            type: generate
            prompt: Write a short headline from the Mission Brief.
instructions: Keep the tone warm and direct.
constraints:
  - Headline under 40 characters
```

`workspace/produce_video.md`

```markdown
Write the on-screen texts and the voice-over lines from the Production Recipe and the Mission Brief. Keep each text under 12 words.
```

### A.3 Complete package, with Schema Overrides

Same layout as A.1 (`package.json` named `@example/image-generator-overrides`, `CLAW.md` for `example--image-generator-overrides`), plus a `schemas/` folder. For an MCP whose native schema is insufficient or poorly documented, without modifying its code. Each override replaces the native schema outright (no merge); the two are independent.

`profiles/opengroow.yml`

```yaml
schemaVersion: 4
category: marketing
mcpServers:
  - name: image-mcp
    transport: streamable-http
    url: https://images.example.com/mcp
missionTypes:
  - type: generate_image
    kind: creative
    agentsMd: generate_image.md
    label: Generate an image
    payload: '{}'
    production:
      server: image-mcp
      produceTool: generate_image
      schemaOverrides:
        input: schemas/generate_image.input.json
        output: schemas/generate_image.output.json
      artifactOutputs:
        - path: /structuredContent/imageUrl
          kind: image
    publish:
      kind: image
    recipes:
      - id: product-photo
        path: recipes/generate_image/product-photo.yml
```

`schemas/generate_image.input.json`

```json
{
  "type": "object",
  "required": ["prompt"],
  "properties": {
    "prompt": { "type": "string", "description": "What the image shows." },
    "width": { "type": "integer", "minimum": 256, "maximum": 2048 },
    "height": { "type": "integer", "minimum": 256, "maximum": 2048 },
    "style": { "type": "string", "enum": ["realistic", "illustration"] }
  },
  "additionalProperties": false
}
```

`schemas/generate_image.output.json`

```json
{
  "type": "object",
  "required": ["structuredContent"],
  "properties": {
    "structuredContent": {
      "type": "object",
      "required": ["imageUrl"],
      "properties": { "imageUrl": { "type": "string", "format": "uri" } }
    }
  }
}
```

### A.4 Simple Production Recipe

A Recipe **file** of a package (the one of A.1, without target). The term stays `technicalRecipe`; `instructions` and `constraints` stay at the root.

```yaml
name: Product photography
description: A realistic vertical product photo.
technicalRecipe:
  width: 1080
  height: 1920
  style: realistic
  prompt:
    type: generate
    prompt: Create a premium product photography prompt based on the Mission Brief.
instructions: Maintain a premium brand aesthetic.
constraints:
  - One product per image
```

The same Recipe once it lives in a **Project** carries its target:

```json
{
  "name": "Product photography",
  "templateId": "@example/image-generator",
  "missionType": "generate_image",
  "technicalRecipe": {
    "width": 1080,
    "height": 1920,
    "style": "realistic",
    "prompt": { "type": "generate", "prompt": "Create a premium product photography prompt based on the Mission Brief." }
  },
  "instructions": "Maintain a premium brand aesthetic.",
  "constraints": ["One product per image"]
}
```

### A.5 Composed Recipe, "Hook then Letter" (Project Recipe)

Written for the root Template (`@opengroow/video` / `produce_video`); the two referenced Recipes belong to other Templates and keep their own targets. The first scene mixes a Reference and a Generated value. A reference has no `output` field: each production yields a single Production Artifact.

```json
{
  "name": "Hook then Letter",
  "templateId": "@opengroow/video",
  "missionType": "produce_video",
  "instructions": "Create a coherent emotional video.",
  "constraints": [],
  "technicalRecipe": {
    "canvas": { "aspectRatio": "9:16", "fps": 30 },
    "scenes": [
      {
        "duration": 5,
        "layout": { "type": "single" },
        "elements": [
          { "type": "video", "slot": "main", "source": { "type": "recipeRef", "ref": "hook" } },
          { "type": "text", "text": { "type": "generate", "prompt": "Write a short emotional hook." } }
        ]
      },
      {
        "duration": 15,
        "layout": { "type": "single" },
        "elements": [
          { "type": "video", "slot": "main", "source": { "type": "recipeRef", "ref": "letter" } }
        ]
      }
    ]
  },
  "recipeReferences": [
    {
      "key": "hook",
      "recipeId": "emotional-hook",
      "recipeVersion": 2,
      "role": "Create an emotional introduction."
    },
    {
      "key": "letter",
      "recipeId": "animated-letter",
      "recipeVersion": 3,
      "role": "Deliver the romantic message."
    }
  ]
}
```

(`"slot": "main"` is a native argument of that example video MCP, unrelated to any OpenGroow naming.)

### A.6 Resulting Production Manifest

After the Production Content is generated and both intermediate productions have run, OpenGroow assembles the final native arguments of the root tool: each `recipeRef` marker became the `valueTemplate` of A.2 filled with the Production Artifact URL, and the `generate` marker became its generated value. The video MCP receives only this native JSON, with no knowledge of Recipes or of the other MCPs.

```json
{
  "canvas": { "aspectRatio": "9:16", "fps": 30 },
  "scenes": [
    {
      "duration": 5,
      "layout": { "type": "single" },
      "elements": [
        {
          "type": "video",
          "slot": "main",
          "source": { "type": "existing", "url": "https://media.example.com/hook.mp4" }
        },
        { "type": "text", "text": "Some feelings never disappear." }
      ]
    },
    {
      "duration": 15,
      "layout": { "type": "single" },
      "elements": [
        {
          "type": "video",
          "slot": "main",
          "source": { "type": "existing", "url": "https://media.example.com/letter.mp4" }
        }
      ]
    }
  ]
}
```

### A.7 Overview

```text
 MCP Tool Schema            discovered with tools/list; technical structure
        |
        v
 Effective Tool Schema <--- Agent Template Manifest   (written by the Integration author;
        |                    optional Schema Overrides   interoperability)
        |
        v
 Production Recipe = Technical Recipe + Creative Instructions (instructions, constraints)
        |            parameters: Fixed | generate | recipeRef
        v
 Production Engine         planning, resolution, orchestration
        |
        v
 Production Manifest        fully resolved native arguments
        |
        v
 MCP Tool  (the tool of the root production)
        |
        v
 Production Artifact  -->  existing Review and Publishing (publish declaration unchanged)
```
