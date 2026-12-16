# PRD — Strategic Cycles and The Engine as control plane

**Status:** Reviewed (architectural grilling closed 2026-12-11, Strategy Agent contract included); implementation plan validated. Decision: ADR-108 (supersedes ADR-099; amends ADR-085, ADR-086, ADR-100). Amends the PRD `onboarding-and-marketing-loop` ("no Marketing Cycle entity") and replaces the derived "current cycle" of the PRD `marketing-loop-v1`. ADR-106 phases unchanged. Terms: `GLOSSARY.md`, `docs/domain/marketing-engine.md`.

## Goal

Give the Marketing Loop a persisted unit of strategic execution and evaluation, the **Strategic Cycle**, so that successive strategies can be executed, measured at comparable ages and compared; and make The Engine the single place where the loop is operated.

The refactor simplifies: the Strategic Cycle replaces the inferred Planning cycle (ADR-099), the Planning period, the recurrences of Strategic Review and Content Planning and the rolling `analysisDays`. No new abstraction where an existing mechanism meets the invariant. Nothing is in production: no migration, no compatibility code; development Projects are reconfigured by hand.

History, analytics and comparison of cycles are part of V1: the feature is not done without them.

## Principles

- The Strategic Cycle is deterministic OpenGroow backend logic: no Agent, no Job, no LLM orchestrator. It reuses Jobs, Runs, Production Start, Missions, Publications, readings and the Strategic Review.
- Human approval of a Content Plan engages a cycle and fixes its boundaries. No automatic approval.
- One unit for planning, execution, performance and learning. Attribution follows durable records (Planned Content → Mission → Publication → readings), never timestamps.
- Missing is never zero. Immature is never presented as mature. Observations of different ages are never compared, normalised or not.
- The Engine holds the operational entry points; Content Plans, Jobs, Missions, Agents, Sources, Recipes, Publishers, Schedules and Editorial Calendar keep their own detail, consultation and diagnosis. The Engine is not a page of every feature.
- No pause, reset or restart of a cycle. Cancellation is the only business interruption. Retry and Stop of a Run stay in its detail.
- Schedules and manual Missions stay independent and outside cycles; The Engine shows the distinction.

## 1. Strategic configuration (Project level)

- **Cycle duration**: 7, 14 or 30 days; default 7. It is the horizon of the cycle's Content Plan; there is no Planning period.
- **Observation period**: 7, 14 or 30 days; default 30.
- **Production targets**: quantities **per Strategic Cycle** (contents of one Content Type, for given Publish targets). Overlap counting is removed.
- Stored with the Project's Marketing Loop settings (`marketingLoops`), edited in The Engine. The Project timezone is reused; timestamps are UTC; cycle days are local calendar days (a DST change never shortens or lengthens a day count).
- Changing it never touches a `scheduled`, `active`, `closed` or `cancelled` cycle and starts no work. It warns that comparisons across configurations are qualified and, for the duration, that production frequency changes because targets are per cycle.
- **Configuration snapshot** (duration, observation period, Production targets, timezone): taken when the `preparing` cycle is created and again at each Regenerate. A Content Planning Run pins the snapshot it plans with and its draft records it. A draft whose snapshot differs from the Project's current configuration is **stale** and refused at approval until regenerated; this covers a change made while the Run was in flight.

## 2. Strategic Cycle

One entity, `strategicCycles`, persisted from the start of its preparation.

| Status | Meaning |
| --- | --- |
| `preparing` | The next iteration is being prepared: Strategic Review, Content Planning, a draft awaiting approval, a failure or a blocker. Never cancelled: it waits. |
| `scheduled` | Approved while another cycle is active; starts exactly when that one ends. Its production may already run. |
| `active` | Its execution period is running. |
| `closed` | Its execution period ended normally. Measurement continues. |
| `cancelled` | Interrupted by the user. Terminal, irreversible. |

Invariants: at most one `active` cycle and at most one next iteration (`preparing` or `scheduled`) per Project; at most one current draft per cycle; exactly one approved Content Plan once approved; a Content Plan belongs to one cycle. Maturity, coverage, comparability and evaluation are derived, never a status.

Each cycle has a per-Project `number` (Cycle #4), its identifier in the UI and in Agent contexts. Timestamps: `approvedAt`, `startedAt`, `expectedEndAt`, `endedAt`, `cancelledAt`; the cycle also records whether its preparation planned without a review.

### Boundaries

- No active cycle (first cycle, or the previous one closed or cancelled): `startedAt` = next local midnight after approval.
- An active cycle exists: `scheduled`, `startedAt` = its `expectedEndAt`.
- `expectedEndAt` = `startedAt` + duration in local days. Every non-cancelled cycle gets its whole duration; a gap after a late approval is accepted.

### Planned contents and production

- Content Planning writes a **cycle day** (1..N) and a local time per Planned Content, never a date. Approval resolves them into the **planned publication time**, immutable.
- Production Start creates the Missions at approval, also for a `scheduled` cycle, and writes an immutable, indexed `strategicCycleId` on each.

### Preparation and renewal

1. A `preparing` cycle is created at `expectedEndAt − 2 days` of the active cycle, or at once by **Prepare next cycle** when no next iteration exists (also the first cycle: "Generate your first content plan" on the Overview calls the same operation).
2. Strategic Review runs when one is chosen and active, the cycle pinned on its Run. On failure, automatic planning stops; The Engine offers **Retry review** and **Plan without review** (recorded on the cycle). A paused or absent Review is skipped. A failed Review never blocks the loop for good.
3. Content Planning produces the draft, the cycle and snapshot pinned on its Run. A paused or absent Content Planning is a blocker.
4. The draft waits. **Reject** leaves the cycle `preparing` without a draft and generates nothing. **Regenerate draft** (replacing Content Planning's Run Now) replaces the current draft, with confirmation.
5. At `expectedEndAt` the active cycle becomes `closed` and a `scheduled` one `active`; the transition is idempotent.

A Run completing for a cycle that is no longer `preparing`, or for a superseded draft, persists nothing that continues the workflow. Strategic Review and Content Planning have no recurrence. A standalone Strategic Review updates the Strategic Memory and never creates, closes or continues a cycle.

## 3. Content Plan

- Born only within a cycle's preparation.
- Made of **strategic decisions** (`maintain`, `adapt`, `explore`, `drop`) and the Planned Contents that carry them out (§11).
- Before approval: edit, Regenerate, reject. A rejected or superseded draft never triggers production.
- **Immutable once approved**: no Planned Content added, removed or cancelled alone; no Recipe replaced; no change to the strategy, to planned publication times or to Publish targets (`publications.setPublishAt` and `setTargets` refused for a Mission with a `strategicCycleId`).
- Kept: the human review of each deliverable, Retry of a Run, Stop of a Run, explicit start of a refused or missed production.
- An **Unmet target** is a Planned Content never published within its cycle: not produced, deliverable never approved, Mission stopped, or cancelled with its cycle. Never carried over.
- These rules apply only to Missions of a cycle; manual Missions and Schedules keep their behaviour.

## 4. Cancellation

- Allowed on an `active` or `scheduled` cycle, separately, with the same consequences. Cancelling one leaves the other running or scheduled.
- Propagation: the cycle and its Content Plan become `cancelled`; Planned Contents not started become `cancelled`; the cycle's Missions not `done` have their live Run stopped and take the existing terminal Mission status **`cancelled`** (Stopped, never relaunchable), now reachable from any non-terminal status and also refusing approval and publication; `pending` Publications are cancelled.
- Publications already `scheduled` at a Publisher are not revoked in V1: the confirmation lists them by Mission and channel and asks the user to delete them at the Publisher.
- Refused for a cancelled cycle at every entry point: scheduler, Mission retry, late Run completion, publication dispatch, production callbacks, workflow continuation. Idempotent and concurrency-safe.
- Kept: artifacts, published Publications, readings. The cycle stays in history, excluded from standard comparisons, trends and Cycle Reports.
- After cancelling with no next iteration, The Engine proposes **Prepare next cycle**; nothing is generated automatically.

## 5. Normal closure

Closure stops nothing. A Mission of a `closed` cycle can still be produced and approved; publishing it after `expectedEndAt` takes an explicit human action and makes a **Late publication**: attributed to its cycle, measured by age like any other, its planned and actual times both kept. No deadline in V1.

## 6. Attribution and history

- A Publication belongs to the cycle of its Mission, whatever cycle is active when it is measured.
- Manual Missions and Schedules belong to no cycle and still count per Recipe through their Recipe Snapshot; their creation UI says so.
- Extra aggregation dimension: cycle, recipe within cycle, channel or Content Type within cycle, recipe across comparable cycles. No Creative Family attribution.
- Analytics are derived on read; no persisted aggregate unless a Convex read limit is shown to require one.
- **History is protected**; each refusal says why, each allowed deletion says what it does to cycles:
  - a Mission with a `strategicCycleId` cannot be deleted;
  - an Agent cannot be deleted while it has Missions of a cycle or Runs referenced by a Content Plan or a Strategic Review; it can be deactivated;
  - deleting a Recipe no longer deletes approved Planned Contents. One whose Mission exists is untouched (its Recipe Snapshot holds everything); one not yet started can no longer be executed and becomes an Unmet target. Draft contents are removed as before;
  - Project deletion is unchanged. No new snapshot mechanism.

## 7. Observation

- For every Publication of a cycle, `scheduleReadings` guarantees a reading at **7 days** and at the cycle's **Observation period**, whatever the Template declares, deduplicated with existing delays, when the adapter can read at that age. A reading keeps its real collection time.
- **Mature observation**: the first successful reading whose age is within [observation, observation + 2 days]. **Provisional observation**: the same rule at 7 days. With a 7-day Observation period the day-7 reading is mature.
- Terminal states per Publication and age, decided when the window closes: `mature`; `unsupported` (nothing could take this measure: no adapter linked to the channel, the metric not declared by its adapter, or an adapter that cannot read at that age); `missed` (the measure was supported but no successful reading was obtained in the window, e.g. failures or a disconnected adapter; later readings stay visible); `unavailable` (the post or its data are no longer reachable: the service no longer knows the post). Never zero.
- Three readings of a cycle, never merged:
  - **Maturity**: every expected observation reached a terminal state; a Late publication reopens it.
  - **Measurement coverage**: published Publications with a mature observation over published Publications. A cycle mature at 60 % is never shown as fully measured; a cycle with no Publication shows "no performance data" and an execution failure, never 100 %. Not to be confused with the loop's Feedback coverage.
  - **Comparability**: §9.

## 8. Strategic Review

- Removed: `analysisDays` and the rolling period, `planning_cycle.ts` and the completion coupling. The loop's Feedback coverage (is the collection working?) no longer uses a window: per (Mission type, destination) its state comes from the latest reading tried (succeeded: Measured; failed: Failing; none yet: Awaiting data), over the bounded scan it already reads. It always shows the date of that latest attempt, so an old success never reads as a collection still working. No parameter replaces `analysisDays`, and the Observation period is not involved.
- When its Run starts, OpenGroow pins a deterministic **Cycle Report** with `cycleInputs: [{ cycleId, basis }]`:
  - `evaluated`: mature, non-cancelled cycles whose evaluation data changed since their last evaluation. The change is read from a digest of the cycle's observation states and execution counts, so a Late publication turning `missed` makes it eligible again. A mature cycle without any successful observation, or without any Publication, is evaluated on its execution. Which cycles are candidates is not derived from a bounded scan: the cycle carries technical metadata (marker of change, list of its evaluations), see ADR-109. At most 5 are evaluated per Run, first evaluations before re-evaluations; none is lost. A Run start also stops taking cycles once it has read 200 Planned Contents, to stay within Convex's transaction limits; the others keep their marker.
  - `comparison`: up to 3 previous mature, already evaluated cycles of the same Configuration series, found among the Project's latest 36 cycles.
  - `provisional`: recent cycles with day-7 observations only.
- The Report holds the data as of the Run's start; a reading arriving during the Run is not evaluated by it.
- The result must contain `cycleFindings: [{ cycleId, markdown, decisionAssessments }]` for every `evaluated` cycle (§11), or it is invalid (existing invalid-result retry). The Performance Report stays global.
- The immutable Strategic Review stores its Cycle Report inputs with their digests, its findings and `strategicCycleId` (the cycle it prepared; absent for a standalone Run). No Strategic Evaluation entity. A cycle's detail shows the findings of its latest evaluation, with links to earlier ones, read from the technical list of evaluations kept on the cycle (ADR-109: metadata, findings are never duplicated).

## 9. The Engine, pages and analytics

### Tabs

- **Marketing Loop**: the ring (ADR-106), the current and next cycle (dates, progress, plan, planned/produced/published counts, blockers), the next action (table below), strategic configuration and Production targets, activation, recurrences and Run Now of the Jobs that keep one (Discover), Prepare next cycle, Regenerate draft, access to the draft's review and approval, Retry review / Plan without review, cancellation, and the Schedules listed as "outside cycles" with a link.
- **Strategic Cycles**: history (identifier, dates, duration, observation, plan, status, measurement coverage, maturity, evaluation available), cycle detail (Execution, Performance, Strategic evaluation, links to existing detail views), trends, comparison.

| Situation | Next action |
| --- | --- |
| Cycle start requirements missing | Complete setup |
| No cycle yet | Generate your first content plan |
| Review failed | Retry review / Plan without review |
| Planning failed | Retry planning |
| Draft ready | Review content plan |
| Draft stale | Regenerate draft |
| Active, nothing to do | none (no warning) |
| Cancelled, no next iteration | Prepare next cycle |

### Execution analytics

Planned contents and Production targets, produced, Production Attempts and failures, published, missed, late, unmet; production and publication success rates.

### Comparability

- **Configuration series**: (cycle duration, Observation period). Raw volumes compare only at equal duration; performance only at equal observation age.
- Day 7 is the common age across series: mature for a 7-day series, provisional otherwise; the UI labels which, and compares cycles at that age.
- An average at 7 days is never compared with one at 30 days, normalised or not.
- Per adapter and channel, per metric key; no multi-channel total.
- Normalised figures: per measured Publication (denominator: mature observations), publications per execution day, completion rate (published / planned).
- Production targets, actual volumes and measurement coverage are shown beside every value. No blocking coverage threshold in V1. Cancelled cycles excluded from trends and comparisons, visible in history. Provisional values never enter mature trends.
- Different series can be compared only through normalised figures at the same age, under the warning "These cycles use different evaluation conditions. Some metrics may not be directly comparable."

### Other pages

- **Overview**: the Project Setup Checklist keeps its items (Brand Core, an active Agent); the first-cycle entry point appears there. No generic operational controls.
- **Cycle start requirements**, read from Configuration readiness: a chosen, active Content Planning Job; at least one Producible Mission type with a Production target and a Publish target. A chosen Strategic Review and analytics coverage are recommendations. The configuration has defaults and never blocks.
- **Content Plans**: history, consultation, draft editing, approval and rejection, Planned Content inspection, link to its cycle, explicit restart of a refused or missed production. No creation.
- **Jobs**: inspection, technical configuration, history, Runs, logs, diagnosis. No pause/resume, recurrence or Run Now.
- **Missions, Editorial Calendar**: show the cycle of a content; nothing bypasses the cycle rules.

## 10. Implementation plan

Stacked PRs, one per step, each green on `pnpm typecheck` and `pnpm test`, each coherent and testable on its own. A step that changes what the Strategy Agent reads or returns ships with its paired PR in the `groowhub` repository (`packages/strategy`: prompts, profile, version) and `docs/TEMPLATE_DEVELOPMENT.md`. An old contract is removed in the same step that installs its replacement, never earlier and never later; no step keeps both. Development Projects reinstall the Strategy Agent version of each step. The feature is done when all eight are merged.

| Step | Depends on | Strategy Agent contract shipped with it |
| --- | --- | --- |
| 1. Strategic configuration | — | — |
| 2. Strategic Cycle lifecycle | 1 | Content Planning v2: `strategic-cycle-plan` replaces `content-planning-targets`; cycle days; decisions with `follows`; continuity; user notes; execution funnel to Published |
| 3. Immutability, cancellation, history | 2 | — |
| 4. Observation by age | 2 | — |
| 5. Cycle analytics and comparison | 3, 4 | Analytics tools add `cycleId`, observations by age and as-of-start reads, keeping `days`/`from`/`to`; the planning context gains Measured and observations; the planning prompt stops using free windows, the Review prompt is unchanged |
| 6. Cycle-based Strategic Intelligence | 2, 5 | Review v2: `strategic-cycle-report` replaces `strategic-review-period` (`analysisDays` and the tools' free windows removed here); `cycleFindings` with decision assessments; `get_strategic_memory` without period; the planning context gains findings and assessments |
| 7. The Engine: operations | 3 | — |
| 8. The Engine: Strategic Cycles tab | 5, 6, 7 | — |

Contract consistency between steps 2, 5 and 6:

- After step 2, Content Planning runs on the new contract with what exists: decisions, execution up to Published, Strategic Memory. The Review keeps `strategic-review-period` and `analysisDays` (only its recurrence and the ADR-099 coupling are gone, and its Run carries the cycle it prepares): its own contract is untouched until step 6.
- Step 5 adds, without changing the shape of earlier fields, Measured and observations to the planning context, and `cycleId`, observations by age and as-of-start reads to the tools. The tools keep `days`, `from` and `to`, so the Review's period contract still works unchanged; only the Content Planning prompt moves to cycles in the same groowhub PR.
- Step 6 replaces the Review's period by the Cycle Report and removes `analysisDays`, `strategic-review-period` and the tools' free windows in the same PR; the planning context gains findings and assessments.

**1. Strategic configuration.** The configuration moves to `marketingLoops` and the system keeps working as it does today. `packages/protocol`: a `strategic-configuration` module (cycle durations 7/14/30, observation periods 7/14/30, defaults, Production targets and their validation) replacing `content-planning-config.ts`; `planningDays` removed. `apps/convex`: configuration fields on `marketingLoops` and one owner mutation to save it (with the comparability and production-frequency warnings returned to the form); Production targets read from `marketingLoops` by `content_planning_jobs.ts`, `loop_phases.ts`, `loop_phase_create.ts`, `loop_phase_delivery.ts`, `loop_phase_jobs.ts`, `loop_outcomes.ts`, `loop_feedback.ts`; the existing Content Planning uses the cycle duration as its planning horizon (the Planning period of a Run is `cycleDurationDays` long); the Observation period is stored, read from step 4. The existing recurrences of Strategic Review and Content Planning and the ADR-099 trigger stay until step 2. Feedback coverage without window, showing the date of the latest reading tried (`loop_feedback.ts`, `loop_feedback_reads.ts`, `marketing-loop-coverage.tsx`). Dashboard: the Content Planning form stays on the Jobs page (`instance-jobs-page.tsx`), editing cycle duration, Observation period and Production targets through the new mutation, until step 7 moves it. Tests: configuration validation and defaults, saving and its warnings, planning horizon equal to the cycle duration, every loop reading taking the targets from `marketingLoops`, Feedback coverage by latest attempt with its date; the tests that set `planningDays` or `job.config.productionTargets` rewritten.

**2. Strategic Cycle lifecycle (+ groowhub).** `packages/protocol`: local-day boundaries (next local midnight, cycle day → instant, DST-safe). `apps/convex/schema.ts`: `strategicCycles` (with its per-Project `number`), `strategicCycleId` on missions (index), cycle and decision fields on contentPlans/plannedContents. New `strategic_cycles.ts` (prepare, regenerate, reject, plan without review, approve-activation, J−2 preparation and closure via the scheduler, a cron as safety net; optional notes on reject and regenerate). Rework `content_planning_dispatch.ts`, `content_planning_runs.ts`, `content_plan_rules.ts` (cycle days, decisions, `follows`, continuity, one decision per content), `content_plan_counts.ts`, `content_plan_decision.ts`, `content_plan_edit.ts`, `production_start.ts` (`strategicCycleId`), `strategic_review_jobs.ts` (cycle pinning, no continuation, recurrence removed), `jobs.ts`; `mission_dispatcher/context_providers.ts` (`strategic-cycle-plan`); `internal_mcp` `list_planned_contents` (decision instead of intent); a core-rendered Strategic context section in `mission_dispatcher_node.ts` / `context_providers.ts`; `packages/agent-templates` `strategy-job-contract.ts` (`content_planning` requires `strategic-cycle-plan`) and its `__fixtures__/claw/strategy` profile; delete `planning_cycle.ts` and the ADR-099 trigger, the two recurrences, `intent`. groowhub: `jobs/content-planning.md`, `profiles/opengroow.yml` (provider), `AGENTS.md`, `CLAW.md` description, version. Tests: the Strategic context section rendered for a Mission of a Planned Content and absent otherwise, never carrying other decisions; replace `planning_after_review`, `strategic_review_default_recurrence`, `content_planning_continuous`; start rules, atomic approval, double approval and preparation, J−2 and closure idempotency, stale snapshot including a change during the Run, late Run of a superseded preparation, Review failure and Plan without review, standalone Review; result validation (cycle days, unknown `follows`, missing position on a previous decision, grouped `follows`, dropped decision not required again, cancelled plan not required, content without decision, `drop` with contents); context rendering (size bounds, notes routed to the right Run, cancelled plan as context only).

**3. Immutability, cancellation, history.** Cycle cancellation with optional note in `strategic_cycles.ts`; `missions.ts` / `missions_node.ts` (`cancelled` from any non-terminal status, refusing retry, approval, publish; Stop of a cycle Mission leaves an Unmet target); `publications.ts` (dispatch guard, `setPublishAt`/`setTargets` lock, Late publication); `production_start.ts` and Run completion guards; delete `planned_content_cancel.ts`; deletion guards in `missions.ts`, `agent_deletion.ts`, `production_recipes.ts` (+ its usage query). Tests: propagation table, each refused entry point after cancellation, concurrent cancel and completion, idempotent cancel, scheduled publications listed, scheduled vs active cancelled independently, deletion refusals and Recipe deletion outcomes, cancel note reaching the next preparation.

**4. Observation by age.** `analytics.ts` (`scheduleReadings`: day-7 and observation delays for cycle Publications despite Template overrides, deduplicated); a pure observation-state function (four terminal states, 2-day tolerance); cycle maturity and measurement coverage reads. Tests: Template override still read at day 7, dedupe, tolerance edges, late reading not mature, unsupported vs missed vs unavailable, Late publication reopening maturity, no Publication ≠ full coverage.

**5. Cycle analytics and comparison (+ groowhub).** New `strategic_cycle_analytics.ts` reusing `analytics_attributed.ts`, `analytics_recipe.ts`, `analytics_metric_stats.ts`: history, execution funnel per decision (Planned, Created, Published, Measured, with the reason of each Unmet target), performance by adapter/channel/metric/recipe at a given age, trends, comparison with series rules. Internal MCP: `get_analytics_summary` and `list_publications` gain `cycleId` and observations by age, and keep `days`, `from` and `to`; during a Strategy Agent Run they read as of its start (the Agent's single live Run, ADR-087, gives the instant), which agrees with the Review's period since its period ends at its start. `strategic-cycle-plan` gains Measured and observations; `loop_outcomes.ts` loses its derived current cycle. groowhub: the Content Planning prompt reads cycles, never a free window; the Strategic Review prompt is unchanged and keeps passing its pinned `from` and `to`. Tests: series rules, no cross-age comparison, no multi-adapter totals, measured-publication denominators, cancelled exclusion, provisional kept out of mature trends, a reading taken after the Run's start invisible to its tools.

**6. Cycle-based Strategic Intelligence (+ groowhub).** Cycle Report builder and digest (pure); `strategic-cycle-report` provider replacing `strategic-review-period` (deleted with `analysisDays`, `jobs.ts` default, `strategic_review_jobs.setAnalysisDays`), and the `days`, `from` and `to` arguments of `get_analytics_summary` and `list_publications` (only the Strategy Agent uses them); `strategy-job-contract.ts` (`strategic_review` requires `strategic-cycle-report`); `strategic_review_rules.ts` (`cycleFindings` with a decision assessment for each non-`drop` decision of each evaluated cycle; `not_executed` imposed when the facts say so; `supported` / `contradicted` refused without mature observations); `strategic_reviews.ts`; `get_strategic_memory` without period; `strategic-cycle-plan` gains the latest findings and assessments. groowhub: `jobs/strategic-review.md` (Cycle Report, assessments, memory is not a decision log), `jobs/content-planning.md` (reading assessments, provisional rules), profile, version. Tests: eligibility (new, re-evaluation after a Late publication or a `missed` turn, unchanged not re-evaluated, no successful observation still evaluated on execution), as-of-start data, invalid result without findings or assessments, `not_executed` enforcement, verdict refused on provisional data, latest applicable evaluation, planning context carrying the assessments.

**7. The Engine: operations.** `marketing-loop-page.tsx` and its panels, Jobs controls moved from `instance-jobs-page.tsx` and `recurrence-form.tsx`; `project-loop-cards.tsx`, `project-setup-checklist.tsx`, `overview-page-content.tsx`; `content-plans-page.tsx`, `content-plan-*.tsx` (decisions and their contents, `follows`, no creation, cycle link, stale state; delete `content-plan-cancel.tsx`); Editorial Calendar shows the decision kind instead of the intent; Mission review lock; Schedules and manual Mission note; notes on reject, regenerate and cancel. Tests: updated page tests, next-action table, cancellation dialog content.

**8. The Engine: Strategic Cycles tab.** History, cycle detail (Execution by decision, Performance, Strategic evaluation with decision assessments), trends, comparison with the warnings of §9. Tests: mature vs provisional day 7 labels, coverage shown, cancelled excluded, zero-publication cycle.

ADR-108 moves to Accepted once step 8 is merged.

## 11. Strategy Agent contract

Audit (2026-12-11): Content Planning had no access to previous plans or their rationale; the Strategic Memory holds knowledge, not decisions; the plan output was a short Markdown rationale plus `intent` per content, nothing a Review could assess; the Review assessed no decision; both read cumulative figures over free windows, mixing ages. The refactor must improve the Agent's reasoning, not only OpenGroow's timing and reporting.

Four records, four roles, never merged:

| Record | Holds |
| --- | --- |
| Content Plan decisions | What we decided to do |
| Cycle findings and decision assessments | What we observed and concluded about a cycle |
| Strategic Memory | What we learned durably (knowledge, never a decision log) |
| Next Content Plan | What we decide to do next |

### Strategic decisions (Content Planning output)

- The result carries `decisions: [{ id, kind, statement, rationale, follows }]`, at most 10, and a short plan `rationale`. `kind` is `maintain`, `adapt`, `explore` or `drop`. `statement` says what the Agent wants to achieve, `rationale` why, from which evidence, clearly enough for a Review to assess it. `follows` lists the earlier decisions it derives from, by the reference the context gives (cycle number and decision id, e.g. `C4-d2`); several may be grouped in one decision.
- Every Planned Content names its decision; a `maintain`, `adapt` or `explore` decision has at least one; a `drop` has none. `intent` is removed; exploration and exploitation read from the kinds (`explore` versus `maintain` and `adapt`).
- **Continuity**, checked for presence only, never for merit: every non-`drop` decision of the **reference plan** (the latest approved plan of a non-cancelled cycle) is followed by at least one new decision (`maintain`, `adapt` or `drop`). A decision already dropped is not required again. New decisions are free. A cancelled plan is never a reference: its decisions and the cancel note are context, not a performance reference.
- Production targets stay ceilings; the Agent may plan fewer.

### What the Agent reads

- **`strategic-cycle-plan`** (Content Planning), pinned when the Run starts and rendered into `run.md`, bounded in size, never whole old plans (no briefs):
  - the configuration snapshot, Production targets, cycle duration (cycle days 1..N, local time);
  - the reference plan's decisions with their per-decision execution funnel so far (Planned, Created, Published, Measured, Unmet targets and reasons);
  - up to 2 recent cycles with their decisions, funnel and provisional observations, labelled provisional;
  - up to 3 latest evaluated cycles with their decisions, findings and decision assessments;
  - the latest cancelled plan after the reference, if any, as context, with its cancel note;
  - user notes for this preparation (reject or regenerate notes of its earlier drafts) and the cancel note that opened it.
- **`strategic-cycle-report`** (Strategic Review), pinned when the Run starts: the `evaluated`, `comparison` and `provisional` cycles of §8, each with its decisions and their funnel, observations by age and coverage.
- Tools: `get_brand_core`, `get_strategic_memory` (no period), `list_production_recipes`, `list_mission_types`, `list_sources`, `list_planned_contents` (decision instead of intent), and `get_analytics_summary` / `list_publications` filtered by `cycleId`, giving observations by age, reading as of the Run's start. No new tool.
- User notes go to the Content Planning context only; the Review does not turn them into memory.

### Decision assessments (Strategic Review output)

- Each evaluated cycle's findings contain one assessment per non-`drop` decision: `verdict` and a justification citing the data it rests on.
- `supported`: the mature observations agree with what the decision aimed at (agreement, not proven causation). `contradicted`: they disagree. `inconclusive`: too little mature evidence, or mixed. `not_executed`: the decision's contents were not published or not measured enough to judge the strategy; OpenGroow imposes it when none of its contents was published, whatever the maturity.
- A poorly executed or insufficiently measured decision is never judged a bad strategy.

### Provisional observations

- They may orient exploration, give weak signals and justify cautious `adapt` or `maintain`.
- They never justify, alone, a performance-based `drop`, a `supported` or `contradicted` verdict, or a hypothesis promoted to knowledge in the Strategic Memory; the Review gives no verdict on a provisional cycle.
- A `drop` for a reason other than performance stays possible and says so: a Recipe no longer available, a Brand Core change, an explicit user note, a production or publication constraint.

### Strategic context of a Mission

- A Mission started from a Planned Content reaches, through existing relations, its cycle (`strategicCycleId`), its Planned Content (`plannedContentId`), its Content Plan (the Planned Content's plan) and its decision (the Planned Content's decision id in that plan). Nothing else is copied onto the Mission: the plan is immutable once approved, so reading it at dispatch is stable.
- The dispatcher renders a **Strategic context** section in the production Agent's `context.md`, beside the Production Recipe and the Mission Brief sections and the same way (core-rendered, no Template opt-in, no MCP tool): the cycle number, the decision's kind, statement and rationale, and the Planned Content's own rationale. Never the whole plan, other decisions or cycle history. Absent for a Mission that comes from no Planned Content. The brief stays self-sufficient; the section says why, the brief says what.
- The Mission page shows the same links (cycle, plan, Planned Content, decision).

### User notes

Optional, never required: on Reject and Regenerate (stored on the draft they close) and on cycle cancellation (stored on the cycle, shown in its history). Passed to the next Content Planning Run of the same preparation, or of the preparation that follows the cancellation. They never become a rule in the Strategic Memory by themselves.

## Decisions log

| # | Decision |
| --- | --- |
| Q1 | One `strategicCycles` entity from preparation; five statuses; maturity separate. |
| Q2, Q14, Q27 | Observation 7/14/30 days (default 30); day-7 reading guaranteed on cycle Publications; real collection time; never zero; never compare different ages. |
| Q3 | Cycle days 1..N plus local time; boundary rules; gaps accepted. |
| Q4, Q23 | Preparation at J−2; `scheduled`; production at approval; a `scheduled` cycle can be cancelled like an active one. |
| Q5 | Production targets per cycle, snapshotted; Planning period removed. |
| Q6 | Manual Missions and Schedules kept, unattributed, still per Recipe. |
| Q7 | Propagated cancellation reusing the existing Mission status `cancelled`; no external revocation in V1. |
| Q8 | Cancelling the active cycle leaves the `scheduled` one. |
| Q9, Q11 | Approved plan immutable; times and targets locked; review, Retry, Stop and explicit restart kept; cycle Missions only. |
| Q10, Q12 | No carry-over; closure stops nothing; explicit Late publication. |
| Q13 | 2-day tolerance; four terminal states; maturity, measurement coverage, comparability separate. |
| Q15 | Snapshot at preparation and Regenerate; stale drafts refused, including a change during the Run. |
| Q16, Q25 | No Strategic Evaluation entity; Cycle Report with `evaluated` / `comparison` / `provisional`; digest-based eligibility, tracked by technical metadata on the cycle (ADR-109); data as of the Run's start; findings per evaluated cycle; latest evaluation shown. |
| Q17 | Retry review / Plan without review, recorded. |
| Q18 | Prepare next cycle; Regenerate draft; standalone Review; no recurrence on the two Jobs. |
| Q19 | Setup Checklist kept; separate cycle start requirements from Configuration readiness. |
| Q20 | `strategicCycleId` on Missions; analytics derived on read. |
| Q21, Q26 | Cycle Missions and Agents holding cycle history not deletable; Recipe deletion keeps approved contents; explained refusals. |
| Q22, Q27 | Configuration series; comparison rules of §9. |
| Q24, Q28 | Entry points as in §9; Schedules stay independent. |
| Q29 | ADR-108. |
| Q30 | Plan decisions `maintain` / `adapt` / `explore` / `drop` with `follows`; every Planned Content attached to one; `intent` removed. |
| Q31 | Continuity checked for presence over the reference plan; grouping allowed; dropped decisions not repeated; cancelled plans are context only. |
| Q32 | Two context providers replaced, pinned at the Run's start and bounded; analytics tools extended with `cycleId`, observations by age, reads as of the Run's start; no new tool. |
| Q33 | Funnel Planned, Created, Published, Measured per decision; assessments `supported` / `contradicted` / `inconclusive` / `not_executed` with justification. |
| Q34 | Provisional data never alone justifies a performance `drop` or a definitive verdict; non-performance `drop` allowed and stated; `not_executed` from facts. |
| Q35 | Optional notes on reject, regenerate, cancel; kept where made; passed to the next relevant planning; never memory rules by themselves. |
| Q36 | Plan decisions, cycle findings, Strategic Memory and the next plan keep separate roles. |
| Q37 | A Mission of a Planned Content reaches cycle, plan, content and decision by relations; its production Agent gets a core-rendered Strategic context section (decision kind, statement, rationale, content rationale), never the whole plan. |
| Q38 | Step 5 keeps the tools' `days`/`from`/`to` so the Review's period contract still works; they go with `analysisDays` in step 6. |
| Q39 | Step 1 is the strategic configuration only (on `marketingLoops`, cycle duration as the existing planning horizon, recurrences kept); the cycle entity, local-day boundaries, lifecycle, new Content Planning contract and Strategic context are step 2. |
| Arbitrages | Stop of a cycle Mission kept (Unmet target); configuration on `marketingLoops`, local calendar days; `unsupported` / `missed` / `unavailable` as defined in §7; Feedback coverage by latest reading tried, its date always shown, no window, no new parameter; step 6 renamed Cycle-based Strategic Intelligence; Agent contracts ship with their backend step, old contract removed in the same step. |
