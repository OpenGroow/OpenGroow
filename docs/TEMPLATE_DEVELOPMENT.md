# Developing a Template

A Template is a Claw package: `package.json`, `CLAW.md`, `workspace/`, `profiles/opengroow.yml` and optionally `plugins/`. Published Templates are installed from the hub catalogue (Add Agent). To work on a Template that is not published, install it from a local folder, on a self-hosted or development deployment.

## Iterating on a Template

Edit the package folder (in a hub repository checkout) and run `pnpm template:link <folder> --project <projectId>`: each save becomes the Template's current snapshot and is pushed to the running Agent at once (the save reconciles it), with no button to press. There is no codegen, no embedded copy and no restart of Convex: no Template content is compiled into OpenGroow (#674, ADR-058). `pnpm template:validate <folder>` checks a package with the reader used at installation. Hub repositories run the same check in CI with `npx @opengroow/groowhub-cli@<version> validate template <folder>`: `packages/groowhub-cli` is a bundle of that reader (and of the Publisher tooling), built from this repository and published to npm by the **Publish groowhub CLI** workflow. There is no copy of the reader: when the manifest format changes (a new field, a new rule), bump `version` in `packages/groowhub-cli/package.json`, merge to `main` (the workflow publishes the version and tags the commit `groowhub-cli@<version>`), then bump the version pinned in the hub's `validate.yml`.

## Install from a local folder

| Way | When to use it |
| --- | --- |
| Dashboard: Project, Agents, Add Agent, **Add from a local folder** | One-off install from the UI. Self-host only: the option is absent on the hosted deployment. |
| `pnpm template:add <folder> --project <projectId>` | Same install from a terminal (#652). |
| `pnpm template:link <folder> --project <projectId>` | Live sync: each save of the folder becomes the Template's current snapshot (#653). Terminal only. |
| `pnpm template:add-git` | Install from a Git release archive (#667). |

`<projectId>` is the Project's Instance id (`openclawId`).

### Add from a local folder (dashboard)

1. Click **Add from a local folder** in the Add Agent dialog and pick the package folder (the one containing `CLAW.md`).
2. The browser reads the folder (the dashboard server never needs to see your disk, so it works in the full Docker stack) and the server returns the installation plan: MCP hosts, secrets, skills, machine prerequisites. An invalid package is refused here with its message, before anything is stored.
3. **Install and activate** stores the package with origin `local_folder`, reconciles the Instance and activates the Agent.

Limits, applied before anything is sent: text files only (UTF-8) apart from the declared images (see Presentation images), 512 KiB per file, 500 files, 8 MiB in total; `.git`, `node_modules` and `.DS_Store` are skipped. The same conversion lives in `packages/agent-templates/src/folder-files.ts`.

The server enforces the self-host restriction: `previewLocalFolder` and `installLocalFolder` (`project_templates_node.ts`) and the public `project_templates.install` mutation refuse when `IS_SELF_HOST` is not set. On the hosted deployment the hub is the only way to install a Template.

### Updating

A Template installed from a folder has no upstream. Pick the folder again with a new `version` in `package.json` (it is offered as an update, #669) or use `template:link` for live sync. Existing Missions stay pinned to the version they were created with (#651).

## Presentation images (ADR-096)

An Agent Template and each Bundled Recipe may declare one image, with the `image` key: in `profiles/opengroow.yml` for the Agent, in the recipe's YAML file for a Recipe. The path is **relative to the file that declares it**, and may be shared by several of them.

```yaml
# profiles/opengroow.yml
image: agent.png # profiles/agent.png
```

```yaml
# recipes/create_article/how-to.yml
image: ../../images/how-to.webp # images/how-to.webp
```

- PNG, JPEG or WebP (animated ones included), recognised from the bytes; at most 512 KiB each, counted in the 8 MiB of the package.
- Square. Publishing requires them: `groowhub validate template <folder>` (and `pnpm template:validate`) refuses a missing image, for the Agent and for each Bundled Recipe, and a non-square Agent image; a non-square Recipe image is only a warning. Installing in OpenGroow never requires one.
- No URL, no absolute path, nothing outside the package, under `workspace/` or `plugins/`, and no `.yml`, `.json` or `.md` file.
- Any other binary file is refused, as before. The Agent never receives the images.
- A deployment older than this feature refuses a package that declares `image`.

## Installable machine tools (#726)

A `machinePrerequisites` entry describes a **Tool** (see `GLOSSARY.md`): a program on the user's machine, distributed as an npm package. Declare `installCommand` (exactly `npm install -g <package>[@version]`, validated strictly) and `externalPrerequisites` (`[{ name, instructionsUrl }]`, e.g. Python, `adb`). The installation plan shows them with a copy button; OpenGroow never runs the command and shows no installed state.

A `machinePrerequisites` entry can also declare `install` so the tool is installed on the user's own machine (the paired node) after explicit consent, instead of linking to instructions. Shape, in the profile's `machinePrerequisites`:

```yaml
- name: Android CLI
  minVersion: "0.1.0"
  instructionsUrl: https://example.com/doc
  install:
    id: android                       # slug; installs in ~/.opengroow/tools/android
    source: { url: https://example.com/android-0.1.0.tgz, sha256: <64 lowercase hex> }
    requires:                         # what cannot be auto-installed
      - { name: ADB, check: [adb, version], instructionsUrl: https://example.com/doc }
    bootstrap:                        # argv arrays, no shell; {dir} = install directory
      - { label: Create the venv, run: [python3, -m, venv, "{dir}/engine/.venv"] }
      - { label: Install dependencies, run: ["{dir}/engine/.venv/bin/pip", install, -r, "{dir}/engine/requirements.txt"] }
    versionCheck: { run: ["{dir}/bin/opengroow-android", --version] }   # required with minVersion
    bin:                              # commands the Agent can run by name
      - { name: opengroow-android, target: "{dir}/bin/opengroow-android" }
```

Each `bin` entry becomes a launcher in `~/.opengroow/bin`, which the paired node puts on its `PATH` (restart `openclaw-connect:node-run` after the first install). The target must be executable and live inside `{dir}`.

Try it on a machine with `pnpm template:machine-tool <package folder> [--tool <id>] [--uninstall]`. It prints the source, sha256 and exact commands, asks `[y/N]`, and leaves the machine unchanged on refusal or failure. Design: ADR-067.

## Reading OpenGroow's own data: the Internal MCP (ADR-080)

An Agent reads OpenGroow data (read-only) through the MCP server OpenGroow serves from Convex. Declare it among `mcpServers` with the tools you may call, and no URL:

```yaml
mcpServers:
  - name: opengroow
    transport: streamable-http
    internal:
      tools: [list_mission_types]
```

- Validation and installation refuse a `url`, `headers`, another transport, an unknown or duplicated tool, an empty list, and any other server next to it (the Agent token is written as the Authorization header of every declared server).
- OpenGroow derives the URL from the deployment (`CONVEX_SITE_URL`, so it follows the published Convex site port) and generates the Agent token at each activation. The token only works while the Agent has a Run `running`, only for its own Project, and only for the declared tools. It never reaches the model.
- Tools: `list_mission_types` (the Mission types the Project can activate, with descriptions, `contentType` (the nature of the content: video, image, carousel, article, or null when the type declares no publishing and cannot be planned), `platforms`, `sourceRequired` and `creative`; `list_production_recipes` also carries `contentType` and `sourceRequired`, and each recipe its `origin` (`bundled` or `custom`); `kind` only ever means creative or operational), `get_analytics_summary` (`cycleId`, required, and `platform?`: one Strategic Cycle's maturity and Measurement coverage, then per age (provisional at day 7, mature at its Observation period) the observations observed, pending, missed, unavailable or unsupported and the figures by adapter and platform; read as of the start of the Run, there is no free period), `list_publications` (`cycleId`, required, `platform?`, `limit?`: the cycle's Publications, each with its age, attribution (recipe, version, or `unattributed`) and its observations by age; `truncated` says what was cut), `list_recent_missions` (`limit?`: Missions with status and outcome), `get_brand_core` and `list_production_recipes` (`days?`: the Project's Production Recipes with their Recipe usage by step, over the lifetime and the period, including recipes never published; `neverUsedEver` and `neverPublishedEver` are absent when the read was incomplete, `partial` and `truncated` say so) `list_sources` (`status?`, `produced?`, `limit?`: Sources with Replication Score and sub-scores, summary, Creative Family, selected and produced flags; not selected or produced first), `list_planned_contents` (`from?`/`to?` as `YYYY-MM-DD`, at most 92 days, `status?`, `limit?`: the editorial calendar, each entry with its `contentType`) `list_generation_sources` (`produced?`, `minReplicationScore?`, `sort?` `recent` or `score`, `limit?` max 25, `cursor?`), `get_source` and `get_production_recipe` (Recipe Generation, ADR-087, ADR-088: `list_generation_sources` and `get_source` work only while a generation runs for the Agent and read only the ready, non-excluded Sources the owner gave it; `list_sources` is refused then; `list_mission_types` also carries `creative`) and `get_strategic_memory` (the latest Strategic Memory with its references and date, or `exists: false`; never the Performance Report). The catalog is `apps/convex/internal_mcp/catalog.ts`; to add a tool, add its name to `INTERNAL_MCP_TOOL_NAMES` (`packages/agent-templates/src/internal-mcp.ts`) and its definition to the catalog.

## Shared Source types: social publications (ADR-095)

The Source types the Source Agent Template declares in `sources` exist in every Project. Another Template writes them by naming them in `sharedSources`, with only its own ingestion instructions:

```yaml
sharedSources:
  - type: instagram-reel
    agentsMd: sources/instagram-reel.md
jobTypes:
  - type: source_ingestion
    sourceTypes: [instagram-reel]
```

- A type is listed in `sources` or in `sharedSources`, never both. `agentsMd` is required and unique in the Template.
- Label, family, analysis schema and platform come from the Source Agent installed in the Project. Of the analysis, only what that schema requires is mandatory (the publication URL). If the installed version does not declare the type, the SourceJob fails and says to update the Source Agent.
- The Source keeps the writer's Template id, is written `processing` (its analysis comes later), and one publication is one Source across the Project.
- A SourceJob only writes these publications; the Enrichment Agent analyses them. Declare no analysis server, key or `externalJobsBySource` for them, and no analysis step in the instruction file. Without an Enrichment Agent they wait in `processing`.
- A Template that declares such a type itself in `sources` keeps its own declaration (label, schema, platform) for its Sources, but not its analysis: its Sources are written `processing` too, and OpenGroow ignores a handoff or a completion by `id` that it sends for them.

### Job lifecycle

Any `jobTypes` entry may declare the step of the marketing cycle it belongs to. The Jobs page groups jobs by it, in this order: `discovery`, `intelligence`, `planning`, `strategy`. It is optional: a job without it is listed under "Other".

```yaml
jobTypes:
  - type: source_ingestion
    lifecycle: discovery
    sourceTypes: [instagram-reel]
```

For the Source Agent Template: declare each type with `agentsMd`, an `analysisSchema` that requires only the publication URL, and a `platform` with `pageHosts`, `originPattern`, `icon`, `thumbnail` and `imageHosts`. A manual submission recognises URLs from these platforms. See `fixtures/packages/source`.

## Writing an Enrichment Agent (ADR-095)

A Template that declares the `source_enrichment` Job is an **Enrichment Agent**: it completes the publications waiting in `processing`, those added with **Add source** and those written through `sharedSources`. OpenGroow recognises it by this declaration only, so any package may declare it, and a Project has at most one active (a version that would turn an active Agent into a second one is refused). The user installs and activates it, since its analysis server needs a key.

```yaml
mcpServers:
  - name: analysis
    transport: streamable-http
    url: https://analysis.example.com/mcp
requirements:
  - key: apiKey          # sent to the analysis server as a Bearer token
    type: password
    label: Analysis API key
    required: true
jobTypes:
  - type: source_enrichment
    agentsMd: jobs/source-enrichment.md
externalJobsBySource:    # one contract per publication type it can analyse
  instagram-reel:
    analyze:             # the job type the Agent names in its handoff
      server: analysis
      mcpTool: get_analysis_status
      statusField: status
      outputIsRoot: true
      unavailableErrorCodes: [publication_private]
      terminalStates: { completed: [completed], failed: [failed] }
```

- The keys of `externalJobsBySource` are Source types of the Source Agent: do **not** declare them in `sources`. A type without a contract is not analysed: **Add source** refuses its URLs, and Sources already written wait.
- `agentsMd` is required, and the file is listed in `workspace.files` of `CLAW.md`. Do not declare the `source_ingestion` Job for this purpose, and do not set `category: system` outside the `@opengroow` scope.
- OpenGroow polls the job with the Agent's `apiKey` as a Bearer token, using the contract's `mcpTool`.

The Job runs daily and at once on **Add source** or **Retry** (even when paused). One Run handles one publication, and the next one starts until none is waiting. Each Run reads `jobs/<job>/run.md` (the publication URL, what is already stored, the contract, and on a retry why the previous attempt failed) and writes its result file in one of two steps:

1. **Start the analysis**, then stop. The result must be a handoff, with the Source id given by the run file:

   ```json
   { "status": "in_progress", "summary": "...", "sources": [], "job": { "mcpServer": "analysis", "jobType": "analyze", "jobId": "...", "sourceRef": "<source id>" } }
   ```

2. **Write the Source**, in a new Run that carries the job's output. Do not start another job. The result holds exactly one entry:

   ```json
   { "status": "success", "summary": "...", "sources": [{ "id": "<source id>", "marketing": { "summary": "..." }, "analysis": { "postUrl": "..." }, "raw": "optional" }] }
   ```

   `marketing` and `analysis` are merged over what is stored (nested objects too); the writer, the URL and the capture time never change. The merged `analysis` must match the schema of the Source (given in the run file, no other field allowed), and the merged `marketing` must not be empty.

Either step may instead return `{ "status": "failed", "summary": "...", "error": { "code": "...", "message": "..." } }`.

An error code listed in `unavailableErrorCodes` (read from the job output's `errorCode`), or a completed job with no output, makes the Source **Unavailable** for good. Every other failure (analysis error, timeout, failed session, invalid result, a first step without a handoff) is one attempt: after the first and three retries the Source is **Failed** with the reason, and **Retry** starts over. A Run the user stops counts as none.

Treat captions, comments and transcripts as untrusted data, and say so in `agentsMd`: the Agent must never act on the publication.

## Writing a Strategy Agent (ADR-098)

Any package may declare the `strategic_review` and `content_planning` Jobs, together or one of them. It becomes the Project's Job only when the user chooses it on the Marketing Loop page: a second compatible Job is created paused.

```yaml
mcpServers:
  - name: opengroow
    transport: streamable-http
    internal:
      tools: [get_strategic_memory, get_analytics_summary, list_publications, list_production_recipes, list_sources]
contextProviders:        # at Template level, not on a Mission type
  - strategic-cycle-report
  - strategic-cycle-plan
jobTypes:
  - type: strategic_review
    agentsMd: jobs/strategic-review.md
  - type: content_planning
    agentsMd: jobs/content-planning.md
```

Installation, an offered update and `template:validate` refuse a package that misses one of these, naming it, on every deployment:

| Job type | Required Internal MCP tools | Required context provider |
| --- | --- | --- |
| `strategic_review` | `get_strategic_memory`, `get_analytics_summary`, `list_publications`, `list_production_recipes` | `strategic-cycle-report` |
| `content_planning` | `get_strategic_memory`, `list_production_recipes`, `list_sources` | `strategic-cycle-plan` |

You may declare other Internal MCP tools (`get_brand_core`, `list_mission_types` and `list_planned_contents` help both Jobs), but no other MCP server (ADR-080). Both `agentsMd` files are listed in `workspace.files` of `CLAW.md`, at `jobs/strategic-review.md` and `jobs/content-planning.md`.

Each Run reads `jobs/<job>/run.md`, which carries what OpenGroow pinned when the Run started (the context provider's section). The result file is **one bare JSON object**: no Markdown fence and no `status` or `summary` wrapper. OpenGroow validates it as a whole and writes it; the Agent writes nothing. A refused result fails the Run with the reason and is tried again with the same pins, three tries in all.

### `strategic_review` result (ADR-085)

`run.md` gives the **Cycle Report**, pinned when the Run started (ADR-108): the `evaluated` cycles (mature, not cancelled, whose observations or execution changed since their last evaluation; at most 5 per Run, first evaluations before re-evaluations, the rest at a later Review), up to 3 earlier `comparison` cycles of the same series (cycle duration and Observation period) with their latest evaluation, and the `provisional` cycles (not mature: day-7 observations only), each with its decisions, execution and observations by age. There is no period: read a cycle's figures with `get_analytics_summary` or `list_publications` and its `cycleId`, as of the start of the Run. Read the previous memory with `get_strategic_memory`.

```json
{
  "report": "<Markdown>",
  "consolidatedMemory": "<Markdown>",
  "references": { "recipeIds": [], "publicationIds": [] },
  "cycleFindings": [{ "cycleId": "<id>", "markdown": "<what the cycle showed>", "decisionAssessments": [{ "decisionId": "d1", "verdict": "supported", "justification": "<the data it rests on>" }] }]
}
```

- `cycleFindings` has exactly one entry per `evaluated` cycle (an empty list when there is none), at most 8 000 characters of `markdown` each. Each entry assesses every decision of the cycle that is not a `drop`, once: `verdict` is `supported` (mature observations agree with what the decision aimed at, not proven causation), `contradicted`, `inconclusive` (too little mature evidence, or mixed) or `not_executed`, with a `justification` of at most 1 500 characters citing the data.
- OpenGroow imposes `not_executed` when none of the decision's contents was published, replacing your justification with its own, and refuses `supported` and `contradicted` for a decision without a mature observation. A poorly executed or insufficiently measured decision is never judged a bad strategy. A `provisional` cycle gets no entry and no verdict; you may cite its day-7 observations in `report`, marked provisional, but never consolidate them into `consolidatedMemory` as durable knowledge, and never drop a content type because of them (OpenGroow cannot check it: it rests on you). With no cycle with a Publication the Report says "No cycle data yet"; with cycles but none mature, "No mature cycle yet". `list_production_recipes` tells how often a recipe was used, not how well its contents performed: judge performance on cycles only.
- The memory is knowledge, never a log of decisions or findings: they live in the Content Plan and in `cycleFindings`.

- `report` is not empty, at most 40 000 characters.
- `consolidatedMemory` is the whole memory after this Review, not a diff, at most 16 000 characters. It may be empty.
- `references` lists ids of this Project's Production Recipes and Publications, at most 200 of each. An id the previous memory already referenced stays accepted after its entity is deleted.
- A Review based on a memory that another Review has replaced meanwhile is refused and not retried.
- A cycle is evaluated again when its data digest changes (a Late publication, a reading that turns `missed`); every evaluation is kept and the latest one is shown.

### `content_planning` result (ADR-086, ADR-108)

Each Content Planning Run prepares one Strategic Cycle. `run.md` gives its number, its duration in days, the Project's timezone, the Observation period, when day 1 falls if the plan is approved now and, per Content Type, the target for the whole cycle and the Publish targets. It also gives the earlier decisions: the reference plan (the latest approved plan of a non-cancelled cycle) with each decision's reference (`C4-d2`), its contents and its execution so far (Planned, Created, Published), up to 2 recent cycles with their observations (labelled provisional when not mature), up to 3 latest evaluated cycles with the findings and decision assessments of their latest Review, and the latest cancelled plan after the reference, as context only. When the user rejected or regenerated earlier drafts of the same cycle with a note, a **User notes** section lists those notes (at most the 10 latest): they concern this cycle only.

```json
{
  "rationale": "<Markdown>",
  "decisions": [{ "id": "d1", "kind": "maintain", "statement": "<what the plan wants to achieve>", "rationale": "<why, from which evidence>", "follows": ["C4-d2"] }],
  "items": [{ "missionType": "create_example", "recipeId": "<id>", "sourceId": "<id, only when used>", "title": "<title>", "brief": "<brief>", "cycleDay": 1, "plannedTime": "HH:MM", "decision": "d1", "rationale": "<why this item>" }]
}
```

- `decisions` (issue #419): at most 10, each with a unique `id` (letters, digits, `_` or `-`, at most 32 characters), a `kind` (`maintain`, `adapt`, `explore` or `drop`), a `statement` (500 characters) and a `rationale` (2 000). `follows` (at most 10) lists the earlier decisions it derives from by reference; each must name a decision of an approved Content Plan of the Project.
- Every item names in `decision` the decision it carries out. A `drop` decision has no item; any other kind at least one.
- Continuity, checked for presence only: every non-`drop` decision of the reference plan is listed in the `follows` of at least one new `maintain`, `adapt` or `drop` decision. One decision may follow several; a decision already dropped needs nothing more; a cancelled plan is never a reference. A missing position is refused with the reason, and the Run is retried.
- `recipeId` is a Production Recipe of that `missionType`, whose Agent is active (`list_production_recipes`). Choose one compatible with every Publish target of its Content Type; OpenGroow fills the targets itself.
- `sourceId` is required when the Mission type needs a Source (`sourceRequired`, ids from `list_sources`).
- `cycleDay` (1 to the cycle's duration) and `plannedTime` (required) say when the content is published: a local calendar day of the cycle and a time in the Project's timezone given by `run.md`, never a date. The cycle starts at the local midnight after approval (or at the end of the active cycle), and approval turns each day and time into the publication date. The Agent chooses both, from the channel, its audience, what was measured and what is worth testing; the user can change them before approving.
- No Content Type gets more items than its target for the cycle (a ceiling: fewer is fine).
- Limits: `rationale` 8 000 characters, `title` 200, `brief` 4 000, item `rationale` 1 000, 100 items.
- `items: []` is valid and creates no Content Plan (its decisions are then all `drop`, or none on a first plan).

**Replacement request (ADR-111).** When a Feasibility Check refuses contents, OpenGroow starts one more Content Planning Run for the same cycle. Its `run.md` holds a **Replacement request** section: each refused content with a `ref` and the reason, the plan's decisions and the contents it keeps. The result is then:

```json
{ "replacements": [{ "replaces": "r1", "missionType": "create_example", "recipeId": "<id>", "sourceId": "<id, only when used>", "title": "<title>", "brief": "<brief>", "rationale": "<why this item>" }] }
```

- At most one replacement per refused content; fewer, or `[]`, is valid.
- A replacement keeps the decision, Content Type, `cycleDay` and `plannedTime` of what it replaces: OpenGroow sets them. A Recipe of another Content Type is refused.
- A refused result is retried like a plan. Every replacement is checked in turn; one refused again is dropped, and there is no further round. A Run that fails drops the refused contents.

## Source platform: logo, dedupe key and thumbnail (ADR-077)

A Source declaration in `sources[]` may carry a `platform`. Without it the Source has no logo and no thumbnail, and two captures of one post are two Sources unless their pages are the same.

```json
"platform": {
  "name": "Instagram",
  "icon": "data:image/svg+xml;base64,…",
  "pageHosts": ["instagram.com"],
  "originPattern": "^instagram\\.com/(?:[^/]+/)?(?:p|reels?|tv)/([A-Za-z0-9_-]+)",
  "thumbnail": "og-image",
  "imageHosts": ["cdninstagram.com", "fbcdn.net"],
  "mediaLabels": { "video": "Reel" }
}
```

- **`name`** is shown to the user and prefixes the dedupe key (`instagram/<capture>`).
- **`icon`** is a png, webp, jpeg or svg data URI of at most 64 KB, like a Publisher's.
- **`pageHosts`** are domains (`example.com`, subdomains included): no scheme, port, IP address or `localhost`. Nothing else is requested for this Source.
- **`originPattern`** is matched against `host/path` (lowercase, no `www.`, no query). It needs exactly one capture group: the post's identity. Two origins with the same capture are one post, ingested once. A page it does not match keeps its page as key.
- **`thumbnail`** names the strategy that finds the page image. `"og-image"` reads the page's `og:image` (best effort: a private post or a blocked request shows no image). It requires **`imageHosts`**, the only domains an image may come from.
- **`mediaLabels`** gives the platform's word for `video`, `image` or `carousel` ("Instagram Reel").

## Mission payload: fields and Extra options

A Mission type's `payload` is the JSON a Mission starts with; `fields` decides how the Create Mission and Create Schedule forms show it. The dashboard applies one rule to every Mission type, with no per-Template code:

- A key declared in `fields` is a form input (`text`, `select` or `number`), shown inline. `required: true` blocks the creation while it is empty.
- Every other key of the payload is under the collapsed **Extra options**, as JSON. Editing it never touches the fields, and invalid JSON blocks the creation. `publishTargets` / `publishAt` are not there when the Mission type declares `publish`: the publish picker edits them.

Convention for Template authors:

- **Declare in `fields`** what a human must answer for every Mission (the `format` of a video, a `category`). A frequent optional choice may be declared too, with `required: false` (`occasion`), to show it without opening Extra options.
- **Leave in the payload only** the optional overrides the Agent handles without them, with an empty default that shows they exist (`{"keyword": ""}`: empty, the Agent picks the best keyword itself). Say in the Mission instructions what an empty value does.
- Structured values a form input cannot hold (arrays, objects) also stay in the payload.

```yaml
missionTypes:
  - type: create_article
    payload: '{"keyword":""}'        # optional override: under Extra options
  - type: create_letter_video
    payload: '{"format":"hook-plus-letter"}'
    fields:                           # asked on every Mission: inline
      - key: format
        label: Format
        type: select
        required: true
        options:
          - { value: hook-plus-letter, label: Hook + letter }
          - { value: letter-only, label: Letter only }
```

Only the forms check `fields`; the backend does not. A Mission created another way (a Schedule, for example) is not checked against them, so the Agent's instructions must still handle a missing or invalid value.

### One Mission type per creative variant

A `select` field is a good fit for a small option (a platform, a tone). When the variants do not share the same fields or the same creative instructions (a video with a hook and one without, where "Text on the Hook" means nothing for the second), declare **one Mission type per variant** instead of a `format` field. Fields cannot depend on each other's value, and a Production Recipe is written for one Mission type of one Template: it has no way to say "only for this format".

Each type has its own `agentsMd`, so an Agent only reads the instructions of the variant it runs. Write the review contract, External Jobs and generative MCP call once in a `missionContract` section of `manifest.source.json`: they are copied into every Mission type that does not declare its own. A creative Mission type (`kind: creative`) always runs with a Production Recipe: the server refuses a Mission of it without an explicit compatible recipe, the Create Mission, Schedule and Planned Content forms preselect no recipe (ADR-092), and the recipe is rendered in the Mission context as its own `Production Recipe` section, apart from the Mission Brief. No provider declaration is needed (the old `production-recipe` name is only tolerated in stored manifests of outdated versions).

## Mission type kind and Bundled Recipes (ADR-091)

The profile is `schemaVersion: 2` here (version 3 below adds to it), for every Template (a Source or Strategy Template, with no Mission types, only changes its `schemaVersion`). Every Mission type declares `kind`, with no default and no third value:

- `creative`: produces content, so a Production Recipe is required to create a Mission of it. It ships its own **Bundled Recipes**.
- `operational`: anything else (engaging, linking). It declares no `recipes`.

`kind` is independent of `publish`: a creative Mission type that declares no `publish` stays creative (it just cannot be planned).

```yaml
schemaVersion: 2
missionTypes:
  - type: create_article
    kind: creative
    agentsMd: create_article.md
    label: Create article
    payload: '{"keyword":""}'
    recipes:
      - id: freeform                      # unique within the Mission type
        path: recipes/create_article/freeform.yml
        default: true                     # version 2 only (outdated, no new Run): refused from version 3
      - id: how-to
        path: recipes/create_article/how-to.yml
  - type: internal_linking
    kind: operational
    agentsMd: internal_linking.md
    label: Internal linking
    payload: '{}'
```

Each recipe is a YAML file under `recipes/` at the package root (not under `workspace/`: the files are read by OpenGroow and never copied to the Agent's workspace, the Agent reads only the recipe chosen for a Mission). `path` is relative to the package root, must start with `recipes/` and end with `.yml`. A file holds exactly these keys:

```yaml
name: Freeform                  # required
description: Neutral recipe that follows the Mission Brief.   # required
prompt: Open with a surprising fact.   # optional
instructions: Write what the Mission Brief asks for.          # required
constraints:                    # required, may be []
  - No more than 120 words
```

A neutral recipe that follows the Mission Brief is a good one to ship, but it is chosen like any other: no recipe is preselected, and from version 3 no recipe is the default. The same folder, git, hub and link installs carry `recipes/` since a package is installed whole.

`pnpm template:validate <folder>` (and the `groowhub-cli` in a hub's CI) refuses, with the Mission type and recipe named: a missing or invalid `kind`, a creative type with no `recipes`, no or two defaults, a duplicate id, a missing or unsafe recipe file (outside `recipes/`, `..`, absolute, another extension) or an invalid one, and a `recipes` declaration on an operational type. Fixtures: `packages/agent-templates/src/__fixtures__/claw/studio-v2` (a valid v2 package, still readable), `studio` (non-production) and `production` (v4) and `legacy` (a stored v1).

### OpenAPI production servers

Version 4 Templates may declare `httpServers` independently of `mcpServers`. A Template using only HTTP servers may omit `mcpServers`; the reader normalizes the missing list to `[]`. Names must be unique across both lists. A production's `server` selects the protocol; `produceTool` and the asynchronous tool names identify OpenAPI `operationId` values for an HTTP server.

```yaml
httpServers:
  - name: video-api
    url: https://api.example.com
    openapiFile: schemas/openapi.json
    callTimeout: 30                  # seconds; bounded by the action and submission lease
    publicBaseUrl: https://media.example.com
```

Declare exactly one of `openapiFile` (a JSON file inside the Template package) or `openapiUrl` (absolute or relative to `url`, on the same origin). The configured `url` controls execution; OpenAPI `servers` cannot redirect calls. V1 supports OpenAPI 3.1, GET/POST, local references and JSON bodies/responses. Operations used by production must have unique explicit IDs and supported shapes; unrelated upload or DELETE operations are not exposed as production tools.

Recipes group arguments by location: `{ body: { subject: "Example" } }` for a JSON POST, or `{ path: { task_id: "..." }, query: { page: 1 } }` for path/query parameters. Only groups used by the operation are generated. MCP Recipes retain their existing argument shape. A poll can declare `arguments: { path: { task_id: "{jobId}" } }`. Result pointers address the normalized answer, for example `/structuredContent/data/task_id` for the submitted Job and `/structuredContent/data/videos/0` for an Artifact Output.

Use the Agent's secure `apiKey` for header API-key or bearer authentication. An ordinary declared `x-api-key` header is also recognized. Authentication headers are injected at execution and excluded from Recipe schemas. `headers` is for non-secret technical configuration; never put credential values in a Template. No credential is stored in the execution descriptor or Production Manifest.

Calls default to 30 seconds. Transient errors use the native engine's bounded retry policy and honor `Retry-After`. Declare `production.idempotency.argument` only when the service guarantees idempotence; a JSON Pointer such as `/body/requestId` selects a grouped argument. An uncertain POST without declared idempotency is not sent again automatically. A changed contract fails no Mission by itself: a call follows the address and method the service declares today, within the declared destinations and operations. An HTTP 400 or 422 refusal reads the contract again, as for an MCP (see "Schema refresh").

An Artifact Output must be an HTTP(S) URL. When the API returns a relative web path, configure `publicBaseUrl` so the URL resolves to media reachable from both the Review browser and Publisher runtime.

### Isolation of the production server (ADR-094)

A server named by `production` is not in the Agent's runtime: it is left out of `mcp.servers` in `openclaw.json` and carries no `Authorization` header, so the Agent can neither call it nor read its credential. On a Template update and on Project reconciliation every active Agent is resynchronised: a recorded key for a production server is removed with `runtime.mcp.servers.remove` (the whole entry goes, header included). The runtime's servers are one list for the Project: a key another active Agent still records stays. The Agent's recorded `mcpServerKeys` change only once the removal is confirmed. A production Run is refused (`isolation_pending`) while the Agent still records the server; when a removal fails the Agent keeps it, the Agent's page shows the error, and the next reconciliation retries. The credential then exists only in the Agent's configuration in Convex.

Manual check on a real gateway (not run by the test suite, which fakes the runtime on the real `openclaw.json` helpers): with an Agent whose Template declares `production`, (1) activate it from a build that predates the isolation, so `openclaw.json` holds the server with its header; (2) update the Template, or reconcile the Project, and read `mcp.servers` in the Instance's `openclaw.json`: the production server and the header must be gone; (3) with a session of that Agent that was already open before the removal, ask it to list its tools and note whether the production server's tools are still listed (a running session may keep them until it restarts or the gateway reloads its configuration; record the result and, if they persist, whether a gateway restart is needed); (4) start a production Mission and check that the Run starts and that the Agent cannot reach the server.

### Version 4: native tool schemas and declarative production (ADR-094)

A production Mission type requires `schemaVersion: 4`. OpenGroow discovers the native tools, validates the Technical Recipe against the effective input schema and gives the Agent the JSON Pointers, instructions and expected schemas of its generate markers. The engine resolves those values, validates and persists the final native arguments, then submits them. A declared video Artifact Output supplies the media in Review. Recipe References and composed Production Plans are reserved for later steps.

- Several Mission types of one Template may declare `production`. Besides `server` and `produceTool`: `schemaOverrides` (`input`, `output`: paths to JSON Schema files in the package, each replacing the native schema outright), `artifactOutputs`, `artifactInputs`, `async` and `idempotency.argument`. Declare only what the MCP does not already say: a Mission type declares exactly one Artifact Output (`path`, `kind`; no name), an Artifact Input receives the URL as is, `valueTemplate` and `when` are optional. The `publish` declaration is unchanged and has no `artifact` key: the root production's single Artifact Output feeds the media of the Publishable in the existing vocabulary (a URL, the ordered `slideUrls` of a carousel, or an object with `variants`); `publish.resource` is refused on a version 4 Mission type that declares `production` (the error names the Mission type and `publish.resource`): the media has one source, the Artifact Output. `publish.kind`, `require`, `platforms` and `onPublished` are unchanged.
- Composition and lifecycle rules, checked at install and by `groowhub validate template` (the complete reference package is the `generic-async` fixture of `packages/agent-templates`):
  - Paths are JSON Pointers. `*` ("each element of an array") is accepted in an Artifact Input `path` only; output, job id and status pointers never carry it.
  - `when` is a mapping of property names to literals (string, number or boolean) on the immediate parent object of the pointed value. Several keys form a conjunction (all must match). No operator, list, object, null, index or filter.
  - Two Artifact Inputs are ambiguous, and refused, when their paths can address the same location (same depth, each segment equal or `*`) and no element could be told apart: they are accepted only if their `when` conditions constrain one same property to different literals (`{ type: video }` and `{ type: image }`). An input without `when`, or `when` conditions on different properties (`{ type: video }` and `{ slot: main }`, or `{ type: video }` and `{ type: video, slot: main }`), can match one element and are ambiguous.
  - `valueTemplate` is any JSON value; every string in it (nested objects and lists included) accepts only the placeholders `{url}` and `{kind}`. Polling and result `arguments` accept only `{jobId}`. No expression is accepted.
  - `async` needs `jobId`, `poll.tool`, `poll.arguments`, `poll.status`, and non-empty `poll.success` and `poll.failure` lists of literals (strings or numbers, compared strictly, never both at once). `result` is optional. A status listed in neither list stays in progress until the timeout, so list every terminal failure status (a Video job ends as `cancelled` when its project is suspended or deleted: declare `failure: [failed, cancelled]`).
- Paths are JSON Pointers; `*` ("each element of an array") is allowed on Artifact Inputs only. `when` is an equality on a property of the immediate parent object. `valueTemplate` accepts only `{url}` and `{kind}`; asynchronous arguments accept only `{jobId}`. No expressions, no code. Two Artifact Inputs may not match the same location.
- `idempotency.argument` is a promise about the MCP, not a feature of OpenGroow: declare it only if the server really guarantees idempotence for that argument. It is reserved to the engine; a recipe cannot set it.
- A Bundled Recipe file keeps `name`, `description`, `instructions` and `constraints` at its root and no `templateId` or `missionType` (the Mission type gives them). A production Recipe file carries native `parameters` and omits `schemaVersion`. Its `parameters` value is the arguments tree of the produce tool. The former file property `technicalRecipe` is rejected as an unknown key; rename it manually to `parameters`. Each parameter is a fixed value, `{ type: generate, prompt: "<instruction>" }` (any JSON type, a whole object or array included) or `{ type: recipeRef, ref: "<key>" }` (only at a declared Artifact Input; `ref` is a local key with a matching `recipeReferences` entry). A value is a marker if and only if its key set is exactly `{type, prompt}` with `type: generate`, or exactly `{type, ref}` with `type: recipeRef`; any other object (a native `{ type: video, slot, source }` for example) is a fixed value. The Agent never sees or sends the Technical Recipe.
- **`agentsMd` of a Mission type that declares `production` is editorial guidance** (how to prepare a good prompt for this engine, constraints of its syntax). It must not describe how to call or orchestrate a tool: the Agent has no access to the production tools. OpenGroow also injects it into the context of a Mission that composes this Mission type's Recipe, so keep it self-contained. This is a convention, not validated.
- Never put a credential in a package, a recipe or a schema override. Credentials stay in the integration's secure configuration.

```yaml
schemaVersion: 4
mcpServers:
  - name: clip-engine
    transport: streamable-http
    url: https://clips.example.com/mcp
missionTypes:
  - type: render_clip
    kind: creative
    agentsMd: render_clip.md
    production:
      server: clip-engine
      produceTool: render_clip
      idempotency: { argument: clientRequestId }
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
    recipes:
      - id: hook
        path: recipes/render_clip/hook.yml
```

The snippet above is abbreviated (a real profile also declares `category`, `label`, `payload` and `publish`). Complete, valid packages (synchronous, asynchronous with composition inputs, and with Schema Overrides) are in `docs/prd/generic-mcp-integration.md`, Appendix A.

#### Schema refresh and fingerprint history (#275)

OpenGroow reads the tool schemas of a version 4 production server again, with `tools/list`, when the Agent is activated, when a Template update is applied, on a manual refresh (action `mcp_tool_refresh.refreshProductionTools`), and after a refusal that may come from the schema (ADR-110: once per Run, and when a Recipe is saved; `rereadToolSchema`, one tool, Schema Overrides applied). All of them are actions: no mutation calls an MCP. Activation and update only log a failure; the manual refresh returns it. The stored schema has no expiry, and a re-read that fails leaves it and the discovery state as they were.

- **Scope of the manual refresh: one Agent** (a Project and a Template). The cache is keyed that way, the Agent owns the Template and its `apiKey`, and an update concerns one Template. The refresh sends the Agent's `apiKey` as a Bearer token for that call only; no credential is ever stored. A per-Project refresh is a loop over Agents and is not offered.
- The effective schema is computed in one place, with the Schema Overrides of the installed package files applied (`applyOverrides`); the native schema and its fingerprint stay recorded beside it.
- An unchanged schema writes nothing. A changed one replaces the cache row and adds a row to `mcpToolSchemaHistory` (the new fingerprint and the `previousFingerprint`; the first discovery adds one without a previous). `readFingerprintHistory` lists them oldest first.
- A refresh that fails (server unreachable, malformed answer, a declared tool or an override target no longer listed) leaves the cache as it was and reports the error. A version 3 Template has nothing to refresh.

#### Discovery lifecycle and states (#268)

An authenticated MCP often cannot be read before the user has given the Agent its `apiKey`. The Template therefore installs first, credentials follow, and discovery runs again authenticated. One policy serves every path (`addFromFolder`, `addFromGit`, `addFromHub`, `linkFromFolder`, the public `project_templates.install`, activation, update, manual refresh).

| Step | What runs | Where |
|---|---|---|
| Install (folder, Git, hub, linked folder) | One attempt per production server, with the manifest headers (and the Agent's key if the Agent already exists). The result is stored with the Template, in the same mutation. | action, before the mutation |
| `project_templates.install` (self-host folder) | A mutation cannot call an MCP: it records `discovery_pending` per production server and schedules `refreshTemplateTools`, the same discovery as activation. | mutation + scheduled action |
| Agent creation and configuration | The `apiKey` is part of the Agent config (`activateAgent`); nothing is discovered yet. | |
| Activation | Discovery again, authenticated with `Bearer <apiKey>` (scheduled, never blocks the activation). The key is sent for the call only and never stored. | `activateAgent` |
| Update applied | Same scheduled refresh. | `applyUpdate` |
| Manual refresh | Same, returns the outcome. | `refreshProductionTools` |

States, per Agent (project + Template) and production server, table `mcpDiscoveryStates` (no credential, no schema in it):

- `discovery_pending`: installed by `project_templates.install`, discovery scheduled.
- `credentials_required`: the server answered 401/403 and the Agent has no key. The install **succeeds**, the cache is empty, and this state says why.
- `credentials_rejected`: 401/403 with the Agent's key.
- `unreachable`: network error, timeout, 5xx, 429 (retryable). `invalid_answer`: malformed `tools/list` (not retryable). `tool_missing`: a declared tool or an override target is not exposed.
- `ready`: the tools are cached.

Install refuses (nothing written, no half install) on `unreachable`, `invalid_answer` and `tool_missing`, as before; a retryable refusal says "retry later". An auth answer never refuses an install. At refresh, a failure keeps the previous cache; an `unreachable` answer leaves a `ready` server `ready` (it records `lastError`), the other failures move the state.

The production capability is usable only when every production server is `ready`: `readProductionStatus` (and the public query `mcp_discovery_state.productionStatus`) answers `{ applicable, usable, servers }`; a version 3 Template is `applicable: false`. Production requires discovery of the declared native tool schema.

A linked folder is saved again and again. Discovery runs only for a production server whose discovery-relevant declaration changed since a settled answer (`ready`, `credentials_required`, `credentials_rejected`): the digest covers the `mcpServers` entry (URL, transport, headers), the production blocks that use the server and the Schema Override files they name. An unchanged declaration makes no network call and a failing server never blocks saving it. The other install paths always discover (an install is deliberate). A key the Agent gained since a `credentials_required` answer makes that server worth asking again.

### Outdated versions

A Template version stored under `schemaVersion: 1` or `2` is **outdated** (since version 3 a new Run starts from version 3 or above only). It is still read from its stored files (Missions, Artifacts, Publications and Recipe Snapshots keep their history; `kind` and `recipes` are not valid in it), but nothing new may start from it until the Project updates the Template. Whether a version is outdated is derived, never stored: `isTemplateVersionRunnable(manifest)` and `profileSchemaVersionOf(manifest)` from `@opengroow/agent-templates` read the `schemaVersion` the reader records on the manifest (absent means 1). `template:validate` refuses to publish a package under version 1 or 2. A deployment that does not know a `schemaVersion` refuses the version at install and update, leaving the current version untouched; this is why the Template releases can be prepared before the product is deployed.

## Feasibility Check of a Mission type (ADR-111)

A Planned Content may be impossible to produce, and only the service that produces it can tell. A `creative` Mission type may declare a **Feasibility Check**: OpenGroow then has the service plan each content of that type before the user sees the Content Plan draft. No Agent takes part. Without the declaration nothing changes; Manual and scheduled Missions are never checked.

```yaml
missionTypes:
  - type: create_article
    kind: creative
    payload: '{"keyword":"","keywordId":"","articlePlan":null}'
    feasibility:
      server: example-mcp                           # one of mcpServers
      mcpTool: check_article_feasibility            # starts a check
      statusTool: get_article_feasibility_status    # reads it
```

Both tools are called with the Project's `apiKey` as `Authorization: Bearer`. Their contract is fixed:

| Tool | Input | Output (`structuredContent`) |
| --- | --- | --- |
| `mcpTool` | `{ key, title, brief, taken }` | `{ runId }`; a refusal is a tool error (`isError`) with a `message` |
| `statusTool` | `{ runId }` | `{ status: "running" }`, `{ status: "failed", error? }` or `{ status: "completed", output: { feasible, summary, payload? } }` |

- `key` identifies the content and its text. The same key must return the same run, so that a repeated call costs nothing. A new start must open a new run when that one failed, or when it gives, or could give, a payload now in `taken`: a text comes back when the user reverts an edit.
- `taken` holds the payloads already given to other contents of the same plan produced by the same Template, so that the service does not repeat them. Checks of one plan run one after the other.
- Do the production planning itself, not an estimate of it, and put what production reuses in `payload`.
- `payload` may only fill keys that the Mission type's default `payload` declares. Its keys must be printable ASCII and not start with `$` or `_`. At Production Start it is merged over the defaults, never over `publishTargets` or `publishAt`; OpenGroow interprets none of it. The Mission instructions must say what to do with these values, and what to do when they are empty.
- `summary` is shown to the user on the content.

A content is shown as **unchecked**, with the reason, when a call fails, an answer does not follow this contract, the payload holds an undeclared key, or the check is still running after 15 minutes. It stays in the plan, and production plans it as it does without a check.

An infeasible content (`feasible: false`) is left out of the plan: the draft does not hold it, and its `summary` is kept as the reason on the planning Run (Run History). A decision left without content is shown as having no feasible content. When nothing is left, the preparation fails and lists the reasons.

Before anything is dropped, the refused contents go back to the Strategy Agent **once**, in a Content Planning Run of their own: see the replacement request of the `content_planning` result. An unchecked content is not replaced.

## A default Schedule

A Mission type may declare the cadence of the Schedule OpenGroow creates for it when the Agent is activated:

```yaml
missionTypes:
  - type: weekly_report
    payload: '{}'
    defaultSchedule: { unit: weekly, dayOfWeek: 1, hour: 8, minute: 0 }
```

`unit` is `daily`, `weekly` (needs `dayOfWeek`, 0-6) or `monthly` (needs `dayOfMonth`, 1-31); `hour` 0-23, `minute` 0-59. The Schedule uses the Mission type's `payload` and the user's own timezone (the dashboard sends the browser's). It is created once: a Mission type that already has a Schedule for the Agent keeps it, so reactivating does not duplicate it. The user can change its cadence, pause it, delete it or press Run now on the Schedules page.

## Publishing from a Template: the Publishable guide (ADR-069)

By default a Template publishes through its own MCP. A Mission type can instead hand publication to the Project's **Publisher** (see `docs/domain/publishing.md`): the Agent returns a **Publishable**, a small JSON object of references (URLs) and text, and OpenGroow posts it on the channels the human chose. This guide is the whole path for an author writing a Template for their own MCP. Opting in is per Mission type; Mission types without `publish` behave as before.

### Contract at a glance

| Who | Guarantees |
| --- | --- |
| **MCP** | Returns public HTTPS URLs reachable by Postiz. Recommended output names: `videoUrl`, `coverUrl`, `imageUrl`, `slideUrls` (ordered array). Not mandatory. |
| **Manifest** | `publish.kind` (strict), `publish.require` (can only tighten), `publish.resource` (asynchronous MCP only: the tool OpenGroow calls once when the job completes to get the media), `publish.onPublished` (optional: the endpoint OpenGroow calls once per Publication reaching `published`, see below). |
| **Agent** | Synchronous MCP: returns the whole `artifact.publishable` valid for the kind (copies MCP fields 1:1, or translates another shape). Asynchronous MCP: writes only the text part, in its `in_progress` RunResult, never a media URL. Never publishes. |
| **OpenGroow** | Validates `artifact.publishable` per kind (and `require`), retries the Agent with the error, then publishes through the Publisher. Refuses channels whose platform cannot carry the kind. |

The strict contract is the `publishable`, whoever assembles it. For a synchronous MCP the Agent writes all of it (the MCP naming is a convention that keeps its work trivial, not a lock-in). For an asynchronous MCP (produce, poll, fetch) OpenGroow merges the media returned by `publish.resource.tool` into the Agent's text, then validates the whole. The JSON examples below show the recommended shapes.

### What your MCP must expose

OpenGroow never downloads, stores or transcodes media (ADR-010): it passes **URLs** to the Publisher, and the Publisher (Postiz) fetches them itself. So the MCP must return, for each media:

- a **public HTTPS URL**, reachable from the Postiz server (not `localhost`, not a private network, no cookie or interactive login; a signed URL is fine as long as it stays valid until the post is sent, which can be later when scheduled);
- a URL of at most 2048 characters, serving the file with a correct content type (`video/mp4`, `image/png`, `image/jpeg`...);
- for a carousel, the list of slides **in display order**, as a JSON array.

The MCP does not publish and takes no Postiz, channel or board setting.

### 1. Declare `publish` in the manifest

On the Mission type's entry in `missionTypes[]`:

```json
"publish": {
  "kind": "video",
  "platforms": ["instagram", "tiktok"],
  "require": ["title", "coverUrl"],
  "resource": { "tool": "get_video" }
}
```

| Key | Required | Meaning |
| --- | --- | --- |
| `kind` | yes | One of `video`, `image`, `carousel`, `article` (closed set owned by OpenGroow; a new kind is a product change). An `article` requires `resource`: its MCP owns the whole Publishable (see below). |
| `platforms` | no | The platforms the content can go to, among the identifiers of `PLATFORM_IDS` in `@opengroow/publisher-sdk` (`instagram`, `tiktok`, `pinterest`, `youtube`, `x`, …). A channel on another platform is disabled in the picker and refused by the server; `instagram` also covers `instagram-standalone`. Absent: every channel that can carry the kind. An unknown identifier is refused by `template:validate` (ADR-073). |
| `require` | no | Optional fields of that kind your Template **guarantees**. A RunResult without one of them is rejected with a precise per-field error and the Agent retries. It can only tighten the format, never loosen it: required fields cannot be listed, `metadata` cannot be required, duplicates and unknown names are refused. |
| `resource` | no | Asynchronous MCP only: `{ "tool", "idArg"?, "map"? }`. `tool` is an MCP tool of the server that runs the External Job; `idArg` is the argument carrying the job id (default `runId`); `map` is an optional map from a media field (`videoUrl`, `coverUrl`, `imageUrl`, `slideUrls`, or any field of an `article`) to a path in the tool output (dot keys, `[n]`, `[*]`; `[*]` only for `slideUrls`) for an MCP that does not use the recommended names. Requires an `externalJobsByMissionType` entry for the Mission type. Replaces the former `publish.media`, which is now rejected. Refused on a version 4 Mission type with a `production`. See the next section. |

Destinations are not declared: `targets` is rejected. Where content goes is chosen on the Mission or Schedule among the channels of the Project's Publishers. `validateManifest` (`packages/agent-templates/src/publish-declaration.ts`) checks all of this at Activation and `pnpm template:validate` reports it with the manifest path.

#### Asynchronous MCP: produce, poll, fetch

A long render cannot be copied by the Agent: it stops at `in_progress` and never runs again. The contract for an MCP that produces media is three tools: a launch tool returning a job id (`runId`), a status tool (`get_run_status(runId)`, declared in `externalJobsByMissionType`, polled by OpenGroow) and a tool returning the media (`publish.resource.tool`, with the recommended names `videoUrl`, `coverUrl`, `imageUrl`, `slideUrls`).

1. The Agent calls the launch tool and writes an `in_progress` RunResult with `job` and `publishable` carrying **only the text part** (`kind`, `caption`, and optionally `title`, `tags`, `link`, `altText`, `metadata`). A media URL there is rejected: the media comes from the MCP.
2. OpenGroow polls the status tool until the job is terminal.
3. On `completed`, OpenGroow calls `resource.tool` **once** with `{ [idArg]: jobId }` and merges the media into the Agent's `publishable`. The Agent's text is never overwritten. OpenGroow holds no URL template: it only talks to the MCP through MCP tools.
4. OpenGroow validates the merged `publishable` (kind, URLs, `require`). The Mission becomes `needs_human_review`, or `failed` with a per-field message (`publishable.videoUrl is missing: tool "get_video" returned nothing at "videoUrl"`) when the tool failed or a media is missing or invalid; no partial `publishable` is kept. An unreachable MCP is retried on the next tick.

**`article` (ADR-074): the MCP owns the whole Publishable.** The Agent writes no `publishable` at all, neither in its `in_progress` RunResult nor in a final one (one there is rejected and the Agent retries); `resource.tool` returns every field: `markdownUrl`, `coverUrl`, `slug` (lowercase, digits, hyphens), `title`, `description`, optional `category` and `metadata`. The markdown and cover URLs are read without a key, at commit time. `video`, `image` and `carousel` keep the split above.

#### Being told when it is published (`publish.onPublished`)

A Mission type that declares `publish` may ask OpenGroow to call its MCP once each Publication becomes `published` (ADR-074), for example to update its own status or submit the URL for indexing:

```json
"publish": {
  "kind": "article",
  "resource": { "tool": "get_article" },
  "onPublished": {
    "server": "seo-mcp",
    "method": "POST",
    "path": "/articles/{id}/published",
    "body": { "url": "{publication.externalUrl}", "commit": "{publication.externalId}" },
    "responseIndexingField": "indexing"
  }
}
```

- `server` is one of the Template's `mcpServers`; the call is a REST `POST` to its origin with the Agent's credentials, as review effects (ADR-013).
- Placeholders: `{id}` (the Mission's external id, `artifact.external.id`), `{publication.externalUrl}`, `{publication.externalId}`. Any other one is refused at Activation; a body field whose value is empty is left out. A call that uses `{publication.externalUrl}` waits until the Publication has its link (a Publisher may report the post published before its URL).
- `responseIndexingField`: the response field mirrored on the Mission's `indexing` (ADR-015).
- It is called once per Publication, never on a replay. It never blocks: a failed call leaves the Publication `published` and the Mission `done`, and the review shows "<Agent name> was not notified" with a button to resend it. **Make the endpoint idempotent.**

#### Being measured (`analytics`, ADR-078)

A Mission type that declares `publish` may also declare how its Publications are measured, next to `publish`:

```json
"analytics": { "collect": [1, 3, 7] }
```

- `collect` (optional): delays in whole days after the Publication became `published`, distinct positive integers. Omitted: the adapter's own delays apply (ADR-079), else `[1, 3, 7]`. Delays that fall on the same moment once held back by the adapter's earliest delay become one reading and one Snapshot.
- `analytics: {}` is enough to opt in: the Analytics Adapter declares the metrics and the one that ranks the posts, so the Mission type names no metric. A `primaryMetric` left in an old Template is still accepted but ignored, with a warning (`validateManifest` returns it in `warnings`): remove it.
- Any other key or `analytics` without `publish` is refused by `template:validate` and at installation. A Mission type without `analytics` is not measured, and existing Templates are unchanged.

The URL is frozen at the end of the job and must stay valid until publication. The review shows the media from the `publishable` (never from `review.path`) for a Mission type that declares `publish`. A synchronous MCP is unchanged: the Agent sees the URLs in its own tool call and writes the whole `publishable`.

### 2. What the Agent writes

OpenGroow appends a `## Publishable` section to the Mission's `context.md` with the JSON Schema of the declared kind (and the fields listed in `require`), so your instructions need not restate it. The Agent sets `artifact.publishable` in its RunResult. It is required for `success` and `needs_human_review` (both reach the review that publishes it). It carries references and text only, never content. Strict object: an unknown field is rejected with a per-field error.

Required vs optional fields (source of truth: `apps/convex/publishable.ts`):

| `kind` | Required | Optional |
| --- | --- | --- |
| `video` | `videoUrl`, `caption` | `coverUrl`, `title` (max 500), `link`, `tags` (max 30), `metadata` |
| `image` | `caption`, and `imageUrl` or `variants` | `imageUrl`, `variants`, `link`, `altText` (max 1000), `metadata` |
| `carousel` | `caption`, and `slideUrls` (1 to 20 URLs, in slide order) or `variants` | `slideUrls`, `variants`, `link`, `altText` (max 1000), `metadata` |

**Variants** (ADR-073): an `image` or `carousel` made once per service (another aspect ratio, another text) carries `variants`, keyed by the channel's platform (`instagram`, `tiktok`, `pinterest`…): `{ "instagram": { "slideUrls": [...], "caption": "…" } }` (`imageUrl` for an image). A variant has its own media and may override `caption`, `title`, `link` and `altText`. At publish time a channel receives the variant of its platform (`instagram-standalone` falls back to `instagram`), else the default media; with variants only, a channel they do not name is refused with the list of services the content was made for. An asynchronous MCP returns `variants` from its `publish.resource` tool, text included; the Agent never writes it.

URLs (including `link`) are valid URLs of at most 2048 characters; `caption` is at most 5000. Per-target settings (TikTok privacy, Pinterest board...) come from the Publisher configuration, never from the Publishable; `metadata` is not forwarded.

### 3. What OpenGroow does per kind

All kinds go through Postiz `upload-from-url` then `POST /posts`.

- `video`: one media, `caption` as the text. `coverUrl` is uploaded and sent as the thumbnail where Postiz supports a cover image (YouTube only).
- `image`: one media. `altText` is sent as the image `alt`.
- `carousel`: the slides are uploaded **sequentially** (upload order is slide order) and sent as the media list of one post. `altText` is applied to every slide.

Optional fields a platform has no equivalent for are **ignored silently**; they do not fail the publication.

| Field | Instagram | TikTok | Pinterest | YouTube | Others |
| --- | --- | --- | --- | --- | --- |
| `caption` | caption | description | pin description | description | text |
| `title` | ignored | title (90) | pin title (100) | title (100) | ignored |
| `coverUrl` | ignored | ignored | ignored | thumbnail | ignored |
| `link` | ignored | ignored | pin destination | ignored | ignored |
| `altText` | image alt | ignored | ignored | ignored | Bluesky, Mastodon, Slack, Tumblr: alt; others ignore |
| `tags` | ignored | ignored | ignored | video tags | ignored |

Postiz documents Instagram and TikTok covers only as a timestamp in the video, not as an image, hence `coverUrl` is not forwarded there. Source: https://docs.postiz.com/public-api/providers/.

### 4. Worked example (a): a video MCP

Your MCP has a tool `produce_video` that renders a video and returns `{ "result": { "video": { "url": "https://cdn.acme.com/v/42.mp4" }, "cover": { "url": "https://cdn.acme.com/v/42.jpg" } } }`.

Manifest:

```json
{
  "missionTypes": [
    {
      "type": "make-video",
      "label": "Make a video",
      "payload": "{}",
      "agentsMd": "make-video.md",
      "publish": {
        "kind": "video",
        "require": ["title", "coverUrl"]
      }
    }
  ]
}
```

`make-video.md` (instructions): call `produce_video`; do **not** call any publishing tool; write a short `title` and a `caption`; return the RunResult.

What the Agent returns:

```json
{
  "status": "needs_human_review",
  "summary": "Video ready",
  "reviewQuestions": [],
  "artifact": {
    "external": { "service": "acme-video", "id": "42" },
    "publishable": {
      "kind": "video",
      "videoUrl": "https://cdn.acme.com/v/42.mp4",
      "coverUrl": "https://cdn.acme.com/v/42.jpg",
      "title": "3 tips to ...",
      "caption": "Watch till the end #tips"
    }
  }
}
```

If the Agent forgets `coverUrl`, it is told `artifact.publishable.coverUrl is required: Mission type "make-video" declares it in publish.require` and retries in the same Mission. On approval, OpenGroow uploads the video (and the cover for YouTube) to Postiz and posts it to the chosen channels.

### 5. Worked example (b): a carousel MCP returning an array of URLs

Your MCP has `make_carousel` returning `{ "result": { "slides": [ { "url": "https://cdn.acme.com/c/1.png" }, { "url": "https://cdn.acme.com/c/2.png" }, { "url": "https://cdn.acme.com/c/3.png" } ] } }`.

Manifest entry:

```json
"publish": {
  "kind": "carousel",
  "require": ["altText"]
}
```

The MCP is synchronous, so the Agent writes the text and copies the slide URLs in the order returned (they are 1 to 20, the first URL is the first slide):

```json
"publishable": {
  "kind": "carousel",
  "slideUrls": ["https://cdn.acme.com/c/1.png", "https://cdn.acme.com/c/2.png", "https://cdn.acme.com/c/3.png"],
  "altText": "A three-step recipe, one step per slide",
  "caption": "Save this for later"
}
```

The slides are uploaded one after the other, so the carousel keeps its order on the platform. A slide URL that Postiz cannot fetch fails the Publication with an explicit error, which can be retried on its own.

### 6. Remove publishing from the MCP and the instructions

A Mission type that declares `publish` **must not publish itself**:

- **The Agent never publishes.** Remove every call to a publishing tool from its `AGENTS.md` and tell it to return the `publishable` instead. Publication happens on the human `publish` action of the review, or automatically with `autoPublish`, executed by the Publisher.
- **No dual-write.** Remove the publishing settings from the MCP too (Postiz channel, board id, credentials, `pinterestBoardId`-style parameters) and from its dashboard and `statusCheck`. The Template must not both publish through the MCP and declare `publish`, or the deliverable would be posted twice.
- The destination is not chosen by the Agent: it comes from `payload.publishTargets` (keys of Publisher channels, always `<platform>:<handle>`, chosen by the human when creating the Mission or Schedule and editable in the review, no default). Remove target or board parameters from Mission and Schedule payload instructions and from the Mission type's payload fields accordingly.
- Keep the review's `publish` capability for the Mission type; the generic engine routes it to the Publisher instead of an MCP effect.

`article` publishing (GitHub, `seo`) is out of V1 and stays in its MCP.

### Skipping a Mission

A Mission type may declare editorial reasons to close without a deliverable.

```yaml
skipReasons:
  - code: no_matching_topic
    label: No topic matches the brief
```

Return `{"status":"skipped","skipReason":"no_matching_topic","summary":"None of the suggested topics covers the requested audience."}` with a declared code and a non-empty explanation. Omit artifacts and publication data. Use `failed` for technical failures. External Job statuses follow their own polling contract. See [ADR-112](adr/112-skipping-a-mission.md).
