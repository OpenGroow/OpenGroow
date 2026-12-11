# PRD — Onboarding and the operational Marketing Loop

**Status:** Reviewed (functional and architectural review closed 2026-12-11); the Vision illustration awaits a visual prototype. Decisions: ADR-097 as amended by ADR-106. Terms: `GLOSSARY.md`, `docs/domain/marketing-engine.md`. The derived current cycle, `analysisDays` and the planning recurrence are replaced by Strategic Cycles (PRD `strategic-cycles`, ADR-108).

## Goal

A new user understands what OpenGroow is and how its parts fit together in under three minutes, then lands on an Overview that shows the same Marketing Loop with the real state of their Project and the next action of each phase.

One model, three presentations:

| Presentation | Question it answers | Where |
| --- | --- | --- |
| Onboarding | Why OpenGroow exists, how it works | `/welcome`, full screen, outside any Project |
| Overview | What I can do next | `projects/[projectId]/overview` |
| The Engine | How the loop is configured, covered and running | `projects/[projectId]/marketing-loop` |

## Principles

- One canonical Marketing Loop: six Loop phases, Discover → Plan → Create → Publish → Measure → Learn, around the Brand Core (ADR-106). One definition in `packages/protocol`, separate presentation components.
- No new orchestrator, no Marketing Cycle entity, no phase or loop state stored. Everything the Overview shows is derived on read from existing queries.
- No phase gates another. An action keeps only its own prerequisites: a Mission without a Content Plan, a plan without performance history, a Strategic Review before a full cycle.
- Reuse existing validations and readings (`loop_phases.get`, Configuration readiness, Feedback coverage); the Overview duplicates no business rule.
- Capabilities are derived from Job types, Mission types and configuration, never from a Template id or an Agent name.
- Strict glossary: **Project**, never "workspace" (a Workspace is the OpenClaw file space); **Brand Core**; **Loop phase**.
- Out of scope: telemetry and success metrics instrumentation, resuming onboarding progress, a generic preferences system, a guided tour of each page.

## 1. User journey

1. **Vision** (onboarding screen 1): what OpenGroow is.
2. **Marketing Loop** (onboarding screen 2): the six phases and their concepts.
3. **Open your project**: the Overview of a real Project.

The onboarding is two screens, no closing screen. It works with no Project, no Agent, no Recipe, no Source and no integration, and it starts no Mission, Job, Run or LLM call. Its examples are **Marketing Mocks**, marked "Example data".

## 2. Screen 1 — Vision

- Eyebrow: THE CREATIVE AGENCY OF TOMORROW. Headline: Meet your AI marketing team. Description: OpenGroow is an open, modular marketing system that brings together specialized AI agents to research your market, plan your strategy, create content and learn from real-world results.
- **Illustration**: the vision and the value, not how it works (that is screen 2). Direction to explore: a real marketing work environment (creations, research, a plan, results, Agents collaborating), with interchangeable elements suggesting modularity. It never draws a fixed set of Agents, an architecture, a pipeline or a workflow (no ring of Strategy / Source / Recipe / Video / Image / SEO Agents, no Brand → capabilities → outputs diagram) and does not repeat the loop. **Not settled**: a throwaway visual prototype comes before the design is fixed.
- **Five pillars**, descriptions always visible: Modular (link to GroowHub), Specialized, Repeatable, Adaptive, Human-led.
- **Open by design** block with a "View on GitHub" link. GroowHub is linked once, in Modular. External links open in a new tab.
- Actions: **Discover how it works** (primary), **Skip introduction**.

## 3. Screen 2 — The Marketing Loop

- Eyebrow: THE MARKETING LOOP. Headline: A continuous cycle to grow your brand. Description: From market insights to strategic learning, OpenGroow connects every step of your marketing.
- Desktop: the loop on the left (six phase nodes, Brand Core at the centre, the Learn → Plan arrow through the Strategic Memory), the selected phase on the right. Every node is clickable. Header and navigation do not move.
- Each phase shows: label and number, headline, description, **capability**, a workflow illustration, "In practice", key concepts.

| Phase | Headline | Capability | Key concepts |
| --- | --- | --- | --- |
| Discover | Find what works before creating. | Research & Enrichment | Source, Enrichment |
| Plan | Turn insights into a content strategy. | Content Planning | Brand Core, Content Plan |
| Create | Transform your ideas into approved content. | Creative Production | Agent, Production Recipe, Mission, Mission Brief |
| Publish | Get your content in front of your audience. | Publishing | Publisher, Publication |
| Measure | Understand what actually performs. | Analytics | Analytics, Attribution |
| Learn | Make every cycle smarter. | Strategic Review | Strategic Review, Strategic Memory, Exploration, Exploitation |

Copy rules, checked against the glossary:

- A capability may be illustrated by a concrete Agent ("for example, a video agent"), never as a required Template.
- Discover: "your agents collect and enrich sources", not "your Source Agent". No Source score.
- Plan: "your next content plan", not "weekly" (the Planning period is configurable). Human approval of the plan is shown.
- Create: a Production Recipe is reusable, a Mission is one execution, the content produced is not the recipe. Create ends on the **Approved output**: the illustration shows the human approving the deliverable. Missions can be created without a Content Plan.
- Publish: starts from the Approved output. "Distribute your approved content through connected Publishers." A Publisher is an integration, not an Agent. Never "schedule" (a Schedule generates Missions).
- Measure: figures are a Marketing Mock marked "Example data"; not every Publication is attributed to a recipe (Unattributed Publication).
- Learn: "your learnings feed your next content plans" (the Learn → Plan arrow). The arrow carries both the Strategic Memory every planning reads and the start of a planning after a scheduled Review (ADR-099, unchanged); the onboarding says only the first, The Engine shows the second.

Navigation: Back, Continue, click on a node; on Learn, Continue becomes **Open your project**. Skip introduction is available on both screens.

Concepts left to their own pages: Job, Schedule, Technical Recipe, Production Content, MCP server, Agent Template manifest, production contracts, Recipe Generation, attribution details.

## 4. Onboarding persistence and trigger

- Table `userPreferences`, one row per user identity: `onboarding: { outcome: "completed" | "skipped", at }`. No row is "not started". No progress, no `in_progress`, no localStorage.
- First authenticated landing with no `onboarding` value redirects to `/welcome`, even before any Project exists.
- Open your project writes `completed`; Skip introduction writes `skipped`. The target is the last opened Project, or Project creation when there is none.
- **Replay** writes nothing. Two entry points, none in the sidebar: **How it works** in the Overview header opens `/welcome?from=<projectId>` and returns to that Project if the user can still open it, otherwise to the Project list; a link on the Project list opens `/welcome` and returns to the list.
- Existing accounts with no outcome see it once after deployment; no compatibility path.
- Animations are short and respect `prefers-reduced-motion`.
- **Responsive**: below `md`, screen 2 shows the six phases as a row of chips above the panel, still identifiable, clickable and keyboard-accessible, labels not shrunk below body size; Back and Continue stay at the bottom. Screen 1 stacks illustration, pillars and open-source block.

## 5. Overview — the operational loop

Top to bottom: header with **How it works**, the Project setup checklist (§6), the six phase cards, then the existing Overview sections and metrics, unchanged. No Quick Actions section, no new Performance block, no generic marketing metric (Metrics are declared by Analytics Adapters).

Each card: phase icon and colour (shared look, `loop-phase-presentation.ts`), one line of real state, one primary action that opens the relevant place directly, not The Engine by default (Review plan opens the draft Content Plan). Cards stay light and do not restate The Engine. A card reads the phase's existing `LoopPhaseView` (`readiness`, `activity`, `waiting`, `blockers`); no new term, status or model change. The Engine judges whether the loop is configured and covered, and keeps its "Incomplete configuration" warning; the Overview accompanies daily use and presents the same view differently:

| Overview presentation | From `LoopPhaseView` | Look |
| --- | --- | --- |
| Not set up | no operation of the phase configured | neutral, with a set-up action |
| Running | `activity: "running"` | activity indicator |
| Blocked / Failed | `blockers` not empty (a failure, a refused start) | warning, with the action that fixes it |
| Configured | otherwise | normal, no systematic green badge |

An unconfigured capability is not a problem and blocks nothing.

Actions reuse existing behaviour exactly: Build plan and Run strategic review call the chosen Job's existing Run Now; Create mission opens the existing dialog of the Missions page (URL parameter). Prerequisites, errors, runs in flight and concurrent-start prevention are those of the existing mutation; a disabled action shows the reason that rule gives. After an action, the card shows the system's real state, with no new business state.

| Phase | State | Action |
| --- | --- | --- |
| Discover | No Agent declares a Source type | Explore agents |
| Discover | No Source | Add source |
| Discover | Sources exist | View sources |
| Plan | No `content_planning` Job chosen | Set up content planning |
| Plan | No draft, no approved plan for the coming period | Build plan |
| Plan | Content Planning Run in flight | View progress |
| Plan | Draft Content Plan | Review plan |
| Plan | Approved plan | View plan (Editorial Calendar linked) |
| Create | No active Agent with a creative Mission type | Explore agents |
| Create | Creative Mission type with no compatible Production Recipe | Open recipes |
| Create | No Mission | Create mission |
| Create | Missions running | View missions |
| Create | Deliverables `to_validate` | Review content |
| Publish | No Publisher | Connect publisher |
| Publish | Publications exist or are due | View publications |
| Measure | No Analytics Adapter | Connect analytics |
| Measure | Performance Snapshots exist | View performance |
| Learn | No `strategic_review` Job chosen | Set up strategic review |
| Learn | A Strategic Review exists | View strategic memory |
| Learn | Job chosen, no Review yet | Run strategic review |

These states come from `loop_phases.get` and the existing queries of each page; §10 lists the ones still to confirm.

## 6. Project setup checklist

- Two items: **Define your Brand Core** (done when at least one Brand Core field is non-empty: a first configuration, not a quality judgement), **Set up your first Agent** (done when an Agent is active). No scoring or completeness rule is added.
- Recipes, Sources, Publishers and Analytics are guided from the Create, Discover, Publish and Measure cards, not from the checklist: OpenGroow can be used for research or strategy alone.
- Optional, dismissible per Project, gone once both items are done.

## 7. Architecture

- `packages/protocol/src/marketing-loop.ts`: six phase ids in order, labels, Job type → phase map (`source_ingestion` and `source_enrichment` → `discover`). The rename touches code and tests only: no table stores a phase.
- The Engine: ring, panels, `loop_phase_*` views and tests renamed and reordered; Discover gathers the former Understand.
- Onboarding: static editorial content in the dashboard, no CMS, no dependency on installed Agents or integrations.
- Overview: cards read existing queries; a new query is allowed only to gather existing readings for one screen, never to restate a rule.

## 8. Acceptance criteria

Onboarding
- [ ] First authenticated landing without an outcome opens `/welcome`, with or without a Project.
- [ ] Vision shows the five pillars, the open-source block, GroowHub in Modular, and no fixed set of Agents.
- [ ] The six phases are reachable directly; Brand Core is at the centre; the Learn → Plan arrow is drawn.
- [ ] Capabilities are named by function, never by a required Template.
- [ ] Example figures are marked "Example data"; nothing real runs.
- [ ] Skip and completion are persisted; replay writes nothing and returns to its Project.
- [ ] Works with no Project and nothing configured; respects reduced motion.

Overview
- [ ] Six phase cards with a real state and one direct action each.
- [ ] Actions open existing pages, dialogs or actions; no business rule is duplicated.
- [ ] No Quick Actions section; existing metrics stay reachable.
- [ ] The checklist has two items (Brand Core, first active Agent), is dismissible per Project and disappears when done.
- [ ] Unconfigured capabilities are neutral, never errors.
- [ ] No phase blocks another; nothing about the loop is stored.

The Engine
- [ ] Shows the six phases of ADR-106 from the same protocol definition.

## 9. Delivery

Four separate pieces of work, each on its own branch from `main`, never mixed with other work in progress:

| # | Scope | Depends on |
| --- | --- | --- |
| 1 | Marketing Loop refactoring: six phases (ADR-106): protocol, Convex views, The Engine, tests | — |
| 2 | Product Onboarding: `/welcome`, Vision (after the prototype, §10), Marketing Loop screen, `userPreferences`, skip and replay | 1 |
| 3 | Operational Overview: phase cards, presentation, contextual actions | 1 |
| 4 | Project setup checklist | — |

Animations and visual finish belong to 2 and 3. Telemetry is out of scope.

## 10. Vision illustration prototype

First step of piece 2, outside the repository: two or three genuinely different visual directions, not variants of one diagram, showing OpenGroow's value without explaining its architecture. Pillars, the GroowHub link in Modular and the open-source block are kept. The Vision screen is validated visually before its final implementation; the Marketing Loop screen and persistence go ahead meanwhile.
