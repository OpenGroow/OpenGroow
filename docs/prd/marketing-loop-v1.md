# PRD — Marketing Loop V1

**Status:** Approved and implemented in this repository; the Template fixes in the Hub repositories (#363) and the end-to-end validation on two Projects (#364) are not covered by that. Decisions: ADR-097 to ADR-100. Terms: `docs/domain/marketing-engine.md`. The derived current cycle, `analysisDays` and the planning recurrence are replaced by Strategic Cycles (PRD `strategic-cycles`, ADR-108).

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

## 2. Configuration

The loop has no switch and no settings page: it operates when its Agents and Jobs are enabled, and human approvals stay. Each setting lives where it belongs:

| Setting | Where |
| --- | --- |
| Timezone (IANA) | Project settings; the browser's when the Project is created, UTC until one is saved |
| How often each work runs | its Job |
| When each content is published | the Content Plan: day and time chosen by the planning Agent, editable until approval, 09:00 if it gave none |
| Chosen Job per single type | The Engine page; see below |

Single types: `strategic_review`, `content_planning`, `source_enrichment`, `source_scoring`. The initial choice is an active compatible Job if there is one, and it keeps its current state. A later one is created `paused`. Resuming a Job that is not chosen is refused with a pointer to the Marketing Loop page; choosing it there pauses the previous one. Run Now stays available on any Job. The single-Enrichment-Agent refusal of ADR-095 is unchanged.

Migration: existing schedules, states and histories are kept, with **one exception**: where a Project already has several active Jobs of a single type, one is chosen (the oldest active one), the other active ones are **paused**, and the page says so. A paused Job is chosen only if none of the type is active.

## 3. Planning after review (ADR-099)

Only the cases below need stating beyond the ADR.

- The Strategic Review Run pins whether its recurrence started it. A pass that consumes a Run Now claim is manual.
- A persisted Review with an unchanged memory still triggers.
- A planning Run that fails after its tries is not retried by the loop; the user uses Run Now.
- While the chosen Strategic Review Job is active, the Jobs page shows "After the Strategic Review" instead of a next date for the chosen planning Job.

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

**Data.** `plannedContents`: status gains `cancelled`; new `plannedTime`, `publishAt` (set at approval), `production` (`startedAt`, `missionId`, `trigger: automatic | manual`), `startError`, `cancelledAt`. `missions`: new `plannedContentId`.

**Eligibility (automatic).** Content `approved`; no `production`; `publishAt` set and `now < publishAt`. Approving a plan therefore starts it at once; the Runs queue like any other (one active Run per Project).

**Publication date.** The planned day and time in the Project's timezone, computed and stored at approval. A local time skipped by a clock change moves forward; a repeated one takes the first occurrence. A later change of timezone moves nothing approved, which is then shown in the new one; the date stays editable on the Mission.

**Approve and schedule.** Approving the Mission of a Planned Content whose `publishAt` is to come also sends the publication, dated, to the Publisher. Once the date has passed nothing is sent: the Mission stays `approved` for the user to publish. A failed send leaves it `approved` with the error.

**Mission.** Template and Mission type from the Recipe target; default payload plus `publishTargets` and `publishAt`; brief, name from the title; Recipe snapshot; no `autoPublish`. If any destination belongs to a Publisher that cannot schedule (`scheduling: false`), the Mission gets no `publishAt`: publishing stays manual, and the Mission shows the planned date with "Publish manually".

**Idempotency.** The check of `production` and the insert are one mutation, for automatic and manual starts alike.

**Production record.** Deleting a Mission leaves the content and its `production` record untouched, so the content is never automatically eligible again, whatever the date or settings. It is shown as "Mission deleted" and, being started, cannot be cancelled. "Start production" is then offered again: it is refused while the linked Mission exists, applies the same date rules as any manual start, and writes the new `missionId`, `startedAt` and `trigger`, moving the former ones to `production.previous`.

**Failures.** A refused creation rolls back the attempt (nested mutation), records `startError` and is retried on each pass until the publication date. The reason is shown with a link to where it is fixed (Agent, Publisher, Recipe, Template update). Once the Mission exists, its failures are the Mission's own.

**Source.** `mission.sourceObservationId` is set and the context provider reads it. A deleted Source blocks a type that requires one, and is ignored otherwise.

**Manual actions.** "Start production" on any approved, not started content, also after the date (no `publishAt`). After its Mission is deleted, see **Production record**. "Cancel" on any approved, not started content.

**Recipe deletion** keeps contents that have a `production` record.

## 6. Stopping production, and upgrading

- There is no global switch. Before approval, a content is removed from the draft. After it, a Mission that is queued is deleted and one that runs is stopped; neither is created again. A content whose start was refused is cancelled. Nothing pauses a queued Mission.
- Contents approved before production started at approval have no `publishAt`: they are never started automatically, and the user starts or cancels them.

## 7. Readiness and coverage (derived on read, never stored)

**Configuration readiness**, per phase: `Ready`, `Incomplete` (a required element is missing, named), `Not configured` (optional phase). **Activity**, per phase, separately: `Running`, `Waiting` (approval or dependency), `Blocked` (an error needs action), or none. There is no `Disabled` status.

**Feedback coverage**, per (publishing Mission type, destination), over the `analysisDays` window of the chosen Strategic Review Job (30 days if none). Evaluated per linked Analytics Adapter, in this order:

1. `Not measurable`: the Mission type declares no `analytics`, or the channel has no linked and connected adapter.
2. `Failing`: the most recently tried reading is `failed`. A `no_data` reading does not count, however late: the service answered, it has nothing (Search Console has no rows for a page Google never showed). A `post_unknown` reading does not count: the post was deleted at the service, it is gone, not failing to be read. This wins over earlier measures; the date of the last good one is shown. The next successful reading clears it.
3. `Measured`: a Snapshot taken in the window holds at least one declared Metric. Zero is a measure.
4. `Awaiting data`: otherwise.

With several adapters on a channel, the pair takes `Measured`, else `Failing`, else `Awaiting data`, else `Not measurable`.

A Production target and destination combines the states of its Mission types in this order, from best to worst: `Measured`, `Awaiting data`, `Failing`, `Not measurable`. It takes the **worst** among the Mission types published in the window, or, if none was, the **best** among its producible ones. `Measured` does not claim every Publication was measured.

**Closed loop:** every required phase is `Ready`, none is `Blocked`, there is at least one Production target and every target and destination is `Measured`. Approval or manual publishing does not open it. Otherwise the page says what is missing and never presents the loop as closed.

## 8. The Engine page

New Project page, in English, labelled "The Engine": the marketing engine as a whole. The Jobs page stays the view of all Jobs, and is where they are run, scheduled and troubleshot.

- Learn at the centre, as the intelligence core, with the six other Loop phases around it, each with one result and its state (operational, incomplete configuration, blocked, waiting for approval, not configured).
- The operating loop reads Plan → Produce → Distribute → Measure → Learn → Plan; research (Discover → Understand → Learn) feeds Learn from outside.
- One reporting window for every result: the current Strategic Cycle, derived (never stored) as the time since the latest successful scheduled Strategic Review, else the rolling analysis period. Current operational states are independent of it. Produce counts approved outputs (published or not), and analyses count by when they ended; items recorded without a date are left out, and the page says so when the window provably holds some. Feedback coverage keeps the analysis period of §7.
- A summary of the selected phase, results before configuration: what needs the user in plain words under its title (raw errors stay on the Jobs, Mission and Analytics pages), key figures, results particular to the phase, the Agents and integrations that power it, and a link to its business page. Metrics of different Analytics Adapters are never combined, and a figure nothing was read for is not shown as zero.
- Header: the current cycle and an issues indicator, opened on demand. The Learn summary shows the schedule of the Strategic Review and the next one, with a link to its Job.
- Actions: choose the Job of a single type. Starting and cancelling a content stay on Content Plans.

## 9. Tickets

Sub-issues of #353. Each issue holds its acceptance criteria.

| Issue | Ticket | Blocked by |
| --- | --- | --- |
| #354 | Marketing Loop page, settings and chosen Job | — |
| #355 | Third-party Strategy Agents | #354 |
| #356 | Plan only producible content | — |
| #357 | Cancel a Planned Content and keep production records | — |
| #358 | Start production by hand | #354, #356, #357 |
| #359 | Automatic Production Start | #358 |
| #360 | Content Planning after a Strategic Review | #359 |
| #361 | Loop phases view | #359, #360 |
| #362 | Feedback coverage and closed loop | #361 |
| #363 | Template fixes for the loop (Hub repositories) | — |
| #364 | End-to-end validation on two Projects (human) | #355, #362, #363 |
