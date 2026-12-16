# Glossary — OpenGroow Domain Model

This file documents the Ubiquitous Language and the domain model of OpenGroow following Domain-Driven Design principles.

It is the entry point: vision, contexts, a term index and the aggregates. Detailed definitions live in `docs/domain/` (one file per domain, loaded only when needed). It is authoritative for the terminology used in the code, ADRs, tickets, and team conversations. In case of conflict between this file and another document, this file prevails.

---

## Domain Vision

OpenGroow is a graphical, standardized layer on top of OpenClaw. It gives developers a declarative contract (Agent Template manifest, `requirements`, effects) to plug external MCP servers into the Mission/Review lifecycle without hand-coding against OpenClaw's limited skills system, and it lets any user — technical or not — create, configure, and supervise the resulting autonomous AI agents: schedule coordinated tasks, track each Mission's progress and logs, and review its output (`to_validate`, approve/reject/publish, pause).

Marketing is the first domain built on this model (agents producing articles, content plans, competitive analyses…), but the model itself is domain-agnostic — a monitoring/watch agent or any other kind follows the same Agent/Mission/Review lifecycle. The product built on it is marketing-centred: the onboarding, the Overview and The Engine present the Marketing Loop, and a Project that does no marketing simply has phases that are not configured. The execution infrastructure is fully abstracted away: the user only ever sees Projects, Agents, and Missions — never VMs, workers, or brokers.

---

## Bounded Contexts

The domain is split into three contexts with distinct responsibilities.

```
┌──────────────────────────────┐   ┌──────────────────────────────┐
│   PROJECT SPACE              │   │   MISSION EXECUTION          │
│                              │   │                              │
│  Project                     │──▶│  Mission                     │
│  ProjectAgent                │   │  Run                         │
│  AgentTemplate               │   │  Artifact                    │
│  Brand Core                  │   │  RunResult                   │
└──────────────────────────────┘   └──────────────────────────────┘
                                              │
                                              ▼  (Anti-Corruption Layer)
                              ┌──────────────────────────────┐
                              │   RUNTIME INFRASTRUCTURE     │
                              │                              │
                              │  Instance                    │
                              │  Command                     │
                              │  Event                       │
                              │  ConnectTicket                │
                              └──────────────────────────────┘
```

> The **Runtime Infrastructure** context must never pollute the business language. UI code and business Convex mutations speak of Projects, Agents, and Missions — not instances, commands, or WS events.

---

## Term index

Canonical terms to use in code, PRs, tickets, and conversations. Do not use synonyms not listed here.

Definitions are in `docs/domain/`. Read the file of the domain you work on; do not load them all.

| Term | Summary | File |
| --- | --- | --- |
| **Project** | Business environment of a brand or business context. Also defines: Do not confuse, Persistence. | [docs/domain/project-and-agents.md](docs/domain/project-and-agents.md) |
| **Agent** | AI entity configured within a Project, capable of executing Missions of a given type. Also defines: Activation, Reconfiguration, Frozen config vs reconfigurable config, Config Completeness, Instagram account, Visual Description. | [docs/domain/project-and-agents.md](docs/domain/project-and-agents.md) |
| **Provider** | AI model route configured for a Project's Instance — either a linked OAuth subscription (e.g. | [docs/domain/project-and-agents.md](docs/domain/project-and-agents.md) |
| **Hub** | A repository that distributes Agent Templates and machine-side tools, with a fixed layout: Also defines: `groowhub`, `private-groowhub`, `tools/`. | [docs/domain/templates.md](docs/domain/templates.md) |
| **Deployment** | The product is the same code in self-host and in the hosted offer. Also defines: Two-backend principle, One dashboard, Self-host authentication. | [docs/domain/templates.md](docs/domain/templates.md) |
| **Agent Template** | Reusable blueprint defining the capabilities, available MCP tools, and instructions of an Agent type. Also defines: Trust level, Official, Mission-type contracts are explicit, No Convex code per Mission type., Hidden Mission types. | [docs/domain/templates.md](docs/domain/templates.md) |
| **Content Type** | The nature of the content a Mission type produces (video, image, carousel, article), read from its `publish` declaration; not the format or the layout. Also defines: Mission type kind (`creative`/`operational`), Bundled Recipes declaration, outdated Template version. | [docs/domain/templates.md](docs/domain/templates.md) |
| **Presentation image** | The single image that represents an Agent Template or a Bundled Recipe, shipped in the Template's package; not a thumbnail (Sources) nor an icon (Integrations). | [docs/domain/templates.md](docs/domain/templates.md) |
| **Tool** | A program on the user's own machine (the paired Node host), called by an Agent through exec on that Node (e.g. | [docs/domain/templates.md](docs/domain/templates.md) |
| **Mission** | User intention: Also defines: Mission statuses, Context injected at execution time, Waiting for device, Available device, Execution device, Deletion. | [docs/domain/missions.md](docs/domain/missions.md) |
| **Mission Brief** | What the user wants one Mission to produce; the *what*, kept apart from the recipe's reusable *how*. A first-class field of a Mission and of a Schedule (ADR-092); the Mission Payload is not the Brief. | [docs/domain/missions.md](docs/domain/missions.md) |
| **Mission Payload** | The technical inputs handed to a Mission; carries the Brief but is not the Brief. | [docs/domain/missions.md](docs/domain/missions.md) |
| **Schedule** | Recurrence rule that automatically generates Missions at a defined cadence, without user intervention. | [docs/domain/missions.md](docs/domain/missions.md) |
| **Run** | Attempt to execute a Mission by an Agent. Also defines: Mission/Run relationship, Run statuses. | [docs/domain/missions.md](docs/domain/missions.md) |
| **Standalone Run** | A Run of neither a Mission nor a Job: one execution of an Agent started by a user action, with its inputs pinned on the Run. | [docs/domain/missions.md](docs/domain/missions.md) |
| **Blocker** | A human-action condition declared by an Agent Template that can stop one of its Missions outside OpenGroow's own review flow. | [docs/domain/missions.md](docs/domain/missions.md) |
| **RunResult** | Terminal value produced by a Run upon completion. | [docs/domain/missions.md](docs/domain/missions.md) |
| **Intermediate Result** | Non-terminal value produced by OpenGroow upon completion of an intermediate External Job. | [docs/domain/missions.md](docs/domain/missions.md) |
| **External Job** | Long-running asynchronous work launched by an Agent in an external service during a Run. | [docs/domain/missions.md](docs/domain/missions.md) |
| **Trace** | Read-only view of what an Agent did during one Run, derived from its session transcript and never stored. Also defines: Trace Event, Tool Call, Tool Call status, Observed duration, External Job handoff. | [docs/domain/missions.md](docs/domain/missions.md) |
| **Artifact** | Business deliverable produced by a Run, viewable by the user. Also defines: Engagement Session. | [docs/domain/missions.md](docs/domain/missions.md) |
| **Marketing Mock** | Illustrative, fictional demonstration of a product behavior intended to make | [docs/domain/missions.md](docs/domain/missions.md) |
| **Brand Core** | Persistent business knowledge, curated by the human, attached to a Project, read by all Agents of the Project to contextualize their work. Also defines: Written by the human, static, Do not confuse, Composition at execution time. | [docs/domain/missions.md](docs/domain/missions.md) |
| **Source** | A Source is one dated, machine-written record of something an Agent saw in the outside world — a social post, a search keyword, a product signal —… Also defines: Source declaration, Platform, Three layers, Append-only, Enrichment is optional, Pipeline status is derived, not stored, No score, Collected / Observed. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Manual Source submission** | A user adds a specific publication by its URL from the Sources page; it waits in `processing` for the Enrichment Agent. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Source Agent** | The system Agent Template responsible for ingesting and classifying Sources: it declares the shared social publication Source types and runs the Family Suggestion; it runs no scheduled Job (scoring removed, ADR-101). | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Recipe Agent** | The system Agent Template that designs Production Recipes: it runs the Recipe Generation and nothing else; optional, it runs no scheduled Job. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Source Performance** | The counts collected on a Source and the rates derived from them over views, kept by OpenGroow; observations, never a score; missing is not zero. Also defines: Engagement Rate, Share Rate, Save Rate. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Performance Hypothesis** | The Enrichment's hypothesis of what may explain a post's observed performance; never a demonstrated cause, never a grade. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Source Correction** | A user's in-place edit of a Source's marketing representation, never overwritten by a later Enrichment. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Enrichment Agent** | The Agent that analyses the publication of a Source waiting in `processing` and completes it; at most one per Project. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **SourceJob** | The unit of work that fills the database with a Source: Also defines: One SourceJob per Agent, batched. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Observation** | Retired term: | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Creative Family** | The creative mechanic that several of an Instance's Sources share, curated by the user; a group of Sources whose external popularity it shows, owning no Recipe and no internal performance; nothing creates or assigns it without the user's approval. Also defines: Source group. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Family Suggestion** | An on-demand action from the Unclassified Sources page: the Source Agent reads a batch of unclassified Sources and the active Creative Families and returns one Classification Proposal, as a Standalone Run. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Classification Proposal** | What a Family Suggestion returns, stored on its Run: assignments to existing families and new families; nothing changes until the user applies it, once. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Production Recipe** | A Technical Recipe plus Creative Instructions: a reusable way to produce content, a named, per-Project identity written for one Mission type of one Template, whose content is versioned. Also defines: Recipe Version. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Recipe target** | The Template id and Mission type a Production Recipe is written for; not the Production target (quantity) nor a Publish target (destination). | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Bundled Recipe** | A Production Recipe provided by an Agent Template for a creative Mission type and provisioned into each Project; usable and duplicable, never edited; once deleted, never provisioned again in that Project. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Technical Recipe** | The native argument tree on a Recipe Version. Fixed values pass through unchanged. Each generate marker requests a value at its JSON Pointer. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Creative Instructions** | The instructions and constraints of a Recipe Version: guidance on how to write the Production Content, never validated. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Production Content** | The values the Production Agent writes for the generate markers, keyed by JSON Pointer. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Production Manifest** | The final native tool arguments, including the declared idempotency key, persisted on the Run before submission. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Custom Recipe** | A Production Recipe duplicated or adapted by the user from another recipe, never written by hand; editable and deletable; never changed by a Template. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Recipe Compatibility** | A recipe fits a Mission when it is of its Project, Template and Mission type, and that type is creative in the pinned Template version. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Recipe Snapshot** | What a Production Recipe resolved to when a Mission was created with it (recipe, version, Technical Recipe and Creative Instructions), stored once on the Mission; the Creative Instructions are rendered as the `Production Recipe` section of every Run's `context.md`. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Recipe Generation** | An on-demand action from the Recipes workspace: the Recipe Agent adapts an existing Production Recipe, or modifies a Custom Recipe, to an intention, Sources and the Brand, and returns at most one Recipe Proposal, as a Standalone Run. Also defines: Adapt, Modify, Starting Recipe. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Recipe Proposal** | What a Recipe Generation returns, stored on its Run: the Starting Recipe with the Agent's changes applied, with the Sources and rationale behind it, or "no opportunity"; the user reviews it, with what changed, before saving. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Production Attempt** | A Run of a Mission that was actually sent to its Agent; a successful attempt is one that finished with a result. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Effective Tool Schema** | The discovered tool schema or its declared override, stored without expiry. Recipes and final arguments are checked against it; a Recipe carries no validation verdict (ADR-110). | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Recipe Reference** | *Target (ADR-094, not implemented).* A declared dependency of a Recipe Version on another Recipe version, whose Production Artifact fills a parameter at an Artifact Input. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Production Plan** | *Target (ADR-094, not implemented).* The identity of one generation of a Mission: the generated values for every production and their dependencies, immutable once validated; not the Content Plan. Also defines: Production, Subjob. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Production Artifact** | The result at the declared Artifact Output. For video its URL supplies the Publishable used in Review. Artifact Inputs for composition belong to the roadmap. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Recipe usage** | What a Production Recipe has gone through: Missions created, Production Attempts, Publications, measured Publications, over its lifetime and over a period; derived, never a stored state. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Strategic Review** | One analysis of the Project's content performance by the Strategy Agent, run as a Job while a Strategic Cycle is prepared or alone: a Performance Report, Cycle findings and a new Strategic Memory, immutable once persisted. Also defines: Performance Report, Strategic Memory, Cycle Report, Cycle findings, No cycle data yet, No mature cycle yet. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Job** | Recurring work of an Agent that nobody triggers as work to review and nobody approves; its Runs belong to the Job, and it never creates a Mission. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Content Planning** | The Strategy Agent's Job that proposes the content of the next Strategic Cycle, as a Content Plan, applying the Exploration & Exploitation Policy. Also defines: Exploration & Exploitation Policy. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Production target** | How many distinct contents of one Content Type the user wants within one Strategic Cycle, and for which Publish targets. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Strategic decision** | One choice of a Content Plan for its cycle: maintain, adapt, explore or drop, possibly following earlier decisions; every Planned Content carries out one. Avoid: intent. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Decision assessment** | A Strategic Review's verdict on one decision of an evaluated cycle: supported, contradicted, inconclusive or not executed, with its evidence. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **User note** | An optional note left on rejecting or regenerating a draft, or cancelling a cycle, given to the next Content Planning; never a memory rule by itself. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Producible Mission type** | A creative, publishing Mission type of an active Agent whose every required input is filled by something that already exists; the only kind Content Planning plans. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Strategic Cycle** | One iteration of the Project's marketing strategy: preparation of a Content Plan, human approval, execution over a fixed number of days, then measurement and evaluation; persisted from its preparation. Also defines: Cycle duration, Cycle day, Configuration snapshot, Configuration series. Avoid: Planning cycle, Planning period. |
| **Observation period** | The Publication age at which a reading counts as its Mature observation; a missing reading is never zero. Also defines: Mature observation, Provisional observation, Maturity, Measurement coverage. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Late publication** | A Publication of a Strategic Cycle published after its execution period, by explicit human action; still attributed to its cycle. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Unmet target** | A Planned Content of an approved plan never published within its cycle; never carried over. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Content Plan** | A proposal from one Content Planning Run for one Strategic Cycle, approved or rejected as a whole by the human; its approval starts the cycle, and it never changes once approved. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Planned Content** | One distinct content a Content Plan proposes (Recipe, brief, cycle day and time, Publish targets, the Strategic decision it carries out); neither a Mission nor a Publication. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Feasibility Check** | Whether one Planned Content, with its Brief, can be produced, as judged by the service that would produce it; a prediction, not a guarantee. Avoid: Producible (that is about a Mission type). | [docs/prd/planned-content-feasibility.md](docs/prd/planned-content-feasibility.md) |
| **Editorial Calendar** | The Project's single read-only date-based view of its approved Planned Contents. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Marketing Loop** | The Project-level model, fixed by OpenGroow, that orders marketing work in six **Loop phases** around the Project's Brand Core and coordinates existing Jobs, Missions and Publications. Shown three ways: the onboarding explains it, the Overview acts on it, **The Engine** configures and monitors it. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Loop phase** | One of Discover, Plan, Create, Publish, Measure, Learn (ADR-106). | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Production Start** | The creation by OpenGroow of the Mission of an approved Planned Content, as soon as its Content Plan is approved. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Replication Score** | Retired (ADR-101): the composite score that ranked a Source to replicate; no score replaces it. | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Engagement Score** | Retired (ADR-101): say Engagement Rate (Source Performance). | [docs/domain/marketing-engine.md](docs/domain/marketing-engine.md) |
| **Publisher** | A Project-level integration (adapter plus per-Project config) that publishes approved deliverables to an external service; a Project has several, at most one per adapter. | [docs/domain/publishing.md](docs/domain/publishing.md) |
| **Publish target** | A channel of one of the Project's Publishers (internal generated key, always `<platform>:<handle>`, for example `instagram:love_youmake`) chosen per Mission or Schedule in `payload.publishTargets`; Templates do not declare it. | [docs/domain/publishing.md](docs/domain/publishing.md) |
| **Publishable** | A deliverable in the unified publishing format, of a closed kind, carrying references only. | [docs/domain/publishing.md](docs/domain/publishing.md) |
| **Publication** | The tracked outcome of one Publishable sent to one Publish target. | [docs/domain/publishing.md](docs/domain/publishing.md) |
| **Analytics Adapter** | The Project-level integration that reads how a Publication performed, from the service that published it or from another one. | [docs/domain/publishing.md](docs/domain/publishing.md) |
| **Performance Snapshot** | A dated reading of the metrics of one Publication, taken by one Analytics Adapter. | [docs/domain/publishing.md](docs/domain/publishing.md) |
| **Approved output** | The result of a Mission that the human approved and that a Publication sends; not necessarily the Mission's latest result. | [docs/domain/publishing.md](docs/domain/publishing.md) |
| **Attributed Publication** | A Publication whose Mission carries a Recipe Snapshot, so it counts in its recipe's performance, once. | [docs/domain/publishing.md](docs/domain/publishing.md) |
| **Unattributed Publication** | A Publication with no Recipe Snapshot, historical or of an operational Mission: in the general analytics, in no recipe aggregate. | [docs/domain/publishing.md](docs/domain/publishing.md) |
| **Metric** | One measured figure of a post, declared by its Analytics Adapter (key, label, type, format, direction); there is no list of metrics owned by OpenGroow. | [docs/domain/publishing.md](docs/domain/publishing.md) |
| **Counter** | A Metric that is a cumulative total that only grows (views, clicks); the page shows its variation since the previous Snapshot. | [docs/domain/publishing.md](docs/domain/publishing.md) |
| **Level** | A Metric that is a value that moves (a position, a rate), possibly derived from other metrics; the page shows its trend. | [docs/domain/publishing.md](docs/domain/publishing.md) |
| **Internal MCP** | The MCP server OpenGroow serves from Convex, read-only in V1, reached with an Agent token that only works during one of its Runs. Also defines: Agent token. | [docs/domain/internal-mcp.md](docs/domain/internal-mcp.md) |
| **Android Plugin** | Local extension co-installed on the Mac host of the OpenClaw Instance. Also defines: App profiles. | [docs/domain/android.md](docs/domain/android.md) |
| **Workspace** | File space local to the OpenClaw Instance where the Agent reads its instructions (AGENTS.md) and Mission contexts. Also defines: Workspace kind. | [docs/domain/runtime.md](docs/domain/runtime.md) |
| **Per-mission instructions** | Mission-type-specific workflow and tools, stored as a separate .md file in the Agent Template directory. | [docs/domain/runtime.md](docs/domain/runtime.md) |
| **Instance** | Execution environment that runs the Agents of a Project. | [docs/domain/runtime.md](docs/domain/runtime.md) |
| **Official OpenClaw Plugin** | An OpenClaw plugin published by the OpenClaw project itself (Codex, WhatsApp, Xiaomi, Groq) that an operator chooses to offer on an Instance. | [docs/domain/runtime.md](docs/domain/runtime.md) |
| **Command** | Order sent from Convex to an OpenClaw Instance via the Broker (e.g. | [docs/domain/runtime.md](docs/domain/runtime.md) |
| **Event** | Signal emitted by an OpenClaw Instance to Convex via the Broker. | [docs/domain/runtime.md](docs/domain/runtime.md) |
| **ConnectTicket** | Ephemeral ticket allowing a local (dev) OpenClaw process to be associated with a Project via openclaw-connect. | [docs/domain/runtime.md](docs/domain/runtime.md) |
| **Node** | Local OpenClaw execution process (host running openclaw-connect) awaiting or holding approval to serve a Project's Instance. | [docs/domain/runtime.md](docs/domain/runtime.md) |
| **Node Identity** | Persistent credential (key/signature) a Node holds to authenticate itself to the Broker on behalf of an Instance, established once the… | [docs/domain/runtime.md](docs/domain/runtime.md) |

## Aggregates and Roots

| Aggregate    | Root       | Contains                  |
| ------------ | ---------- | ------------------------- |
| **Project**  | `Project`  | ProjectAgents, Missions, Brand Core |
| **Mission**  | `Mission`  | Runs                      |
| **Instance** | `Instance` | Commands (via instanceId) |

Aggregates are traversed through their root. Never modify a Run without going through its Mission; never send a Command without going through its Instance.

---

## What the user never sees

Internal terms that must not appear in the UI nor in user-facing messages:

- Instance, VM, Worker, Broker, WebSocket
- Command, Event, Dispatch, Queue
- `needs_human_review` (→ "To validate"), `instanceId`, `sessionKey`
- OpenClaw, MCP (except in advanced configuration context)
