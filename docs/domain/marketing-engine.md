# Marketing engine: Sources, scoring, Creative Families

Part of the OpenGroow glossary: see [GLOSSARY.md](../../GLOSSARY.md) for the vision, bounded contexts and term index.

### Source

A **Source** is one dated, machine-written record of something an Agent saw in the outside world — a social post, a search keyword, a product signal — in a form common to every kind of origin, so a single **Sources** page can list and compare records from different Agents (e.g. `social-engagement` and SEO). It replaced the social-specific Observation (ADR-051): the model is domain-agnostic, social media is only the first origin.

- **Source declaration**: for each kind of Source it can produce, an Agent Template declares — entirely in its manifest (`sources[]`, mirroring `missionTypes[]`), never in dashboard or Convex code — a **type** (unique in the Template), a `label`, a free-text `family`, an `agentsMd` instruction file (unique across the Template's Mission types and Sources) and an `analysisSchema` (JSON Schema, restricted to an allow-list of keywords the validator and the dashboard both support); an optional **Platform** (below); asynchronous enrichment is declared beside it in `externalJobsBySource`. Every Source record carries the type of the declaration that produced it (`sourceId` on the record); a record whose type the Template did not declare is rejected. Label and family come from the declaration, never from the Agent, so they stay consistent across records. _Avoid_: "Source Capability" — a separate term was considered and dropped, the declaration is enough.
- **Shared Source type** (ADR-095): a type declared by the Source Agent Template, present in every Project. Another Template writes it without declaring it, naming it in `sharedSources` with its own ingestion instructions; the Source keeps that writer. A Template's own declaration of a type comes before the shared one, but the analysis of a shared type is always the **Enrichment Agent**'s: a Source ingestion Job only writes it.
- **Platform** (ADR-077): where a Source comes from (Instagram, TikTok…), declared by its Template on the Source declaration: a name, a logo, the domains of its pages, how a post is recognised so it is ingested once, and how its thumbnail is found. Generic code never names a platform; a Source whose Template declares none has no logo, no thumbnail and is matched by its page.
- **Three layers** on every Source: common metadata (origin, dates, processing status), a common **marketing representation** (what it teaches: topics, audiences, problem, intent, reproducible elements…), and a **Source Analysis** block specific to its origin (an Instagram Reel's hook and pacing, a keyword's search volume). Content-craft fields (hook, pacing, CTA…) belong to Source Analysis, never to the common layer — they describe a piece of content, not every origin.
- **Normalized by a Source ingestion Job, against a schema OpenGroow owns**: the common schema is defined once by OpenGroow and validated on every write, with errors handed back to the writing Agent so it can correct itself. An optional `raw` (verbatim capture, 64 KB cap) may accompany it, and `runId`/`sourceJobId` provenance is set by OpenGroow from the Source ingestion Job execution in flight, never by the Agent. `sourceJobId` points to the generic `jobs` row whose type is `source_ingestion`. Scoring is the opposite: never written by an Agent, always computed by OpenGroow with the same rules for every origin, so a score means the same thing whichever Agent produced the Source.
- **Append-only**: a Source is always a new dated record — the same Reel seen twice, or a keyword collected weekly, yields several Sources. The one exception is a re-read: an entry with the same origin and capture time as an existing Source of the Agent (a batch read again after a failed execution) is not written twice. A natural key linking a series may come later.
- **Enrichment is optional** and belongs to the origin: only some (e.g. a Reel needing transcript and frames) have one; every shared Source type does. A Source without enrichment is `ready` as soon as it is written, provided its marketing representation is usable (see **Source Agent**) — a Source with an empty/unusable marketing representation is not eligible for scoring even once `ready`.
- **Pipeline status is derived, not stored**: no single field names "where a Source is." The dashboard computes a stepper (Ingestion → Ready → Scored, with Failed/Unavailable/Excluded as terminal states) from `status`, `scoring` and `excluded`, which already exist and would otherwise desync from a stored summary field. A Source is never produced from: no Mission is created from it (ADR-089).
- **One Source per post** (ADR-076): ingestion keeps one Source per post and Agent, and one per post across the Project for a shared Source type (ADR-095). A post is identified by `originKey` (`source_origin.ts`), which ignores tracking parameters and the variants of a post's path as its Template's Platform declares them (on Instagram, `/p/` vs `/reel/`), so the same post shared on another day is not scored twice. The older Source stays. Sources ingested before this rule have no `originKey` and are not matched.
- **Manual Source submission** (ADR-095): a user submits the URL of a specific publication from the Sources page. OpenGroow creates a Source in `processing` and starts the **Enrichment Agent** on it. It creates no Mission and requires no engagement Agent; a duplicate publication in the Project is not added again, and a failed Source can be retried. A share link, which names no publication, is resolved by following its redirects, only between pages of the declared platforms.
- **No production from a Source** (ADR-089): Sources are inspiration only. They feed the Replication Score, Recipe Generation and Content Planning; no Job and no action turns one into a Mission. Sources scored before ADR-089 lose the fields the old routing wrote (`selectedAt`, `producedAt`, `publishedAt`, `productionMissionId`, `routing`, `routeTo`).

### Source Agent

The `source` Agent Template (ADR-052): a system-like Agent Template, activated the same way as any other, whose `score` is common to **every** Source regardless of which Template produced it. It replaces the earlier arrangement where `score_observation`/`plan_observation_production` were declared on, and always dispatched to, the `social-engagement` Template specifically.

- **`score`**: judges a single Source against three fixed, origin-agnostic questions — how relevant it is to the Project's product/audience (`productFit`), how strong its underlying idea/angle is (`creativeStrength`), and how exploitable it is with the Instance's own production capabilities (`replicability`). All three are always required — never left blank for lack of data. The judgment reads the Source's common **marketing representation** + the Brand Core, and the origin-specific **Source Analysis** when present, but never *requires* it: `productFit` in particular must never need `Source Analysis` to make sense, because a well-formed marketing representation already carries whatever an enrichment step found worth surfacing. Dispatched by a new periodic per-Instance job (Jobs page, pause/Run Now like a SourceJob): one `score` Mission per `ready`, unscored Source found on each pass.
- _Avoid_: confusing the scoring Job with a Mission or an Agent: it is plain Convex code that computes the Replication Score; nothing is produced from the Source afterwards (ADR-089).

See ADR-052 (its routing half was removed by ADR-089).

### Enrichment Agent

An Agent Template that declares the `source_enrichment` Job (ADR-095): it analyses the publication of each Source waiting in `processing` and completes it. A Project has at most one active: a second activation is refused, as is a Template version that would turn an active Agent into a second one. It never ingests or scores a Source.

- **Enrichment Job**: runs daily and at once on a manual submission or a retry, one publication per Run, chaining until none is waiting, those with the fewest attempts first. A failed attempt is retried three times, then the Source is `failed` with its reason; a publication the analysis reports unavailable is `unavailable` at once.

### SourceJob

The unit of work that fills the database with a **Source**: fetch the content (an Agent's raw session report, an MCP such as a keyword provider), normalize it into the common schema, and write it — one and the same behavior whatever the origin (`engage`, SEO…). It executes an Agent, but it is **not a Mission**: a Mission is work a **human** triggers and that may be reviewed; a SourceJob ingests data and involves neither. Trackable and retryable from a dedicated Jobs page.

- **One Agent instruction file (`agentsMd`) per Source type**: _ingest_ (fetch, normalize, write the Source). A Source that needs a long analysis is written as `processing` and completed by the **Enrichment Agent** (ADR-095), not by the SourceJob that wrote it.
- **One SourceJob per Agent, batched**: a run of the job covers every Source its Agent declares and everything not yet handled, in a single Agent session — each SourceJob costs a session. Each Source keeps its own processing status inside the batch, and retry is per Source. What was handled is tracked on the job side, never on the Agent's Runs, so a Run that has nothing to do with Sources (e.g. writing an article) is never touched. One session reads at most 15 Runs; when more are waiting (a backlog after an outage), the next batch starts right after a successful one, up to 10 in a row, and the rest waits for the next scheduled run. A failed batch is never restarted on its own.
- **Scheduled, never triggered by a Mission's end**: a SourceJob runs on a recurrence the user sets per Agent from the Jobs page — a mechanism separate from a **Schedule**, which only ever creates Missions — or when a long-running external job finishes (resumption). A Mission knows nothing about Sources: an Agent whose Missions leave raw material behind (e.g. `engage`'s session report) describes in the Source's own instructions where to find it, and OpenGroow hands the job the Agent's Runs since the previous job so it can read what it needs. What to poll for a polled origin (e.g. seed keywords) comes from the Agent's own configuration.
- _Avoid_: confusing with **External Job**, which is launched by an **Agent** during a Mission's Run. Both may poll an external MCP and resume work; what differs is who owns them and what triggers them, not where the work executes (hence not "internal job").

### Observation

Retired term: the social-specific record of a post an Agent liked or commented on during an `engage` Run. It was replaced by the **Source** (ADR-051), which any origin can produce; the `observations` table (its rows purged by migration, its declaration kept only until that has run everywhere), its harvest at Run end, its `enrich_observations` Mission (deleted by migration) and its Observations pages no longer exist. Say **Source**, and **SourceJob** for the work that fills it. The scoring, selection and production behavior once documented here now belongs to the Source (see **Source**, **Replication Score** and **Creative Family**).

- _Avoid_: using it for new work; and calling a Source an Insight, a Learning, or a Metric — a Source is unprocessed evidence, not a conclusion drawn from it.

See ADR-051.

### Creative Family

The creative mechanic that several of an Instance's Sources share (e.g. "fake_sms", "mini_story", "letter_reveal"). Its `description` states that mechanic. A Creative Family is a list the **user curates**: scoring does not create it and does not assign a Source to it, so a newly scored Source arrives unclassified.

- **Per Instance, not predefined globally**: there is no shared, cross-Instance taxonomy. What counts as a "format" differs between Instances/brands.
- **At most one family per Source**: the single reference `creativeFamilyId` on the Source. Families created before ADR-082, and the Sources assigned to them, are kept as they are.
- **Scoring ignores it**: a scoring result that still carries a family (Agents installed earlier) is accepted and that part is dropped.
- **Descriptive**: it does not feed into the Replication Score.
- **A group of Sources, nothing more**: it owns no Production Recipe and carries no performance of our own productions. What it shows is the **external popularity** of its Sources (what others published), never the **internal performance** of contents produced with a Recipe. It can be picked as a shortcut to select several Sources as inspiration for a Recipe Generation.
- _Avoid_: letting scoring or an LLM create families by itself (the earlier behaviour produced many near-duplicates), and using it for the Template-declared grouping, which is a **Source group**.

See ADR-051, ADR-082.

### Production Recipe

A reusable method for producing content with one Mission type, equal to a **Technical Recipe** plus **Creative Instructions** (ADR-092): a first-class, per-Project entity with a name and a description, written for **one Mission type of one installed Template** (the Template id plus the Mission type, so two Templates exposing a Mission type of the same name stay distinguishable). It depends on no **Creative Family** and keeps no reference to a Source: whatever inspired it (an idea, Sources, a family) only helped to write it. Several recipes can target the same Mission type; a recipe for another type is a separate recipe. Its content lives in its **Recipe Versions**. The Technical Recipe is not an entity of its own: it is a part of a Recipe Version. A recipe has no status: it is never archived, it is deleted for good, in one transaction, with its versions and its Planned Contents not produced yet (the proposals of the draft plan and the approved contents whose date has not passed and whose production has not started), after a confirmation that gives their number. Those contents hold only the recipe id, no snapshot, so they could not be produced without it. Missions already created with it, running ones included, keep their Recipe Snapshot and run, retry and resume from it; their Publications stay attributed to it. Started, cancelled, rejected and past contents stay as history, showing the recipe as deleted.

- **Validated on creation** against the installed manifest (the staged version counts): the Mission type exists and is **creative** (see **Recipe Compatibility**).
- **Mandatory for a creative Mission**: a Mission of a creative Mission type is created with a recipe, never without one (ADR-091). A Mission of an operational Mission type has none.
- **Never selected by the server or the interface**: the recipe is chosen explicitly at Mission creation. Nothing is preselected and nothing fills in a missing one.
- **Bundled or Custom**: it is either provided by a Template (**Bundled Recipe**) or written by the user (**Custom Recipe**); both share the same data and versioning.
- **Managed in one place**: creating, generating, reviewing, editing and deleting recipes all happen in the Project's Recipes workspace, never from a Creative Family.
- **Always targeted**: a recipe has a **Recipe target**, required at creation and compatible with an installed Template; it is what decides Recipe Compatibility. It does not depend on an Agent instance: with no compatible Agent it stays, unusable.
- **Per Project**: every read and write is checked against the Instance; another Project can neither see nor use it.
- _Avoid_: a "draft" recipe (the draft is the form before saving), putting a recipe's creative text in an Agent Template, and saying a recipe "belongs to" a Creative Family (it did before ADR-088).

### Recipe target

The Template id and the Mission type a **Production Recipe** is written for: the technical contract it depends on. It is set when the recipe is created and can be changed only for a **Custom Recipe**. It ties the recipe to a Template, not to an Agent: with no compatible Agent the recipe stays, and cannot be used. _Avoid_: "Production target" (the quantity of contents Content Planning aims for) and "Publish target" (a destination of publication); the three are different.

### Bundled Recipe

A **Production Recipe** provided by an Agent Template for one of its creative Mission types, and provisioned into every Project that installs the Template. Its identity is the Project, the Template, the Mission type and the id the Template gives it, which stays stable across Template versions. It is usable as is, but read-only for the user: it cannot be edited, retargeted or deleted on its own. It is **duplicated** into a **Custom Recipe** to be changed. When a new Template version changes its content, it gets a new Recipe Version, only if the content changed; Missions already created keep their Recipe Snapshot.

- **Provisioned, never created at Mission creation**: provisioning is idempotent and runs when the Template is installed or updated and when an Agent is activated. Creating a Mission only checks and never creates a recipe.
- **Removed from a Template version**: it becomes a Custom Recipe, with its identity, versions, snapshots and references kept, and nothing else changes for it. The Template update shows it. A Custom Recipe is never overwritten by a Template: if a removed Bundled Recipe comes back in a later version, a new Bundled Recipe is provisioned beside the Custom one.
- **Outlives its Agent**: it belongs to the Project, not to an Agent. Deleting an Agent deletes no recipe, Bundled or Custom; they keep their target and cannot be used to create a Mission until a compatible Agent exists again. Installing the Template again finds them (same identity) and provisioning reuses them, never duplicates them. It is deleted only with its Project, never on its own.
- _Avoid_: "built-in" or "system" recipe, and saying a Custom Recipe "inherits" from a Bundled one: a duplicate keeps no link to its source.

### Technical Recipe

The native argument tree on a Recipe Version. Fixed values pass through unchanged. Each generate marker requests a value at its JSON Pointer. OpenGroow stores it as a native Convex object. Unsupported keys and ambiguous markers are reported with their JSON Pointers. A Mission pins a copy in its Recipe Snapshot.

### Creative Instructions

The `instructions` and `constraints` of a **Recipe Version**: reusable guidance on how to write the **Production Content**, never validated. The part of a **Production Recipe** the Production Agent reads.

### Production Content

The values the Production Agent writes for the generate markers, keyed by JSON Pointer. The Agent also writes the editorial part of the Publishable.

### Production Manifest

The final native tool arguments, including the declared idempotency key, persisted on the Run before submission. The engine resolves all generated values in one pass and validates the complete arguments before it calls the production tool.

### Custom Recipe

A **Production Recipe** written by the user, generated from the Recipes workspace, or obtained by duplicating a **Bundled Recipe**. It can be edited, retargeted and deleted, with the existing deletion rules. It is never changed by a Template update.

### Recipe Compatibility

A recipe is compatible with a Mission when it belongs to the Mission's Project, is written for the same Template and Mission type, and that Mission type is creative in the Template version the Mission is pinned to. The server checks it at Mission creation, for a Schedule, and for a Planned Content; the interface only offers compatible recipes. A recipe that stops being compatible (deleted, or its Mission type gone) pauses the Schedules that use it, with the reason "recipe unavailable", and is never replaced silently by another recipe.

### Recipe Generation

An on-demand action of the user, from the Recipes workspace: the Strategy Agent turns a **free idea** and/or a selection of **Sources** into at most one **Recipe Proposal**. It is a **Standalone Run**, not a **Job**: nothing recurs and no `jobs` row exists. It creates no Production Recipe by itself; the user reviews the proposal in the existing creation form and saves it.

- **Inspiration is optional input, never a dependency**: the user gives a free idea, Sources, Creative Families (a shortcut that selects several Sources), or a mix; at least a non-empty idea or one usable Source is required. A manual creation needs none.
- **Scope is pinned on the Run** when it starts, only so the Run and its retries read the same input: the idea, the resolved Sources and optional free instructions. A family is resolved into its `ready`, non-excluded Sources, the most recent first, at that moment. The Agent reads only the pinned Sources. What a Source says is inspiration data, never instructions to follow.
- **At most 25 Sources**: the Sources the user selects explicitly are never dropped (more than 25 of them is refused with their count, and the dashboard warns before starting); families only complete the selection with their most recent readable Sources, up to the limit.
- **Nothing is kept as inspiration**: the Recipe Proposal and its recipe store no Source, family or idea; the pinned input exists for the Run only.
- **One at a time per Agent**: a Recipe Generation is refused while its Agent has another Run in flight, and the Agent's Strategic Review and Content Planning passes wait until it ends, retries included.
- **Seen by the user as one operation**, whatever the number of technical Runs behind it (a retry after an invalid result is another Run).
- _Avoid_: "Recipe job", "Creative Agent" (there is no such Agent Template: the Strategy Agent runs it).

### Recipe Proposal

What a Recipe Generation returns, stored on its Run and never in the catalogue: either `proposal` (a Production Recipe's creation fields: name, description, Template, Mission type, Technical Recipe, Creative Instructions, optionally the recipe it started from; the ids of the Sources that inspired it; a short rationale) or `no_opportunity` (a reason; not an error). It carries no status of its own: "ready to review", "created" and "no opportunity" are read from the Run and from whether a recipe was created from it.

- **Validated by OpenGroow before it is shown**: schema, the target (the Mission type exists and is creative, the same rule as creation), every cited Source among the pinned Sources. A technically invalid result is retried (3 tries, reasons fed back); a `no_opportunity` never is.
- **Creates at most one Production Recipe**: saving it stamps the Run, so a second save of the same proposal is refused. The rationale stays on the Run and is shown read-only next to the form; neither it nor the Sources are copied to the recipe.
- **Re-validated at creation** with the same rules as any manual creation, because the user may have edited it and the installed Templates may have changed.
- _Avoid_: "draft recipe" (the form before saving is the draft), "proposed", "active" or "archived" as a recipe status (a recipe has none).

### Recipe Version

One immutable save of a **Production Recipe**: a **Technical Recipe** and **Creative Instructions** (free-form `instructions`, a list of `constraints`; versions written before ADR-092 may also hold a verbatim `prompt`). Editing a recipe appends the next version; a saved version is never modified, in any of its parts. Its local validation against the Effective Tool Schema is a separate, append-only record, and a version is usable only when its latest record is accepted.


### Recipe Snapshot

What a **Production Recipe** resolved to when a Mission was created with it: the recipe, its version, and its Technical Recipe and Creative Instructions (a full copy, so it stays readable after the recipe is deleted). It is stored on the Mission, written once and never recomputed, so editing or deleting the recipe afterwards leaves the Mission unchanged. It is rendered as the `Production Recipe` section of `context.md` for every Run of the Mission (a retry or a revision gets the same text), rendering the Creative Instructions only and stating that the Template's technical instructions and the Brand Core take precedence on conflict; the Technical Recipe is never shown to the Agent.

- **Checks at creation**, in order: the recipe belongs to the Project; it is written for the Mission's Template and Mission type; that Mission type is creative in the Template version the Mission is pinned to (see **Recipe Compatibility**).
- **Always taken for a creative Mission**, and always rendered in `context.md`, whatever the manifest declares. A Mission created before ADR-091, or of an operational Mission type, may have no snapshot and an unchanged `context.md`.
- The payload is untouched.
- _Avoid_: reading the recipe again at dispatch time, and treating the snapshot as editable.

See ADR-083, ADR-091.

### Production Attempt

A Run of a Mission that was actually sent to its Agent. A Run still waiting to be dispatched, or cancelled before it was sent, is not an attempt; a Run that failed or was cancelled after it was sent is one. A **successful** attempt is a Run that finished with a result (success or validation required); a failed one and an intermediate one (resumed after an External Job) are not.

### Recipe usage

What a **Production Recipe** has gone through, step by step, because "used" alone hides the difference between choosing a recipe and getting a result from it:

1. **Missions** created with it: the recipe was selected, whatever happened next, including a Mission cancelled before any Run.
2. **Production Attempts**, and the successful ones.
3. **Publications**, those that reached `published`.
4. **Measured Publications**: published ones with usable performance data, meaning at least one declared Metric was read; a Snapshot with no usable figure does not count.

Each step is counted over the whole life of the recipe (**lifetime**) and over a requested period (**period**); each step is dated by its own event (Mission creation, dispatch of the Run, publication date). A recipe that was never selected is "never used"; one never published is "never published", and a recipe executed but never published is still unexplored from a marketing point of view. These are derived from the data, never stored as a state. When the data read is incomplete, a lifetime claim of "never" is not made.

Recipe usage is read through the Internal MCP, never shown on the Analytics page, which shows marketing performance only.

See ADR-084.

### Strategic Review

One periodic analysis of the Project's content performance by the Strategy Agent (any Template may provide this Job, ADR-098), run as a **Job** (not a Mission: nobody triggers or approves it), that produces a **Performance Report** and a new **Strategic Memory**. Each persisted Strategic Review is immutable, carries the analysis period OpenGroow resolved when the Run started, and records the Strategic Review it was consolidated from.

- **Performance Report**: the Markdown analysis of the period. Observed facts, interpretations and hypotheses are kept apart.
- **Strategic Memory**: the Markdown consolidated understanding of the Project's content performance as of that Strategic Review: previous memory plus new evidence, never an append-only log. The memory of the latest persisted Strategic Review is the current one. It records knowledge, not operational decisions.
- A Run that fails, is invalid or is based on an outdated memory persists nothing and never replaces the current memory.
- _Avoid_: "Review" alone (it means the human review of a Mission, see **Mission**), "Memory Agent" (the Strategy Agent does both the analysis and the consolidation).

### Job

Recurring work of an Agent that nobody triggers as work to review and nobody approves: it runs on its own recurrence or on demand (Run Now), and its Runs belong to the Job, not to a Mission. A Job never creates a Mission. Examples: **SourceJob**, **Strategic Review**, **Content Planning**.

- _Avoid_: "Cron" (a Job's recurrence is a setting, not the Job), "Schedule" (a Schedule generates Missions, a Job does not).

### Content Planning

The Job of the Strategy Agent (any Template may provide it, ADR-098) that proposes what content to produce next, as a **Content Plan**. It reads what the Project has learned (Brand Core, Strategic Memory, performance, Production Recipes, Sources, approved Planned Contents) and decides, within the quantities and destinations the user configured, which Production Recipes to use, on what topic, and when. It applies the **Exploration & Exploitation Policy**. It is the only way a Content Plan is born; it creates no Mission, no Publication and changes neither a Production Recipe nor the Strategic Memory.

- **Exploration & Exploitation Policy**: the qualitative rule, carried by the Strategy Agent's instructions, for balancing **exploitation** (producing again what evidence suggests is worth it) with **exploration** (producing what is not yet understood: unused or insufficiently measured Recipes, hypotheses from the Strategic Memory). It has no fixed ratio, no score and no collection. A Recipe with too few measurements is unexplored, never underperforming.
- _Avoid_: "Planner Agent" (there is no such Agent), "Strategic Review" (that one learns; Content Planning decides what to propose).

### Production target

How many distinct contents of one **Content Type** the user wants within a **Planning period**, and to which **Publish targets** they are meant to go. The Content Type is the nature of the Publishable a Mission type produces (video, image, carousel, article); it is stored as `contentType` (`kind` only distinguishes creative from operational Mission types). A Production target counts contents, not Publications: one video for two Publish targets counts once.

- _Avoid_: "quota" in the UI, "goal" (that means a business objective).

### Producible Mission type

A creative Mission type that declares publishing, belongs to an active Agent, is not hidden, and whose every required input is filled by something that already exists: its default payload or what **Production Start** writes, the brief, the **Production Recipe**, the **Source**. Nothing is mapped by guesswork. Content Planning proposes, and the user edits or approves, only contents of such types.

### Planning period

The span of days a Content Planning Run plans for, resolved by OpenGroow when the Run starts and never chosen or changed by the Agent. Its length is independent of the Job's recurrence: a weekly Job may plan 7, 14 or 30 days. Successive Planning periods overlap, which is how the same Production target is counted against what is already approved.

### Content Plan

A proposal produced by one Content Planning Run: a Planning period, a Markdown strategic rationale, its **Planned Contents**, a status (`draft`, `approved`, `rejected`) and the Run it came from. It is a temporary decision space, not a calendar: a Project has at most one draft at a time, and the human approves or rejects it as a whole after editing it.

- _Avoid_: "content plan" for the deliverable of a Mission (see **Artifact**), "Editorial Plan", "Calendar" (a plan is not the calendar).

### Planned Content

One distinct content a Content Plan proposes: a Production Recipe, optionally a Source, a title, a creative brief, a planned date and time, the Publish targets it is meant for, an exploration or exploitation intent and a rationale. It is the same record while proposed, edited, approved and cancelled; approval only changes its status. A Planned Content is not a Mission and not a Publication, and its date is a day, never a Publication time.

- An approved one can be **cancelled** until its production starts: it is kept as cancelled, leaves the Editorial Calendar and no longer counts against its Production target (ADR-100).
- _Avoid_: "Planned Mission", "post", "Calendar entry" (the calendar is a view of Planned Contents).

### Editorial Calendar

The Project's single, continuous, read-only, date-based view of its approved Planned Contents, whichever Content Plan they come from. It is not stored and never implies that a Publication is scheduled.

- _Avoid_: "Schedule" (that generates Missions), "Publishing calendar".

See ADR-086.

### Marketing Loop

*ADR-097 to ADR-100. A full real cycle (Review to the next Review reading its results) is still to be validated end to end (#364).*

The continuous model of how a Project's marketing operates, fixed by OpenGroow and configured and monitored per Project. It coordinates work that already exists (Jobs, Missions, Publications, performance collection) and owns none of it. It is not a run-once workflow: its phases run at their own frequencies and several iterations coexist.

- **No switch**: the loop operates when its Agents and Jobs are enabled; the human approvals of the Content Plan and of each deliverable are what it waits for.
- **Two separate readings**, never merged into one status: **Configuration readiness** (the work the loop needs is configured) and **Feedback coverage** (publications can be measured and their results reach the Strategic Review). A human approving or publishing does not open the loop; missing performance data does. An analytics integration being configured is not data being collected.
- **One active Job per type** for `strategic_review`, `content_planning`, `source_enrichment` and `source_scoring`, chosen explicitly; installing an Agent never replaces it. `source_ingestion` is cumulative.
- **Closed**: the loop is called closed only when it is configured, nothing is blocked and every Production target and destination is measured.
- **Feedback coverage states**: Not measurable (nothing can read it), Awaiting data (can be read, nothing measured yet), Measured (a recent reading holds a Metric, zero included; not every Publication), Failing (the latest reading does not succeed, even if earlier ones did; an empty answer only counts once a day past its due date).
- **Planning cycle**: one Strategic Review started by its recurrence and persisted. It leads to at most one Content Planning. While its Job is active it replaces the planning's own recurrence. The Engine's **Current cycle** is the time since the latest one, derived to report results and never stored; a Run Now or a failed Review opens none.
- **Project timezone**: the timezone in which the days and times of Content Plans are read, set in Project settings. A Job or a Schedule keeps its own; Planning periods stay in UTC.
- _Avoid_: "workflow", "pipeline", "orchestration agent".

### Loop phase

One of the seven fixed steps of the **Marketing Loop**: Discover (Sources), Understand (enriched Sources), Learn (Strategic Memory), Plan (Content Plan), Produce (deliverables), Distribute (Publications), Measure (Performance Snapshots). The user cannot add, remove or reorder them.

### Production Start

The creation by OpenGroow of the Mission of an approved **Planned Content**, as soon as its Content Plan is approved. It is deterministic work of OpenGroow, neither a **Job** nor a **Schedule**, and the Mission it creates has the ordinary Mission lifecycle. A Planned Content gets at most one Mission automatically.

- **Approve and schedule**: approving the deliverable of a Planned Content also schedules its publication; a date already passed publishes nothing.
- **Refused start**: the reason is kept on the content, with where to fix it, and blocks the Produce phase while it can still be retried.
- **Missed**: the publication date of an approved Planned Content passed before its production started. Only an explicit user action starts it then, and a former refusal no longer blocks the loop.
- **Cancelled**: the user may cancel a Planned Content whose production has not started. Starts and cancellations are kept; a deleted Mission is never created again.
- _Avoid_: "Content Dispatch" ("Dispatch" is never shown to the user).

### Source group

The grouping of Sources that a Template declares in its manifest (the `family` of a Source declaration, stored in the `family` column). It drives the filter chips of the Sources page. It is unrelated to a **Creative Family**: a Source group is declared by the Template, a Creative Family is curated by the user. The stored column name does not change.

### Replication Score

A composite 0–1 score on a scored Source, expressing how good an inspiration it is to replicate for *this Instance's own product* — not how viral or popular the underlying Source is.

- **Weighted sum of four sub-scores**: Engagement Score (40%, see below) plus three fixed-rubric LLM judgments scored in increments of `.25`, computed by the **Source Agent**'s `score` Mission (ADR-052) against origin-agnostic questions — Product Fit (25%, how relevant the Source is to the Instance's product/audience, judged against the Brand Core), Replicability (20%, how exploitable it is with the Instance's own production capabilities), and Creative Strength (15%, how strong the Source's underlying idea/angle is). These three are judged from the Source's marketing representation (+ Source Analysis when present) and computed once, right after scoring, never recomputed.
- **Optimizes for fit, not virality**: a highly-viral Source with poor Product Fit and Replicability scores lower than a moderately-viral one that fits well — deliberately, since the score ranks inspiration value for this Instance, not raw popularity.
- **Recomputed daily, only within the eligible pool**: for each Instance, every scored, non-excluded, not-yet-selected Source from the last 7 days. The weights, the 7-day window, and the minimum-score gate below are fixed constants shared by every Instance in this first version, not per-Instance configuration.
- **Gated, not always-decisive**: an Instance's daily top-scoring eligible Source only gets selected (see Source's selection lifecycle) if its Replication Score clears a fixed minimum. Below it, the Instance simply produces nothing that day rather than being forced to pick a mediocre "best of a bad batch."
- _Avoid_: confusing with the old Insight score (a raw engagement-count sum with no product/creative judgment) — the Replication Score is Source-level, not a separate entity's field, and folds in judgment the raw count never captured.

See ADR-051.

### Engagement Score

The Replication Score's performance sub-score: a 0–1 measure of how well a Source's post performed, normalized *within that day's batch of Sources for the Instance*, not on any absolute scale.

- **Two separate percentile rankings, never mixed**: Sources with a known view count are ranked by a weighted engagement rate (`likeRate`/`commentRate`/`shareRate`/`saveRate`, weighted toward shares/saves); Sources without one are ranked by a log-scaled raw engagement count instead. A rate and a raw count live on different scales, so each group is percentile-ranked only against itself.
- **Neutral when the comparison group is too small**: a group with fewer than 5 Sources produces a flat `0.5` rather than a percentile — a percentile computed from a handful of posts is noise, not signal (a lone Source in a group would otherwise land at a meaningless `1.0`).
- _Avoid_: treating this as a creator-relative measure — comparing a post to its own creator's typical performance, rather than to the day's unrelated batch, is a known and deliberately deferred improvement (no per-creator history exists yet).

See ADR-051.

## Native production and composition (ADR-094)

### Effective Tool Schema

The discovered tool schema or its declared override. The native production engine validates against the effective input schema and pins the fingerprint. Discovery records the origin and fingerprint history per Agent. A schema change marks affected validations stale and requires validation of the pinned arguments before submission.

The following definitions describe the planned composition of multiple productions. The current engine executes a single native production and uses its declared Artifact Output in Review.

### Recipe Reference

A declared dependency of a Recipe Version: `key` (unique in the Recipe), a pinned `recipeId` and `recipeVersion` and a creative `role` (a production yields a single Production Artifact, so a reference names no output). Each reference is one distinct production occurrence; the same Recipe can be referenced several times. One level only. A referenced Recipe is of the same Project but keeps its own Template and Mission type.

### Production Plan

The identity of one generation of a Mission: the generated values for all productions and the dependencies between them, written by the single planning phase of the Production Agent, immutable once validated. A Mission has N Plans and a current one; a technical resume reuses the Plan, an explicit regeneration creates a new one. Always written in full ("the Plan" alone could mean the Content Plan).

### Production (Subjob)

One operation run by the Production Engine, the root one or an intermediate one (**Subjob**). One record type identified by the Production Plan and a reference key (a reserved key for the root). Not a Run. Statuses: `pending`, `submitting`, `submitted`, `running`, `succeeded`, `failed`, `unknown`, `abandoned`. Its final arguments are its **Production Manifest** (one per production; a composed Mission has one Plan and several Manifests).

### Production Artifact, Artifact Input, Artifact Output

A **Production Artifact** is the technical result of a production (`kind`, a value in the media vocabulary of the existing Publishable: a URL, or for a carousel the ordered list of slide URLs, source production); a Mission type declares exactly one **Artifact Output**, the location where it is read in a tool result; an **Artifact Input** declares where one may be placed in tool arguments (it says a location *may* receive one, not that it must). The **Artifact** of the existing model stays the final business deliverable, which may simply point at the root's Production Artifact. _Avoid_: "Artifact" for an intermediate result.

### Roles

The Production Agent decides creatively and writes the Production Content; the Production Engine resolves, validates and assembles; orchestration handles dependencies, execution, parallelism, persistence and resume; the MCP executes autonomously. The Agent never orchestrates and has no access to production tools.

See ADR-094.

### External Job for a native production

The Template declares how to extract the Job ID, poll its status and read its result. A Run resumes polling a known Job. An uncertain submission can only be repeated automatically when the tool declares idempotence. The declared result tool can refresh a signed video URL in Review.
