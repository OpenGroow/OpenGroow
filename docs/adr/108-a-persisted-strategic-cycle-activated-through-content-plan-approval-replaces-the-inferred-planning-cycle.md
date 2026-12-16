# ADR-108: A persisted Strategic Cycle, activated through Content Plan approval, replaces the inferred Planning Cycle

**Status:** Proposed. Supersedes ADR-099. Amends ADR-085 (analysis period), ADR-086 (Planning period, recurrence, draft per Project), ADR-100 (cancelling an approved Planned Content, deleting its Mission) and the PRD `onboarding-and-marketing-loop` ("no Marketing Cycle entity"). PRD: `docs/prd/strategic-cycles.md`.

## Context

Strategic Review and Content Planning each had a recurrence; ADR-099 coupled them by inferring a planning cycle from each scheduled Review, and The Engine derived a "current cycle" from the time since the last one. A Content Plan had a Planning period of its own length, periods overlapped, the Review read a rolling `analysisDays` window and Publications were read at 1, 3 and 7 days. Nothing tied a strategy to its execution and its results, so two strategies could not be compared, and a result read on a calendar window mixed the outcomes of several plans.

## Decision

- A **Strategic Cycle** is a Project-level record kept by OpenGroow (no Agent, no Job), created when its preparation starts. Statuses: `preparing`, `scheduled`, `active`, `closed`, `cancelled`. At most one `active` and at most one next iteration per Project. Maturity, coverage, comparability and evaluation are derived, never a status.
- **Configuration** is per Project: cycle duration (7, 14, 30 days, default 7), Observation period (7, 14, 30 days, default 30) and Production targets per cycle. It is snapshotted on the cycle at preparation and at each Regenerate; a draft whose snapshot no longer matches the Project is refused at approval. A Planning period no longer exists; the cycle duration is the plan's horizon.
- **Approval activates the cycle**: it fixes `approvedAt`, `startedAt` (the next local midnight, or the end of the active cycle, then `scheduled`) and `expectedEndAt`, and resolves each Planned Content's cycle day and time into a planned publication time. Production Start creates the Missions at once with an immutable `strategicCycleId`.
- **Renewal**: preparation starts two days before the active cycle ends, or on the user's action. Strategic Review then Content Planning run with the cycle pinned on their Runs. A Review failure offers retry or planning without review, recorded on the cycle. The two Jobs lose their recurrence; a standalone Review updates the Strategic Memory and continues nothing.
- **An approved plan never changes.** A Planned Content is never cancelled alone; its time and destinations are locked; the deliverable review, Retry and Stop of a Run, and explicit restart stay; a stopped Mission leaves its content an Unmet target unless it is retried. **Cancellation** of an `active` or `scheduled` cycle is the only way out: it propagates to the plan, the contents not started, the Missions (existing terminal status `cancelled`) and pending Publications, and is refused downstream at every entry point. Publications already scheduled at a Publisher are listed, not revoked.
- **Closure stops nothing**: late work is a Late publication of its cycle, by explicit action; nothing carries over.
- **Observation by age**: every Publication of a cycle is read at 7 days and at the Observation period, whatever its Template declares. The first successful reading within two days of that age is the observation; otherwise it is missed, unsupported or unavailable, never zero. Observations of different ages are never compared.
- **Strategic decisions**: a Content Plan states its decisions (`maintain`, `adapt`, `explore`, `drop`), each following earlier ones where it derives from them; every Planned Content carries out one, and `intent` is removed. A new plan takes a position on every decision of the latest approved plan of a non-cancelled cycle; OpenGroow checks presence, never merit. A cancelled plan is context, never a reference.
- **Learning**: OpenGroow pins on the Review Run a deterministic Cycle Report of the cycles to evaluate, comparison cycles and provisional cycles, as they are at the Run's start. The result must hold findings for each evaluated cycle. The immutable Strategic Review is the evaluation record; `analysisDays` is removed.
- **Strategic context of a Mission**: a Mission started from a Planned Content reaches its cycle, plan, Planned Content and decision through existing relations, and its production Agent reads the decision and its rationale in a section rendered by OpenGroow, never the whole plan.
- **Decision assessments**: each evaluated cycle's findings judge each of its decisions `supported`, `contradicted`, `inconclusive` or `not_executed`, with evidence. OpenGroow imposes `not_executed` when nothing of a decision was published, and refuses a definitive verdict on provisional data. Content Planning reads the decisions, execution, findings and assessments of recent and evaluated cycles from a context pinned at its start, plus optional user notes left on reject, regenerate and cancel. The Strategic Memory stays knowledge, never a decision log.
- **History is protected**: a Mission of a cycle cannot be deleted, an Agent whose deletion would remove cycle history cannot be deleted (it can be deactivated), and deleting a Recipe no longer deletes approved Planned Contents.
- **The Engine** holds activation, recurrences, manual Runs, configuration, cycle preparation, approval access, cancellation, blockers, and the Strategic Cycles history, analytics and comparison. Schedules and manual Missions stay outside cycles and unattributed.

## Considered options

- **Keep the inferred cycle of ADR-099.** Rejected: no record to attribute work to, a cycle defined by a Job's recurrence, and Review and planning coupled through completion triggers.
- **Create the cycle at approval, keep preparation derived.** Rejected: a late Run of an abandoned preparation would have no key to be checked against.
- **Start the cycle at approval time, or on the plan's first date.** Rejected: time spent approving would consume the cycle, and a delayed approval would leave past dates.
- **Prepare the next cycle only at closure.** Rejected: a gap every cycle; with a 30-day observation the Review at closure has no mature result of the ending cycle anyway.
- **Versioned approved plans with editable contents.** Rejected for V1: every comparison would have to say which version it measured.
- **Leave the continuity of strategy to the Strategic Memory.** Rejected: the memory holds knowledge, not decisions, and a plan rebuilt from it cannot say what it keeps, changes or stops.
- **A free-text `intent` per content.** Rejected: nothing links a content to the choice it serves, so no Review can assess the choice.
- **A separate Strategic Evaluation entity.** Rejected: the Strategic Review is already immutable and keeps its inputs.

## Consequences

- Removed: `planning_cycle.ts` and `planningCycle`, `planningDays`, `analysisDays`, the recurrence of `strategic_review` and `content_planning`, `planned_content_cancel`, the overlap counting of `content_plan_counts`, Content Plan creation outside a cycle and Run Now on the Jobs page.
- Feedback coverage loses its `analysisDays` window: it reads the latest reading tried, with no new parameter.
- With the default configuration, a cycle's mature results arrive about five cycles later; earlier plans learn from day-7 provisional observations.
- A gap between cycles is accepted when approval comes late.
- The Strategy Agent contracts change: Content Planning (cycle days, decisions, continuity, cycle context) and Strategic Review (Cycle Report, findings, decision assessments). Each change ships in the same step as the backend it depends on, the old contract removed with it.
