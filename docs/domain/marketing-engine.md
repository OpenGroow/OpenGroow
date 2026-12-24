# Marketing engine: Sources, Creative Families, Recipes, the Marketing Loop

Part of the OpenGroow glossary: see [GLOSSARY.md](../../GLOSSARY.md) for the vision, bounded contexts and term index.

### Source

A **Source** is one dated, machine-written record of something an Agent saw in the outside world — a social post, a search keyword, a product signal — in a form common to every kind of origin, so a single **Sources** page can list and compare records from different Agents (e.g. `social-engagement` and SEO). It replaced the social-specific Observation (ADR-051): the model is domain-agnostic, social media is only the first origin.

- **Source declaration**: for each kind of Source it can produce, an Agent Template declares — entirely in its manifest (`sources[]`, mirroring `missionTypes[]`), never in dashboard or Convex code — a **type** (unique in the Template), a `label`, a free-text `family`, an `agentsMd` instruction file (unique across the Template's Mission types and Sources) and an `analysisSchema` (JSON Schema, restricted to an allow-list of keywords the validator and the dashboard both support); an optional **Platform** (below); asynchronous enrichment is declared beside it in `externalJobsBySource`. Every Source record carries the type of the declaration that produced it (`sourceId` on the record); a record whose type the Template did not declare is rejected. Label and family come from the declaration, never from the Agent, so they stay consistent across records. _Avoid_: "Source Capability" — a separate term was considered and dropped, the declaration is enough.
- **Shared Source type** (ADR-095): a type declared by the Source Agent Template, present in every Project. Another Template writes it without declaring it, naming it in `sharedSources` with its own ingestion instructions; the Source keeps that writer. A Template's own declaration of a type comes before the shared one, but the analysis of a shared type is always the **Enrichment Agent**'s: a Source ingestion Job only writes it.
- **Platform** (ADR-077): where a Source comes from (Instagram, TikTok…), declared by its Template on the Source declaration: a name, a logo, the domains of its pages, how a post is recognised so it is ingested once, and how its thumbnail is found. Generic code never names a platform; a Source whose Template declares none has no logo, no thumbnail and is matched by its page.
- **Three layers** on every Source: common metadata (origin, dates, processing status), a common **marketing representation** (what it teaches: topics, audiences, problem, intent, reusable creative principles, a Performance Hypothesis…), and a **Source Analysis** block specific to its origin (an Instagram Reel's hook and pacing, a keyword's search volume). Content-craft fields (hook, pacing, CTA…) belong to Source Analysis, never to the common layer — they describe a piece of content, not every origin.
- **Normalized by a Source ingestion Job, against a schema OpenGroow owns**: the common schema is defined once by OpenGroow and validated on every write, with errors handed back to the writing Agent so it can correct itself. An optional `raw` (verbatim capture, 64 KB cap) may accompany it, and `runId`/`sourceJobId` provenance is set by OpenGroow from the Source ingestion Job execution in flight, never by the Agent. `sourceJobId` points to the generic `jobs` row whose type is `source_ingestion`. **Source Performance** is the opposite: never written by an Agent, always derived by OpenGroow from the collected counts, with the same rules for every origin.
- **Append-only**: a Source is always a new dated record — the same Reel seen twice, or a keyword collected weekly, yields several Sources. The one exception is a re-read: an entry with the same origin and capture time as an existing Source of the Agent (a batch read again after a failed execution) is not written twice. A natural key linking a series may come later.
- **Enrichment is optional** and belongs to the origin: only some (e.g. a Reel needing transcript and frames) have one; every shared Source type does. A Source without enrichment is `ready` as soon as it is written, provided its marketing representation is usable: an empty marketing representation is refused.
- **Pipeline status is derived, not stored**: no single field names "where a Source is." The dashboard computes a stepper (Ingestion → Ready, with Failed/Unavailable/Excluded as terminal states) from `status` and `excluded`, which already exist and would otherwise desync from a stored summary field. A Source is never produced from: no Mission is created from it (ADR-089).
- **One Source per post** (ADR-076): ingestion keeps one Source per post and Agent, and one per post across the Project for a shared Source type (ADR-095). A post is identified by `originKey` (`source_origin.ts`), which ignores tracking parameters and the variants of a post's path as its Template's Platform declares them (on Instagram, `/p/` vs `/reel/`), so the same post shared on another day is not collected twice. A post is therefore observed once: its metrics are those of its **Observed** date. The older Source stays. Sources ingested before this rule have no `originKey` and are not matched.
- **Manual Source submission** (ADR-095): a user submits the URL of a specific publication from the Sources page. OpenGroow creates a Source in `processing` and starts the **Enrichment Agent** on it. It creates no Mission and requires no engagement Agent; a duplicate publication in the Project is not added again, and a failed Source can be retried. A share link, which names no publication, is resolved by following its redirects, only between pages of the declared platforms.
- **No production from a Source** (ADR-089): Sources are inspiration only. They feed Recipe Generation, Content Planning and, later, the Strategic Review; no Job and no action turns one into a Mission. Sources scored before ADR-089 lose the fields the old routing wrote (`selectedAt`, `producedAt`, `publishedAt`, `productionMissionId`, `routing`, `routeTo`).

- **No score** (ADR-101): OpenGroow judges neither the quality nor the replication potential of a Source. Its relevance is decided when it is collected: by the discovering Agent, against the Brand Core, or by the user who adds it. A Source can be relevant for its creative interest alone.
- **Collected / Observed**: *Collected* is when OpenGroow stored the Source (`createdAt`), the default order of every list. *Observed* is when its Agent saw the post (`capturedAt`), the date its metrics are true at. Neither is the original post's publication date, which no Source holds yet.
- _Avoid_: "scored", "candidate", "to replicate"; a Source is an observation.

### Source Performance

*ADR-102.* What a Source's collected counts objectively say about the post: the counts (views, likes, comments, shares, saves) and the rates derived from them, Engagement Rate, Share Rate, Save Rate, Comment Rate and Like Rate, all over views. It is a projection of `analysis` that OpenGroow derives on every write, never a second record, and never written or computed by an Agent.

- **Missing is not zero**: a count not collected is unknown, and a rate exists only when its count and a positive view count are known.
- **Strict Engagement Rate**: (likes + comments + shares + saves) / views, only when all four are known; never over a subset, never capped.
- **Observations, not a ranking**: comparisons depend on platform, format, age, audience and what was collected. There is no composite and no global Source performance score.
- _Avoid_: confusing it with the internal performance of a Publication (Performance Snapshot) or calling a rate a score.

### Performance Hypothesis

*Target (ADR-101, not implemented).* The Enrichment's statement, in the marketing representation, of the factors that may explain how a post performed. It is a hypothesis, never a demonstrated cause, and carries no grade.

### Source Correction

*Target (ADR-101, not implemented).* A user's edit of a field of a Source's marketing representation, written in place. A later Enrichment never overwrites a corrected field; there is one version of the intelligence, without history or restore. Observed facts (metrics, URL, account, caption) are never corrected, and the Source Analysis is not editable yet.

### Source Agent

The `source` Agent Template (ADR-052): a system Agent Template present in every Project, responsible for ingesting and classifying Sources. It declares the shared social publication Source types (ADR-095) and runs the **Family Suggestion**, which proposes how to classify unclassified Sources into Creative Families (ADR-103; from its source@1.6.0 release, which declares `list_generation_sources` and `get_source`). It runs no scheduled Job: its scoring was removed by ADR-101. It never ranks or routes a Source, and its classification is only a proposal the user applies.

See ADR-052 (its routing half was removed by ADR-089, its scoring half by ADR-101), ADR-103.

### Recipe Agent

The `recipe` Agent Template (ADR-104): a system Agent Template that designs **Production Recipes**. It runs the **Recipe Generation** and nothing else: no scheduled Job, no Mission, no Publication, and it creates no recipe itself; the user saves its **Recipe Proposal**. It is optional: a Project without an active Recipe Agent cannot start a Recipe Generation, and is told to activate it. OpenGroow finds it by its Template id, not by the tools it declares. Its workspace states its role only: the method of a generation is written by OpenGroow in the Run's `run.md`.

- It designs; it does not decide what the Project should produce, which stays the **Strategy Agent**'s Content Planning.
- _Avoid_: "Creative Agent", "Strategy Agent" for a generation (the Strategy Agent no longer runs it).

See ADR-087 (amended by ADR-104), ADR-104.

### Enrichment Agent

An Agent Template that declares the `source_enrichment` Job (ADR-095): it analyses the publication of each Source waiting in `processing` and completes it. A Project has at most one active: a second activation is refused, as is a Template version that would turn an active Agent into a second one. It never ingests a Source. Its result adds to the stored Source, except the marketing fields the user corrected (**Source Correction**, ADR-101).

- **Enrichment Job**: runs daily and at once on a manual submission or a retry, one publication per Run, chaining until none is waiting, those with the fewest attempts first. A failed attempt is retried three times, then the Source is `failed` with its reason; a publication the analysis reports unavailable is `unavailable` at once.

### SourceJob

The unit of work that fills the database with a **Source**: fetch the content (an Agent's raw session report, an MCP such as a keyword provider), normalize it into the common schema, and write it — one and the same behavior whatever the origin (`engage`, SEO…). It executes an Agent, but it is **not a Mission**: a Mission is work a **human** triggers and that may be reviewed; a SourceJob ingests data and involves neither. Trackable and retryable from a dedicated Jobs page.

- **One Agent instruction file (`agentsMd`) per Source type**: _ingest_ (fetch, normalize, write the Source). A Source that needs a long analysis is written as `processing` and completed by the **Enrichment Agent** (ADR-095), not by the SourceJob that wrote it.
- **One SourceJob per Agent, batched**: a run of the job covers every Source its Agent declares and everything not yet handled, in a single Agent session — each SourceJob costs a session. Each Source keeps its own processing status inside the batch, and retry is per Source. What was handled is tracked on the job side, never on the Agent's Runs, so a Run that has nothing to do with Sources (e.g. writing an article) is never touched. One session reads at most 15 Runs; when more are waiting (a backlog after an outage), the next batch starts right after a successful one, up to 10 in a row, and the rest waits for the next scheduled run. A failed batch is never restarted on its own.
- **Scheduled, never triggered by a Mission's end**: a SourceJob runs on a recurrence the user sets per Agent from the Jobs page — a mechanism separate from a **Schedule**, which only ever creates Missions — or when a long-running external job finishes (resumption). A Mission knows nothing about Sources: an Agent whose Missions leave raw material behind (e.g. `engage`'s session report) describes in the Source's own instructions where to find it, and OpenGroow hands the job the Agent's Runs since the previous job so it can read what it needs. What to poll for a polled origin (e.g. seed keywords) comes from the Agent's own configuration.
- _Avoid_: confusing with **External Job**, which is launched by an **Agent** during a Mission's Run. Both may poll an external MCP and resume work; what differs is who owns them and what triggers them, not where the work executes (hence not "internal job").

### Observation

Retired term: the social-specific record of a post an Agent liked or commented on during an `engage` Run. It was replaced by the **Source** (ADR-051), which any origin can produce; the `observations` table (its rows purged by migration, its declaration kept only until that has run everywhere), its harvest at Run end, its `enrich_observations` Mission (deleted by migration) and its Observations pages no longer exist. Say **Source**, and **SourceJob** for the work that fills it. The scoring, selection and production behavior once documented here is gone (ADR-089, ADR-101).

- _Avoid_: using it for new work; and calling a Source an Insight, a Learning, or a Metric — a Source is unprocessed evidence, not a conclusion drawn from it.

See ADR-051.

### Creative Family

The creative mechanic that several of an Instance's Sources share (e.g. "fake_sms", "mini_story", "letter_reveal"). Its `description` states that mechanic. A Creative Family is a list the **user curates**: nothing creates it or assigns a Source to it without the user's approval, so a new Source arrives unclassified, and a Source need never be classified. A **Family Suggestion** can propose families and assignments; only the user applies them (ADR-103).

- **Per Instance, not predefined globally**: there is no shared, cross-Instance taxonomy. What counts as a "format" differs between Instances/brands.
- **At most one family per Source**: the single reference `creativeFamilyId` on the Source. Families created before ADR-082, and the Sources assigned to them, are kept as they are.
- **Descriptive**: membership depends on no performance and no score.
- **Merged or deleted by the user**, from the Creative Library selection. Merging moves the Sources into the family kept and archives the others; deleting removes the family and leaves its Sources unclassified. No Source is ever deleted with its family.
- **A group of Sources, nothing more**: it owns no Production Recipe and carries no performance of our own productions. What it shows is the **external popularity** of its Sources (what others published), never the **internal performance** of contents produced with a Recipe. It can be picked as a shortcut to select several Sources as inspiration for a Recipe Generation.
- _Avoid_: letting an LLM create or fill families by itself (the earlier behaviour produced many near-duplicates); an Agent only proposes, in a Classification Proposal, and using it for the Template-declared grouping, which is a **Source group**.

See ADR-051, ADR-082, ADR-103.

### Family Suggestion

An on-demand action of the user, from the Unclassified Sources page: the **Source Agent** reads a batch of unclassified Sources and the Instance's active Creative Families, and returns one **Classification Proposal**. It is a **Standalone Run**, not a **Job**: nothing recurs. It creates no family and classifies no Source by itself (ADR-103).

- **The batch is pinned on the Run**: the Sources the user selected, or by default the unclassified, `ready`, non-excluded Sources. A Source the user has never reviewed in a suggestion comes first, newest first, then the ones reviewed longest ago. At most 50 Sources: a selection of more than 50 is refused with its count, counted before anything is filtered out; then the selected Sources that are not eligible (still processing, excluded, already classified) are left out, their number shown before the start.
- **Classified by creative mechanic**: a repeatable content structure, narrative device, visual composition or presentation technique that can be reproduced across different subjects, audiences and platforms; never the subject, the emotion or the platform themselves. It holds for every content type (video, carousel, image, article).
- **The Agent sees each existing family by its name and description only**, never its Sources.
- **Run by the Source Agent**, not the Strategy Agent: classification concerns Sources, not strategy. **One at a time per Agent**, like every Standalone Run (ADR-087): it waits for the Source Agent's Runs only, so it never blocks a Recipe Generation nor postpones the Strategy Agent's Jobs. A Source Agent whose Template predates source@1.6.0 cannot run it.
- _Avoid_: "classification job", "auto-classification".

### Classification Proposal

What a Family Suggestion returns, stored on its Run: assignments of Sources to existing active families, and new families (a name, a description of the mechanic, at least two Sources). A Source may be left without a proposal. OpenGroow refuses a result that cites a Source outside the batch, cites a Source twice, cites a family that is not active, proposes a new family with fewer than two Sources, or proposes a name whose slug matches an active family or another new family of the same proposal; the Agent then tries again.

- **Reviewed by the user**, on its own page, grouped by family, every Source checked. The user unchecks a Source to leave it unclassified, moves it to another family (an existing one or another new one of the proposal), edits, refuses, or redirects a new family to an existing one. A new family the user keeps may end up with a single Source; one left with none is not created.
- **Applied once**: applying creates the kept families and classifies the checked Sources, nothing else. What became invalid since the Run (a Source classified, excluded or no longer `ready` meanwhile, a family no longer active) is skipped and counted. A name the user typed may not match an active family or another kept new family. A proposal with nothing to apply is closed with "Mark as reviewed". Either way the proposal is consumed and every Source of its batch counts as reviewed, so the next suggestion starts with others.
- **One waiting per Instance**: the proposal of the latest Family Suggestion that completed with a real proposal. A new suggestion replaces the one not applied only once it completes with a real proposal: while it runs, if it fails, or if it finds no suggestion, the previous proposal stays waiting and can still be applied, however many suggestions completed since. A replaced or consumed proposal never becomes the waiting one again. Sources of a replaced proposal do not count as reviewed.
- **A newer "no suggestion" is reviewed on its own**: shown beside the waiting proposal, it is closed with its own "Mark as reviewed". Only its batch counts as reviewed; the waiting proposal is left as it was.

### Production Recipe

A reusable method for producing content with one Mission type, equal to a **Technical Recipe** plus **Creative Instructions** (ADR-092): a first-class, per-Project entity with a name and a description, written for **one Mission type of one installed Template** (the Template id plus the Mission type, so two Templates exposing a Mission type of the same name stay distinguishable). It depends on no **Creative Family** and keeps no reference to a Source: whatever inspired it (an idea, Sources, a family) only helped to write it. Several recipes can target the same Mission type; a recipe for another type is a separate recipe. Its content lives in its **Recipe Versions**. The Technical Recipe is not an entity of its own: it is a part of a Recipe Version. A recipe has no status: it is never archived, it is deleted for good, in one transaction, with its versions and the proposals of a draft Content Plan that use it, after a confirmation that gives their number. Approved Planned Contents are cycle history and are kept (ADR-108): one not started yet holds only the recipe id, no snapshot, so it can no longer be produced; Production Start refuses it with the reason and it becomes an **Unmet target** of its cycle (the confirmation gives their number too). Missions already created with it, running ones included, keep their Recipe Snapshot and run, retry and resume from it; their Publications stay attributed to it. Started, cancelled, rejected and past contents stay as history, showing the recipe as deleted.

- **Validated on creation** against the installed manifest (the staged version counts): the Mission type exists and is **creative** (see **Recipe Compatibility**).
- **Mandatory for a creative Mission**: a Mission of a creative Mission type is created with a recipe, never without one (ADR-091). A Mission of an operational Mission type has none.
- **Never selected by the server or the interface**: the recipe is chosen explicitly at Mission creation. Nothing is preselected and nothing fills in a missing one.
- **Bundled or Custom**: it is either provided by a Template (**Bundled Recipe**) or obtained by the user from another recipe (**Custom Recipe**); both share the same data and versioning.
- **Managed in one place**: creating, generating, reviewing, editing and deleting recipes all happen in the Project's Recipes workspace, never from a Creative Family.
- **Always targeted**: a recipe has a **Recipe target**, required at creation and compatible with an installed Template; it is what decides Recipe Compatibility. It does not depend on an Agent instance: with no compatible Agent it stays, unusable.
- **Per Project**: every read and write is checked against the Instance; another Project can neither see nor use it.
- _Avoid_: a "draft" recipe (the draft is the form before saving), putting a recipe's creative text in an Agent Template, and saying a recipe "belongs to" a Creative Family (it did before ADR-088).

### Recipe target

The Template id and the Mission type a **Production Recipe** is written for: the technical contract it depends on. It is set when the recipe is created and can be changed only for a **Custom Recipe**. It ties the recipe to a Template, not to an Agent: with no compatible Agent the recipe stays, and cannot be used. _Avoid_: "Production target" (the quantity of contents Content Planning aims for) and "Publish target" (a destination of publication); the three are different.

### Bundled Recipe

A **Production Recipe** provided by an Agent Template for one of its creative Mission types, and provisioned into every Project that installs the Template. Its identity is the Project, the Template, the Mission type and the id the Template gives it, which stays stable across Template versions. It is usable as is, but read-only for the user: it cannot be edited or retargeted. It can be deleted (ADR-105). It is **duplicated** into a **Custom Recipe** to be changed. When a new Template version changes its content, it gets a new Recipe Version, only if the content changed; Missions already created keep their Recipe Snapshot.

- **Provisioned, never created at Mission creation**: provisioning is idempotent and runs when the Template is installed or updated and when an Agent is activated. Creating a Mission only checks and never creates a recipe.
- **Deleted by the user, not provisioned again**: deleting it follows the deletion of any recipe and leaves a deletion mark on the Project. Provisioning skips a recipe with a mark, whatever the Agent or the Template version; a recipe new to the Template is provisioned as usual. A Default Schedule naming a deleted Bundled Recipe is created paused, "recipe unavailable" (ADR-105).
- **Removed from a Template version**: it becomes a Custom Recipe, with its identity, versions, snapshots and references kept, and nothing else changes for it. The Template update shows it. A Custom Recipe is never overwritten by a Template: if a removed Bundled Recipe comes back in a later version, a new Bundled Recipe is provisioned beside the Custom one.
- **Outlives its Agent**: it belongs to the Project, not to an Agent. Deleting an Agent deletes no recipe, Bundled or Custom; they keep their target and cannot be used to create a Mission until a compatible Agent exists again. Installing the Template again finds them (same identity) and provisioning reuses them, never duplicates them; one the user deleted stays deleted.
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

A **Production Recipe** obtained by duplicating a recipe or by adapting one with a **Recipe Generation**, or a former Bundled Recipe its Template removed. There is no creation by hand (ADR-104). It can be edited, renamed, retargeted and deleted, with the existing deletion rules. Its name and description belong to the recipe, not to a version: renaming it or changing its description writes no Recipe Version. It is never changed by a Template update.

### Recipe Compatibility

A recipe is compatible with a Mission when it belongs to the Mission's Project, is written for the same Template and Mission type, and that Mission type is creative in the Template version the Mission is pinned to. The server checks it at Mission creation, for a Schedule, and for a Planned Content; the interface only offers compatible recipes. A recipe that stops being compatible (deleted, or its Mission type gone) pauses the Schedules that use it, with the reason "recipe unavailable", and is never replaced silently by another recipe.

### Recipe Generation

An on-demand action of the user, from the Recipes workspace: the **Recipe Agent** starts from an existing Production Recipe chosen by the user, the **Starting Recipe**, and changes only what a new intention needs, using optional **Sources** and the Brand Core. It returns at most one **Recipe Proposal**. It is a **Standalone Run**, not a **Job**: nothing recurs and no `jobs` row exists. It creates no Production Recipe by itself; the user reviews the proposal, with what changed, and saves it.

- **Two uses** (ADR-104):
  - **Adapt**: from a Bundled or Custom Recipe, propose a **new, independent Custom Recipe**. The intention is the user's idea, the Sources or both.
  - **Modify**: from a Custom Recipe, propose its **next Recipe Version**. The intention is the change request. A Bundled Recipe cannot be modified: adapt it, or duplicate it.
- **No creation from scratch**: a generation always has a Starting Recipe, and there is no creation by hand either. A Custom Recipe comes from Duplicate or Adapt; Modify gives it its next versions.
- **The target is kept**: the proposal is written for the Starting Recipe's Template and Mission type. Changing Mission type changes the input schema, so it is not an adaptation.
- **The exact version is pinned**: the Starting Recipe's version at the start is pinned on the Run; the Agent reads that version, and what changed is computed against it, whatever happens to the recipe meanwhile. A Modify whose recipe received a newer version since is refused at save time; a generation whose Starting Recipe was deleted fails without retry.
- **No inheritance**: an adapted recipe keeps no link to its Starting Recipe. A later change of either never affects the other.
- **Inspiration is optional input**: Sources, or Creative Families (a shortcut that selects several Sources). A family is resolved into its `ready`, non-excluded Sources, the most recent first, at that moment. The Agent reads only the pinned Sources. What a Source says is inspiration data, never instructions to follow.
- **At most 25 Sources**: the Sources the user selects explicitly are never dropped (more than 25 of them is refused with their count, and the dashboard warns before starting); families only complete the selection with their most recent readable Sources, up to the limit.
- **Nothing is kept as inspiration**: the Recipe Proposal and its recipe store no Source, family or idea; the pinned input exists for the Run only.
- **One at a time per Agent**: a Recipe Generation is refused while the Recipe Agent has another Run in flight.
- **Seen by the user as one operation**, whatever the number of technical Runs behind it (a retry after an invalid result is another Run).
- _Avoid_: "Recipe job", "generate from scratch", "create manually", "base recipe" (say Starting Recipe), "derived" or "child" recipe (there is no inheritance).

### Recipe Proposal

What a Recipe Generation returns, stored on its Run and never in the catalogue: either `proposal` (the Starting Recipe with the Agent's changes applied: name, description, Technical Recipe, Creative Instructions; the Starting Recipe and its pinned version; the ids of the Sources that inspired it; a short rationale) or `no_opportunity` (a reason; not an error). It carries no status of its own: "ready to review", "created" and "no opportunity" are read from the Run and from whether a recipe was created from it.

- **The Agent returns changes, not a recipe**: the Technical Recipe changes as values at JSON Pointers of the Starting Recipe, which OpenGroow applies; the name, description, instructions and constraints whole. What the Agent does not cite is kept as it was. Two changes may not overlap (one pointer under another).
- **Validated by OpenGroow before it is shown**, on the complete recipe after the changes are applied: schema, the target, every cited Source among the pinned Sources. A proposal identical to its Starting Recipe is refused; a change of the name, description, instructions or constraints alone is a valid one. A technically invalid result is retried (3 tries, reasons fed back); a `no_opportunity` never is.
- **Reviewed with what changed**: OpenGroow computes the difference between the pinned version and the form as the user edits it, shown in plain words (labels from the input schema), the raw JSON Pointers in an advanced section.
- **Creates at most one recipe or version**: saving it stamps the Run, so a second save of the same proposal is refused. The rationale stays on the Run and is shown read-only; neither it nor the Sources are copied to the recipe.
- **Re-validated at save** with the same rules as any manual save, because the user may have edited it and the installed Templates may have changed.
- _Avoid_: "draft recipe" (the form before saving is the draft), "proposed", "active" or "archived" as a recipe status (a recipe has none).

### Recipe Version

One immutable save of a **Production Recipe**: a **Technical Recipe** and **Creative Instructions** (free-form `instructions`, a list of `constraints`; versions written before ADR-092 may also hold a verbatim `prompt`). Editing a recipe appends the next version; a saved version is never modified, in any of its parts. A version carries no validation verdict and any version can be selected (ADR-110): a Custom Recipe is checked against the Effective Tool Schema when it is saved, and the fixed values of any Recipe are checked when a Run is dispatched, before its Agent works.


### Recipe Snapshot

What a **Production Recipe** resolved to when a Mission was created with it: the recipe, its version, and its Technical Recipe and Creative Instructions (a full copy, so it stays readable after the recipe is deleted). It is stored on the Mission, written once and never recomputed, so editing or deleting the recipe afterwards leaves the Mission unchanged. It keeps the recipe's name at Mission creation as history; a later rename changes neither the Snapshot nor the attribution, which follows the recipe id and version. Views of a recipe that still exists show its current name. It is rendered as the `Production Recipe` section of `context.md` for every Run of the Mission (a retry or a revision gets the same text), rendering the Creative Instructions only and stating that the Template's technical instructions and the Brand Core take precedence on conflict; the Technical Recipe is never shown to the Agent.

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

One analysis of the Project's content performance by the Strategy Agent (any Template may provide this Job, ADR-098), run as a **Job** (not a Mission: nobody triggers or approves it), that produces a **Performance Report** and a new **Strategic Memory**. It runs during the preparation of a **Strategic Cycle**, or alone on demand, which updates the Strategic Memory and prepares nothing. Each persisted Strategic Review is immutable, keeps the Cycle Report OpenGroow gave it when the Run started, and records the Strategic Review it was consolidated from (ADR-108).

- **Cycle Report**: what OpenGroow computes from the Project's Strategic Cycles for one Review, as they stand when its Run starts: the cycles it **evaluates**, the cycles it compares them with, and recent cycles given only as **provisional** context. Cancelled cycles are never in it, and neither is a Publication outside a cycle. When it holds no cycle with a Publication it says **"No cycle data yet"**; when cycles exist but none is mature it says **"No mature cycle yet"** (day-7 provisional observations may exist: the Review may cite them in its report, marked provisional, and never consolidates them into the Strategic Memory as durable knowledge before the cycle is mature).
- **Evaluation and re-evaluation** (ADR-109): a cycle is evaluated once it is mature, including a cycle with no usable result or no Publication, judged on its execution, and evaluated again whenever its data changed (a Late publication, a reading that turns `missed`) and its data digest differs from its latest evaluation's. OpenGroow keeps on the cycle, as technical metadata, when it may deserve an evaluation and the list of its evaluations (Review, digest, instant); findings are never duplicated. At most 5 cycles are evaluated per Review, first evaluations before re-evaluations, oldest first; the others wait for the next Review, none is lost. Comparison cycles are the up to 3 earlier mature cycles of the same Configuration series among the Project's latest 36 cycles.
- **Accepted V1 limit**: a decision to `drop` carries no reason, so OpenGroow cannot check that a performance-based drop does not rest on provisional data; the Strategy prompts enforce it and it is validated functionally with the real Strategy Agent.
- **Cycle findings**: the conclusions of a Review about one evaluated cycle, required for each. A cycle shows those of its latest evaluation, with links to the earlier ones.

- **Performance Report**: the Markdown analysis of the evaluated cycles. Observed facts, interpretations and hypotheses are kept apart.
- **Strategic Memory**: the Markdown consolidated understanding of the Project's content performance as of that Strategic Review: previous memory plus new evidence, never an append-only log. The memory of the latest persisted Strategic Review is the current one. It records knowledge, not operational decisions.
- A Run that fails, is invalid or is based on an outdated memory persists nothing and never replaces the current memory.
- _Avoid_: "Review" alone (it means the human review of a Mission, see **Mission**), "Memory Agent" (the Strategy Agent does both the analysis and the consolidation).

### Job

Recurring work of an Agent that nobody triggers as work to review and nobody approves: it runs on its own recurrence or on demand (Run Now), except Strategic Review and Content Planning, which have no recurrence and run for a **Strategic Cycle**; its Runs belong to the Job, not to a Mission. A Job never creates a Mission. Examples: **SourceJob**, **Strategic Review**, **Content Planning**.

- _Avoid_: "Cron" (a Job's recurrence is a setting, not the Job), "Schedule" (a Schedule generates Missions, a Job does not).

### Content Planning

The Job of the Strategy Agent (any Template may provide it, ADR-098) that proposes the content of the next **Strategic Cycle**, as a **Content Plan**; it runs only within the preparation of a cycle. It reads what the Project has learned (Brand Core, Strategic Memory, performance, Production Recipes, Sources, approved Planned Contents) and decides, within the quantities and destinations the user configured, which Production Recipes to use, on what topic, and when. It applies the **Exploration & Exploitation Policy**. It is the only way a Content Plan is born; it creates no Mission, no Publication and changes neither a Production Recipe nor the Strategic Memory.

- **Exploration & Exploitation Policy**: the qualitative rule, carried by the Strategy Agent's instructions, for balancing **exploitation** (producing again what evidence suggests is worth it) with **exploration** (producing what is not yet understood: unused or insufficiently measured Recipes, hypotheses from the Strategic Memory). It is expressed through the kinds of **Strategic decisions**: `explore` against `maintain` and `adapt`. It has no fixed ratio, no score and no collection. A Recipe with too few measurements is unexplored, never underperforming.
- _Avoid_: "Planner Agent" (there is no such Agent), "Strategic Review" (that one learns; Content Planning decides what to propose).

### Strategic decision

One choice a Content Plan makes for its cycle, stated clearly enough to be assessed later: what the Strategy Agent wants to achieve and why. Its kind is **maintain** (keep what an earlier decision did), **adapt** (change it in light of what was learnt), **explore** (try something new to learn) or **drop** (stop an earlier decision, saying why). It may follow one or several earlier decisions. Every Planned Content carries out exactly one; a drop has none. A new plan takes a position on every decision of the latest approved plan of a cycle that was not cancelled; a decision already dropped is not carried again.

- Plan decisions say what was decided; **Decision assessments** say what was observed; the **Strategic Memory** says what was learnt durably. None of them stands in for another.
- _Avoid_: "intent" (retired), "Adapt" alone where it could mean the Recipe Generation's Adapt (say "an adapt decision").

### Decision assessment

A Strategic Review's verdict on one decision of a cycle it evaluates, with the data it rests on: **supported** (mature results agree with what the decision aimed at, never proof of cause), **contradicted**, **inconclusive** (too little mature evidence, or mixed) or **not executed** (its contents were not published or not measured enough to judge the strategy; imposed by OpenGroow, with its own justification, when nothing of the decision was published). A decision badly executed is never judged a bad strategy, and provisional results never give a supported or contradicted verdict.

### User note

An optional note a user leaves when rejecting or regenerating a draft Content Plan, or cancelling a Strategic Cycle. It is kept where it was written and given to the next Content Planning concerned; it never becomes a rule of the Strategic Memory by itself.

### Production target

How many distinct contents of one **Content Type** the user wants within one **Strategic Cycle**, and to which **Publish targets** they are meant to go. The Content Type is the nature of the Publishable a Mission type produces (video, image, carousel, article); it is stored as `contentType` (`kind` only distinguishes creative from operational Mission types). A Production target counts contents, not Publications: one video for two Publish targets counts once.

- _Avoid_: "quota" in the UI, "goal" (that means a business objective).

### Producible Mission type

A creative Mission type that declares publishing, belongs to an active Agent, is not hidden, and whose every required input is filled by something that already exists: its default payload or what **Production Start** writes, the brief, the **Production Recipe**, the **Source**. Nothing is mapped by guesswork. Content Planning proposes, and the user edits or approves, only contents of such types.

### Strategic Cycle

One iteration of a Project's marketing strategy: the preparation of a Content Plan, its human approval, its execution over a fixed number of days, and the measurement and evaluation of what it produced. It is Project-level work of OpenGroow, neither a **Job** nor an Agent, and it exists from the start of its preparation.

- **Status**: `preparing` (Strategic Review, Content Planning or a draft awaiting approval), `scheduled` (approved, waiting for the current cycle to end), `active` (its execution period is running), `closed` (its period ended; its Publications are still measured), `cancelled` (interrupted by the user; terminal). A Project has at most one `active` cycle and at most one next iteration, `preparing` or `scheduled`.
- **Cycle duration**: the number of days of its execution period, also the span its Content Plan plans for.
- **Cycle day**: the day of the execution period (1 to the duration) on which a Planned Content is planned; it becomes a date when the cycle's start is known.
- **Configuration snapshot**: the cycle duration, Observation period, Production targets and timezone frozen on the cycle; changing the Project's configuration never changes an existing cycle.
- **Attribution**: a Publication belongs to the cycle of the Planned Content its Mission was started for, whenever it is measured. A Mission created by hand or by a Schedule belongs to no cycle.
- **Maturity** is not a status: it is read from the Mature observations of the cycle's Publications.
- **Configuration series**: the cycles sharing one cycle duration and one Observation period. Raw volumes compare only at equal duration, performance only at equal observation age; cycles of different series are compared only through normalised figures, with the difference stated.
- **Cancelled**: a cancelled cycle stops its remaining production and publications, keeps what was produced, published and measured, and is left out of comparisons and of the Strategic Review.
- _Avoid_: "Planning cycle" (retired with ADR-099), "Planning period" (the cycle duration replaces it), "Marketing Cycle", "iteration" alone, "sprint".

### Observation period

The age of a Publication, the same for every Publication of a cycle, at which its reading counts as its **Mature observation**. A reading taken later is not the observation at that age, and a missing reading is never zero.

- **Mature observation**: the first successful reading of a Publication taken within a short tolerance after the Observation period. Otherwise the observation is **unsupported** when nothing could take that measure (no adapter on the channel, a metric or an age its adapter cannot read), **missed** when the measure was supported but no successful reading came in time, and **unavailable** when the post or its data can no longer be reached.
- **Provisional observation**: the reading at 7 days under the same rule, an early signal comparable between cycles but never mixed with mature observations. With a 7-day Observation period it is the mature one.
- **Maturity** (every expected observation reached a final state), **Measurement coverage** (the share of published Publications with a mature observation; not the loop's Feedback coverage) and **comparability** are three separate readings of a cycle: a mature cycle may have partial coverage, and a cycle with no Publication has no performance data, not full coverage.

### Late publication

A Publication of a Strategic Cycle published after the end of its execution period, always by an explicit human action. It stays attributed to its cycle and keeps its planned publication time beside the actual one.

### Unmet target

Under [ADR-112](../adr/112-skipping-a-mission.md), a skipped Mission leaves its Planned Content as an Unmet target with a distinct reason. The approved plan retains the target and no replacement is scheduled automatically.

A Planned Content of an approved plan that was never published within its cycle: not produced, a deliverable never approved, or cancelled with its cycle. It is shown in the cycle's execution results and is never carried over to another cycle.

### Content Plan

A proposal produced by one Content Planning Run for the preparation of one **Strategic Cycle**: a Markdown strategic rationale, its **Planned Contents**, a status (`draft`, `approved`, `rejected`, `cancelled`) and the Run it came from. It is a temporary decision space, not a calendar: a cycle has at most one current draft, and the human approves or rejects it as a whole after editing it. Approving it is what starts its cycle; once approved it is never changed, and a substantial change means cancelling the cycle.

- _Avoid_: "content plan" for the deliverable of a Mission (see **Artifact**), "Editorial Plan", "Calendar" (a plan is not the calendar).

### Planned Content

One distinct content a Content Plan proposes: a Production Recipe, optionally a Source, a title, a creative brief, a cycle day and time, the Publish targets it is meant for, the **Strategic decision** it carries out and a rationale. It is the same record while proposed, edited, approved and cancelled; approval only changes its status. A Planned Content is not a Mission and not a Publication, and its date is a day, never a Publication time.

- It is planned on a **Cycle day** at a local time; approval turns these into its planned publication time, which never changes.
- An approved one is never cancelled on its own: it is cancelled only with its Strategic Cycle, and stays in the Editorial Calendar otherwise.
- _Avoid_: "Planned Mission", "post", "Calendar entry" (the calendar is a view of Planned Contents).

### Feasibility Check

Whether one **Planned Content**, with its brief, can be produced, as judged by the service that would produce it, by doing its production planning before the user sees the draft (ADR-111). It is a prediction, not a guarantee. Only a Mission type that declares it is checked; Manual and scheduled Missions never are.

- A checked content holds the service's summary and what production reuses. A refused one is replaced once by the Strategy Agent, then left out of the plan with its reason.
- A check that cannot run leaves the content **unchecked**: it stays in the plan.
- A new title or brief is checked again; if refused, the previous version comes back.
- _Avoid_: "Producible" (that is about a Mission type, see **Producible Mission type**).

See the [PRD](../prd/planned-content-feasibility.md).

### Editorial Calendar

The Project's single, continuous, read-only, date-based view of its approved Planned Contents, whichever Content Plan they come from. It is not stored and never implies that a Publication is scheduled.

- _Avoid_: "Schedule" (that generates Missions), "Publishing calendar".

See ADR-086.

### Marketing Loop

*ADR-097 to ADR-100, phases amended by ADR-106, cycles by ADR-108.*

The continuous model of how a Project's marketing operates, fixed by OpenGroow and configured and monitored per Project. It coordinates work that already exists (Jobs, Missions, Publications, performance collection) and owns none of it. It is not a run-once workflow: its phases run at their own frequencies and several iterations coexist.

- **No switch**: the loop operates when its Agents and Jobs are enabled; the human approvals of the Content Plan and of each deliverable are what it waits for.
- **Two separate readings**, never merged into one status: **Configuration readiness** (the work the loop needs is configured) and **Feedback coverage** (publications can be measured and their results reach the Strategic Review). A human approving or publishing does not open the loop; missing performance data does. An analytics integration being configured is not data being collected.
- **Operational indicators** (volumes counted on the Marketing Loop page) cover a rolling window, labelled "Last 30 days" (ADR-109); they are never compared with the per-cycle Production targets, the progress of the current cycle is specific to the cycle, and Feedback coverage has no window at all. `list_production_recipes` keeps free windows: it tells how often a recipe is used, not how well it performed, which is judged per cycle.
- **One active Job per type** for `strategic_review`, `content_planning` and `source_enrichment`, chosen explicitly; installing an Agent never replaces it. `source_ingestion` is cumulative.
- **Closed**: the loop is called closed only when it is configured, nothing is blocked and every Production target and destination is measured.
- **Feedback coverage states**: Not measurable (nothing can read it), Awaiting data (can be read, nothing measured yet), Measured (the latest reading tried holds a Metric, zero included; not every Publication; no time window, and unrelated to the Observation period), always shown with the date of that latest attempt, Failing (the latest reading does not succeed, even if earlier ones did; an empty answer never counts, the service answered; a post the service no longer knows, deleted there, does not count).
- **Strategic Cycle**: the unit in which the loop is planned, executed, measured and learnt from (see **Strategic Cycle**). The former **Planning cycle**, inferred from a scheduled Strategic Review (ADR-099), is retired.
- **Project timezone**: the timezone in which the cycle days, times and boundaries of Strategic Cycles are read, set in Project settings. A Job or a Schedule keeps its own.
- _Avoid_: "workflow", "pipeline", "orchestration agent".

### Loop phase

One of the six fixed steps of the **Marketing Loop**, in this order: Discover (Sources: ingestion and Enrichment), Plan (Content Plan), Create (Missions and their deliverables, up to the Approved output), Publish (Publications), Measure (Performance Snapshots), Learn (Strategic Review and Strategic Memory). Plan to Learn form the cycle, Learn closing it on Plan through the Strategic Memory; Discover stands outside the cycle and brings external knowledge to Plan as Sources. The user cannot add, remove or reorder them.

- **Brand Core is not a phase**: it is the context every phase reads, drawn at the centre of the loop.
- **No phase gates another**: each phase's actions keep only their own prerequisites; the order explains the marketing, it does not sequence execution.
- _Avoid_: Understand, Produce, Distribute (retired by ADR-106); "stage" or "step" for a Loop phase.

### Production Start

The creation by OpenGroow of the Mission of an approved **Planned Content**, as soon as its Content Plan is approved. It is deterministic work of OpenGroow, neither a **Job** nor a **Schedule**, and the Mission it creates has the ordinary Mission lifecycle. A Planned Content gets at most one Mission automatically.

- **Strategic context**: the production Agent of a Mission started from a Planned Content reads, beside its Production Recipe and Mission Brief, why it produces it: the cycle, the Strategic decision it carries out (kind, statement, rationale) and the Planned Content's rationale; never the whole plan or the cycle history.
- **Approve and schedule**: approving the deliverable of a Planned Content also schedules its publication; a date already passed publishes nothing.
- **Refused start**: the reason is kept on the content, with where to fix it, and blocks the Create phase while it can still be retried.
- **Missed**: the publication date of an approved Planned Content passed before its production started. Only an explicit user action starts it then, and a former refusal no longer blocks the loop.
- **Cancelled**: a Planned Content is cancelled only with its Strategic Cycle. A Mission of a cycle is never deleted; stopping it leaves its content an **Unmet target**. Starts and cancellations are kept.
- _Avoid_: "Content Dispatch" ("Dispatch" is never shown to the user).

### Source group

The grouping of Sources that a Template declares in its manifest (the `family` of a Source declaration, stored in the `family` column). It drives the filter chips of the Sources page. It is unrelated to a **Creative Family**: a Source group is declared by the Template, a Creative Family is curated by the user. The stored column name does not change.

### Replication Score

Retired term (ADR-101): the composite 0–1 score that ranked a Source as an inspiration to replicate, from an Engagement Score and three LLM rubric judgments (Product Fit, Replicability, Creative Strength). It selected the post to produce before ADR-089 and ordered lists afterwards. No score replaces it: say **Source Performance** for what was observed, and the Enrichment's text and **Performance Hypothesis** for what was understood.

### Engagement Score

Retired term (ADR-101): the percentile-ranked engagement sub-score of the Replication Score. Say **Engagement Rate** (a **Source Performance** rate), which is not ranked and not normalized against other Sources.

## Native production and composition (ADR-094)

### Effective Tool Schema

The discovered tool schema or its declared override. It is read at install and at Template update, stored per Agent without expiry, with its origin and fingerprint history; a Run that meets no refusal makes no discovery call. A schema change by itself blocks and pauses nothing (ADR-110).

- **Checks**: a Custom Recipe on save; the fixed values of a Recipe before the Agent runs, whatever created the Mission; the complete final arguments before any submission. The Run records the fingerprint of the schema its arguments were checked against.
- **One re-read per Run**: a refusal that may come from the schema (local or from the service) reads it again, stores it and evaluates again, with the Schema Overrides applied. Technical, authentication and quota errors do not. A Recipe is never declared incompatible on a copy that may be stale; when the schema cannot be read, the Run fails because the production service is unavailable.
- **Incompatibility**: fixed values refused by a freshly read schema fail the Run and pause the active Schedules that use that Recipe, with the reason. The user resumes them.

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
