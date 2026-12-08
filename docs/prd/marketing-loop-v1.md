# PRD — Marketing Loop V1

**Status:** Approved, not implemented. Decisions: ADR-097 to ADR-100. Terms: `docs/domain/marketing-engine.md`.

## Goal

A Project's marketing cycle works end to end without the user synchronising it by hand: a Strategic Review leads to a Content Plan, an approved plan leads to Missions on time, approved deliverables are published and measured, and the results feed the next Review. The user sees what is configured, what is automated and what is actually measured.

## Principles

- Coordinate existing runners, Job types, crons, Missions, Publishers and Analytics Adapters. No workflow engine, no new Agent, no capability layer. A new `crons.interval` entry is not a new scheduler.
- Manual and independent execution keeps working. Human approval of the plan and of each deliverable is never bypassed.
- Out of scope: improving Source Enrichment, Source Scoring, Strategic Review, Content Planning or Recipes beyond what the loop needs; custom phases; installing missing Agents; changing the Publisher.

## 1. Phases

| Phase | Work | Required |
| --- | --- | --- |
| Discover | `source_ingestion` Jobs (cumulative). `engage` Missions only feed it. Manual Source submission. | Optional, unless a planned Mission type needs a Source |
| Understand | `source_enrichment` Job; `source_scoring` Job (optional, to be removed) | Same |
| Learn | `strategic_review` Job | Yes |
| Plan | `content_planning` Job, draft approval | Yes |
| Produce | Production Start, creative Missions, deliverable approval | Yes |
| Distribute | Publisher, Publications | Yes |
| Measure | Analytics Adapter readings | Yes |

## 2. Settings (one record per Project, `marketingLoops`, keyed by `instanceId`)

| Setting | Default |
| --- | --- |
| Automation | off |
| Timezone (IANA) | the browser's, when the loop is first configured |
| Publication time | 09:00 |
| Lead time | 48 h |
| Chosen Job per single type | see below |

Single types: `strategic_review`, `content_planning`, `source_enrichment`, `source_scoring`. The initial choice is an active compatible Job if there is one, and it keeps its current state. A later one is created `paused`. Resuming a Job that is not chosen is refused with a pointer to the Marketing Loop page; choosing it there pauses the previous one. Run Now stays available on any Job. The single-Enrichment-Agent refusal of ADR-095 is unchanged.

Migration: existing schedules, states and histories are kept, with **one exception**: where a Project already has several active Jobs of a single type, one is chosen (the oldest active one), the other active ones are **paused**, and the page says so. A paused Job is chosen only if none of the type is active.

## 3. Planning after review (ADR-099)

Only the cases below need stating beyond the ADR.

- The Strategic Review Run pins whether its recurrence started it. A pass that consumes a Run Now claim is manual.
- A persisted Review with an unchanged memory still triggers.
- A planning Run that fails after its tries is not retried by the loop; the user uses Run Now.
- The Jobs page shows "After the Strategic Review" instead of a next date for the chosen planning Job while automation is on.

## 4. Producible content

A Mission type is **producible** when it is creative, declares `publish`, belongs to an active Agent, is not hidden, and every required input can be resolved by a mechanism that already exists:

| Input | Resolved from |
| --- | --- |
| A `required` field of the manifest (a payload key) | the default `payload`, or what Production Start writes in the payload (§5) |
| What to produce | the Planned Content's brief |
| How to produce, including the generated parameters of the production tool | the Production Recipe and its validation |
| A required Source | the Planned Content's `sourceId`, through the Source context |

No field is mapped to the brief, the Recipe or the Source by guesswork, and no mapping declaration is added: a required payload key that nothing writes makes the type not producible.

- **One check, one payload.** Planning and Production Start build the payload with the same function and validate it with the rule the creation form already applies (`validateMissionPayload`, moved to a shared package so the server runs it). Only a missing value fails: `0` and `false` are values where the field accepts them.
- At planning, draft edit and approval, a type that is not producible is left out of the formats and planning reads, or refused with the field named. The Jobs configuration and the Marketing Loop page say why a format is unavailable.
- At Production Start the **final** payload is validated again before the Mission is created.
- Manual Mission creation and Schedules are unchanged.

## 5. Production Start (ADR-100)

**Data.** `plannedContents`: status gains `cancelled`; new `production` (`startedAt`, `missionId`, `trigger: automatic | manual`), `autoStartExcluded`, `startError`, `cancelledAt`. `missions`: new `plannedContentId`.

**Eligibility (automatic).** Automation on; content `approved`; no `production`; not excluded; `publishAt − lead ≤ now < publishAt`.

**Publication date.** Computed from the current settings at start. A local time skipped by a clock change moves forward; a repeated one takes the first occurrence. Later setting changes do not move a started Mission; the date stays editable on the Mission.

**Mission.** Template and Mission type from the Recipe target; default payload plus `publishTargets` and `publishAt`; brief, name from the title; Recipe snapshot; no `autoPublish`. If any destination belongs to a Publisher that cannot schedule (`scheduling: false`), the Mission gets no `publishAt`: publishing stays manual, and the Mission shows the planned date with "Publish manually".

**Idempotency.** The check of `production` and the insert are one mutation, for automatic and manual starts alike.

**Production record.** Deleting a Mission leaves the content and its `production` record untouched, so the content is never automatically eligible again, whatever the date or settings. It is shown as "Mission deleted" and, being started, cannot be cancelled. "Start production" is then offered again: it is refused while the linked Mission exists, applies the same date rules as any manual start, and writes the new `missionId`, `startedAt` and `trigger`, moving the former ones to `production.previous`.

**Failures.** A refused creation rolls back the attempt (nested mutation), records `startError` and is retried on each pass until the publication date. The reason is shown with a link to where it is fixed (Agent, Publisher, Recipe, Template update). Once the Mission exists, its failures are the Mission's own.

**Source.** `mission.sourceObservationId` is set and the context provider reads it. A deleted Source blocks a type that requires one, and is ignored otherwise.

**Manual actions.** "Start production" on any approved, not started content, also with automation off, before the window, or after the date (no `publishAt`). After its Mission is deleted, see **Production record**. "Cancel" on any approved, not started content.

**Recipe deletion** keeps contents that have a `production` record.

## 6. Turning automation on and off

- Turning on shows the approved contents that would start at once. The user can exclude any (`autoStartExcluded`, persistent). Confirmation re-evaluates: if a content not shown has become eligible, nothing is enabled and the list is shown again.
- The same preview applies when a settings change would start contents while automation is on.
- A content with a linked Mission is never started again. Contents produced by hand without a link are the user's to exclude or cancel: no matching is guessed.
- Automation can be turned on with an incomplete loop.
- Turning off stops automatic starts and the planning trigger, and nothing else.

## 7. Readiness and coverage (derived on read, never stored)

**Configuration readiness**, per phase: `Ready`, `Incomplete` (a required element is missing, named), `Not configured` (optional phase). **Activity**, per phase, separately: `Running`, `Waiting` (approval or dependency), `Blocked` (an error needs action), or none. There is no `Disabled` status.

**Automation status:** on or off.

**Feedback coverage**, per (publishing Mission type, destination), over the `analysisDays` window of the chosen Strategic Review Job (30 days if none). Evaluated per linked Analytics Adapter, in this order:

1. `Not measurable`: the Mission type declares no `analytics`, or the channel has no linked and connected adapter.
2. `Failing`: the most recently tried reading is `failed` or `post_unknown`, or `no_data` more than 24 h after it was due. This wins over earlier measures; the date of the last good one is shown. The next successful reading clears it.
3. `Measured`: a Snapshot taken in the window holds at least one declared Metric. Zero is a measure.
4. `Awaiting data`: otherwise.

With several adapters on a channel, the pair takes `Measured`, else `Failing`, else `Awaiting data`, else `Not measurable`.

A Production target and destination combines the states of its Mission types in this order, from best to worst: `Measured`, `Awaiting data`, `Failing`, `Not measurable`. It takes the **worst** among the Mission types published in the window, or, if none was, the **best** among its producible ones. `Measured` does not claim every Publication was measured.

**Closed loop:** every required phase is `Ready`, none is `Blocked`, there is at least one Production target and every target and destination is `Measured`. Approval or manual publishing does not open it. Automation is not a condition. Otherwise the page says what is missing and never presents the loop as closed.

## 8. Marketing Loop page

New Project page, in English. The Jobs page stays the view of all Jobs.

- Header: Project, configuration readiness, closed or not, phases ready, automation switch, blockers, next Strategic Review.
- One section per phase: operations, responsible Agent or integration, kind (Job, Mission, automatic step), trigger or recurrence, last and next execution, activity, missing elements.
- Actions: Run Now, history and errors (existing views), edit recurrence (existing), choose the Job of a single type, Start production, Cancel, settings.

## 9. Tickets

| # | Ticket | Depends on |
| --- | --- | --- |
| T1 | Phases, loop settings and chosen Job | — |
| T2 | Open the two strategy Job types | — |
| T3 | Producible content in planning | — |
| T4 | Planned Content cancellation and production record | — |
| T5 | Production Start, manual | T1, T3, T4 |
| T6 | Automatic Production Start | T5 |
| T7 | Planning after review | T1 |
| T8 | Turning automation on and off | T6, T7 |
| T9 | Readiness and feedback coverage | T1, T3 |
| T10 | Marketing Loop page | T5, T8, T9 |
| T11 | Template fixes for the loop | — |
| T12 | End-to-end validation | T2, T10, T11 |

### T1 — Phases, loop settings and chosen Job
- [ ] The Job type to phase mapping lives in one place in code.
- [ ] Settings are stored per Project with the defaults of §2 and survive restarts.
- [ ] A second Agent of a single type gets a `paused` Job; the chosen one is unchanged.
- [ ] Resuming a non-chosen Job is refused; choosing one pauses the previous; `source_ingestion` is unaffected.
- [ ] The migration changes no recurrence and no history, and handles duplicates as in §2.

### T2 — Open the two strategy Job types (ADR-098)
- [ ] A community package declaring `strategic_review` or `content_planning` installs outside self-hosting.
- [ ] It is refused, with the missing names, without the required Internal MCP tools and context provider.
- [ ] `source_ingestion`, `source_scoring` and `system` are still refused.
- [ ] A fixture third-party Strategy Agent completes a Review and a Content Plan once chosen.
- [ ] `TEMPLATE_DEVELOPMENT.md` documents both contracts; the CLI validator agrees, with a release if needed.

### T3 — Producible content
- [ ] A type with a required field that the default payload and Production Start do not fill is absent from planning formats and planning reads.
- [ ] The final payload is validated by the server with the creation form's rule; `0` and `false` are not treated as missing.
- [ ] A result, a draft edit or an approval naming it is refused with the field.
- [ ] The user can see why the format is unavailable.

### T4 — Cancellation and production record
- [ ] An approved, not started content can be cancelled; a started one cannot.
- [ ] A cancelled content leaves the Production target count and is shown as cancelled in the plan, not as upcoming in the calendar.
- [ ] Recipe deletion keeps started contents and its confirmation counts only the others.

### T5 — Production Start, manual
- [ ] "Start production" creates one Mission carrying everything listed in §5, linked both ways.
- [ ] Two concurrent starts create one Mission.
- [ ] Publication date is correct across both clock changes in a timezone that has them.
- [ ] No `publishAt` for a Publisher that cannot schedule, or for a Missed content.
- [ ] A Mission type with the Source context receives the Source in its `context.md`.
- [ ] A refused start records an explicit reason and writes no Mission.
- [ ] An invalid final payload is refused with the field named.
- [ ] After deleting the Mission, a manual start creates a new one and keeps the former in the record; with the Mission still there it is refused.

### T6 — Automatic Production Start
- [ ] A cron starts eligible contents only; approval inside the window starts at once.
- [ ] Nothing starts with automation off, after the date, or for excluded or cancelled contents.
- [ ] A failed start is retried until the date, then shown as Missed.
- [ ] Deleting the Mission of a content still inside its window, then running passes, turning automation off and on, and restarting, creates nothing.
- [ ] Repeated or restarted passes create nothing twice.

### T7 — Planning after review (ADR-099)
- [ ] A persisted scheduled Review starts one planning Run; replaying its completion starts none.
- [ ] Run Now Reviews, failures and memory conflicts start none.
- [ ] With a draft pending, one trigger waits and runs after the decision; a newer one replaces it; it expires at the next scheduled Review.
- [ ] The planning recurrence starts nothing while automation is on.

### T8 — Turning automation on and off
- [ ] The preview, exclusion and re-evaluation of §6 hold.
- [ ] Turning off drops the pending trigger and does not plan the same cycle twice (test the Monday 06:00 case).
- [ ] Existing Projects have automation off after upgrade.

### T9 — Readiness and feedback coverage
- [ ] Each state of §7 has a test, including a failure after earlier measures and a zero value.
- [ ] An adapter configured with no reading is never `Measured`.
- [ ] A loop with one unmeasured target is not closed.
- [ ] Reads are bounded, like the analytics reads of ADR-084.

### T10 — Marketing Loop page
- [ ] The content and actions of §8, following `docs/UI.md`; no internal term (see `GLOSSARY.md`, "What the user never sees").
- [ ] Missing elements link to where they are fixed.
- [ ] The Jobs page keeps every Job and action.

### T11 — Template fixes for the loop (Hub repositories)
- [ ] Every published publishing Mission type meant for the loop declares `analytics`.
- [ ] A required field that duplicates the Mission Brief is made optional (the MoneyPrinterTurbo `prompt`: its Recipe already generates the subject from the brief).
- [ ] Each changed Template has a version bump, and its Mission types are producible.

### T12 — End-to-end validation
- [ ] Two Projects configured independently run a full cycle: Review, plan, approval, production, approval, publication, reading, next Review.
- [ ] The next Review actually reads the collected Metrics: the analytics tool results in its Run's Trace contain the Publications of the cycle with the values collected, for its period.
- [ ] Settings, pending trigger and production records survive a restart mid-cycle.
- [ ] Documentation and glossary entries marked as target are updated to the implemented behaviour.
