# PRD — Source Intelligence V1

**Status:** Approved after an audit of the code, not implemented. Priority P0, pre-launch. Decisions: ADR-101, ADR-102. Terms: `docs/domain/marketing-engine.md`. Making a Source optional for production is split into [optional-production-source.md](optional-production-source.md), also P0.

## Goal

OpenGroow collects, understands and explores external marketing observations without Source Scoring. Users find posts with interesting performance from objective metrics and rates. They read, and can correct, what the Enrichment understood about a post. A Source is a marketing observation, not a candidate for replication.

## Principles

- Remove Source Scoring and its dead code entirely. No qualitative or composite score replaces it.
- Performance is objective and deterministic, and missing is never zero.
- Relevance is decided when a Source is collected, by the discovering Agent or by the user, not measured afterwards.
- The qualitative intelligence can be edited by the user. Creative Families stay as they are.
- No new Job, Agent, LLM execution, context provider or infrastructure, and no defensive mechanism without a concrete need. Remove code, reuse existing mechanisms.

## 1. What the audit found

| Question | Finding |
| --- | --- |
| Scores that exist | `scoring.productFit`, `replicability` and `creativeStrength` (rubric, LLM), plus `engagementScore`, `rawEngagementScore` and `replicationScore` (daily job). |
| Still generated | Only the three rubric scores, by the `source_scoring` Job (`score_jobs.ts`, `source_scoring.ts`, cron `score-job-tick`). |
| Dead code | `observations_scoring_daily.ts` and `observations_ranking.ts` (no cron), and `pickTopEligible` / `MIN_REPLICATION_SCORE`. Only old Sources have a `replicationScore`. |
| Consumers | `list_sources` (Content Planning) orders by `replicationScore`. `list_generation_sources` (Recipe Generation) offers `sort: score` and `minReplicationScore`. The Sources page has a Scored tab and Highest score as default sort, a Score badge, a Not scored yet tab and a Scored stepper step. The Source detail has a Score badge and Scoring details. |
| Eligibility | None: scores only order and filter. |
| Removal | No compatibility layer needed. A Job type without a runner creates no Job (precedent: `source_routing`, ADR-089), and the internal MCP server ignores unknown arguments. |
| Raw metrics | `viewCount`, `likeCount`, `commentCount`, `shareCount` and `saveCount` in `analysis` (social Source types). There is one observation per post: deduplication by `originKey` means a post is never collected again. The observation date is `capturedAt`. No field holds the original publication date. |
| Rates | None exist. A weighted rate exists only inside the dead code. |
| Missing vs zero | Preserved: `engagementCountsOf` and `metricsOf` return absent or `null`. |
| Global sort | Impossible today: `analysis` cannot be indexed, and every filter and sort of the Sources page runs in the browser on loaded pages. |
| Enrichment wording | `marketing.reproducibleElements` and the "Observation Production Source" context section still speak of replication. Only labels and instructions change; the keys stay. |
| Enrichment inputs | The Enrichment run file carries the stored `analysis`, metrics included. It has no Brand Core (it is a Job). |
| Missions requiring a Source | All four production Mission types declare `observation-production-source` (MoneyPrinterTurbo, OpenMontage, visual-social carousel and single). A Planned Content needs a `sourceId` for each of them. This is a legacy assumption, handled by [optional-production-source.md](optional-production-source.md). |
| Discovery | Only Social Engagement collects automatically: a Source is a post it liked or commented on, chosen from `likeWhen` / `avoid` / `commentWhen` and its classifier. Its Missions already receive the Brand Core, which `engage.md` never mentions. |
| Packages | `@opengroow/source@1.4.1` (pinned): `source_scoring` is its only Job type. `@opengroow/strategy`: `content-planning.md` mentions the Replication Score. Enrichment and Social Engagement (private): instructions only. |

## 2. Source Scoring removal (ADR-101)

- Remove `source_scoring` from `JOB_RUNNERS`, `RESERVED_JOB_TYPES`, `SINGLE_JOB_TYPES` and the phase map in `protocol/marketing-loop`, `loop_phase_jobs` (Understand), the job labels and display order, and the scoring branches of `runs.ts`, the reconciliation and the dispatcher.
- Delete `score_jobs.ts`, `source_scoring.ts` (move `hasUsableMarketing` to `source_schema.ts`), `observations_scoring_daily.ts`, `observations_ranking.ts`, `apps/dashboard/src/lib/source-score.ts` and their tests.
- No score is shown anywhere, historical ones included.
- Installed Template versions that declare `source_scoring` keep loading and create no Job.

## 3. Source Performance (ADR-102)

- `sourcePerformanceOf(analysis)` is the only computation. It reuses `engagementCountsOf` and returns `{ views?, likes?, comments?, shares?, saves?, engagementRate?, shareRate?, saveRate?, commentRate?, likeRate? }`.
- Rates exist only when `views > 0` and their count is known. The Engagement Rate is strict: `(likes + shares + comments + saves) / views`, only when all four are known. Values are fractions, never capped.
- It is written whenever `analysis` is written: `insertSource`, `writeAnalysis` and manual submission. A migration fills existing Sources.
- Readers (dashboard, Creative Family statistics, MCP tools) read `performance`. `metricsOf` is replaced.
- **The Enrichment reads the counts but does not change them.** A count already stored is kept by `writeAnalysis`, whatever the Enrichment returns. A count not stored yet may be filled, only by copying it from the analysis output: for a manual submission, that output is where the counts come from. The Enrichment never estimates a count, and never writes `performance` or a rate.

## 4. Source exploration

- **All Sources** is the single list. Processing status is a filter, not tabs. An un-enriched Source with metrics is listed.
- **Sorts** (descending only, missing values last): Recently collected (default), Most viewed, Highest Engagement Rate, Highest Share Rate, Highest Save Rate. There is no publication date sort or filter in V1.
- **Views stay visible**: every row shows its view count, whatever the sort, so that a rate is read against its audience size.
- **Filters on the server**: status, platform, Agent. Each sorted page is bounded by `maximumRowsRead` and `maximumBytesRead`. A short or empty page with more to load is never shown as "no results".
- **Search**: a `searchIndex` on `marketing.summary` with the same filters, ordered by relevance. Search limits pages to four results because Convex search indexes do not enforce the sorted-page budgets and a Source can be up to 1 MiB. The sort is disabled while searching, and the field says it searches summaries.
- **Creative Family pages** use the same sorts and filters on their Sources.

## 5. Source detail

In this order:

1. **Original content**: media, link, account, platform, caption.
2. **Performance**: the counts and the rates available, with the date they were observed ("Observed on …", from `capturedAt`), and a note that these are observations, not a quality score.
3. **Audience and messaging**: summary, audiences, problem, intent, emotions, topics.
4. **Creative intelligence**: the Source Analysis (hook, creative mechanic, structure, pacing, narrative structure, payoff, CTA, creative features), content patterns, **Reusable creative principles** (`reproducibleElements`), topic-specific elements (never to reuse), and the Performance Hypothesis.
5. **Technical**: ingestion, enrichment and raw data, collapsed.

The Creative Family assignment stays. The sections only reorganize existing data. A section with no data is not shown.

## 6. Editable intelligence (ADR-101)

- The marketing representation, `performanceHypothesis` included, can be edited from the Source detail. `sources.correctMarketing` validates the edit with `marketingSchema`, writes it in place and adds the field names to `correctedMarketingFields`.
- `writeAnalysis` leaves those fields out of what it merges. Every other field keeps being updated.
- A correction may not leave the marketing representation empty (`hasUsableMarketing`).
- No history, no restore, no mandatory review. Consumers read `marketing` as before.
- Source Analysis fields (hook, creative mechanic, pacing, narrative structure) are not editable in V1. That is a separate ticket.

## 7. Performance Hypothesis

- `marketing.performanceHypothesis` is optional prose, bounded like the other prose fields. It is written by the existing Enrichment from what it analysed and from the stored metrics.
- It names the factors that may have contributed to the observed performance, phrased as a hypothesis.
- It is not written when there are no metrics to explain. No new Job and no extra LLM call.

## 8. Planning and Recipe Generation

- **`list_sources`**: newest captured first, `replicationScore` and `scores` removed, `performance` added as data. Its description says these are observations, not a ranking.
- **`list_generation_sources`**: the Sources stay those the user selected, newest first. `sort` and `minReplicationScore` are removed from its schema and from the reader. An Agent that still sends them is ignored, because the server does not validate arguments against the advertised schema. No compatibility code is kept.
- Strategic Review has no scoring dependency, so it does not change.

## 9. Discovery quality (no Core change)

- **Social Engagement instructions** (`engage.md`, `sources/*.md`): judge relevance against the Brand Core already in the context (product, positioning, audience, topics and problems, creative opportunities) and the performance signals the post shows. A post may be kept for its creative interest without a direct product link. `relevanceReason` names that link or that interest.
- **Help texts** of `likeWhen` and `avoid`: say the same.
- No new score, provider or Job.

## 10. Marketing Loop

Understand holds only `source_enrichment`. The single Job types are `strategic_review`, `content_planning` and `source_enrichment`. Readiness, blockers, the Engine page and the Jobs page lose every scoring entry. No other scheduling changes.

## 11. Migration and deployment

| Step | What | Gate |
| --- | --- | --- |
| A1 | Deploy T1 (reads removed). | — |
| A2 | Deploy T2 and run `migrations:runAll` (automatic during bootstrap). It blocks queued scoring dispatches, queues durable cancellations for in-flight sessions, deletes scoring Jobs and Runs in bounded transactions, drops the Marketing Loop choice, and clears stored scores and claims. | It can run again with no further effect. |
| A3 | Deploy T4. `backfillSourcePerformance` writes `performance` on every Source. It is independent of A2 and runs even where A2 already has. | It can run again with no further effect. |
| V | Verification queries per deployment: no Source with `scoring` or `scoreMissionId`, no `source_scoring` Job, no Marketing Loop choosing one, no Source whose `analysis` has a count but no `performance`. | All four at zero. |
| B | Deploy T8: remove `scoring`, `scoreMissionId` and `chosenJobs.source_scoring` from the schema. | V passed on every deployment. |

Scoring cancellations use the existing OpenClaw cancel command. Deploy the matching runtime worker and Gateway so the cancel also blocks any late dispatch for the same session. Cancellations are queued before bootstrap finishes and delivered when the Broker and runtime are available.

Preserved: Sources and their enrichment, raw metrics, Creative Families, Recipes, Missions, Content Plans, and every other Job and its schedule.

## 12. Tickets

| # | Ticket | Depends on |
| --- | --- | --- |
| T1 | Stop reading Source scores: MCP tools, dashboard, stepper, tool descriptions | — |
| T2 | Retire the `source_scoring` Job and its dead code, with the `retireSourceScoring` migration | T1 |
| T3 | Release `@opengroow/source@1.5.0` without scoring, update the pin, and update `@opengroow/strategy` wording | — |
| T4 | Source Performance projection, backfill and indexes; MCP rows carry `performance` | T2 |
| T5 | Sources exploration (All Sources, server-side filters, sorts, search, bounded pages) and the Source detail redesign | T4 |
| T6 | Editable marketing representation and Performance Hypothesis, with the Enrichment package instructions | T5 (UI) |
| T7 | Social Engagement discovery instructions and help texts | — |
| T8 | Remove the score fields from the schema | T2, T4, V |
| T9 | End-to-end validation on existing Projects | all |

Separate: Optional Production Source (P0), publication metadata at ingestion, separating engagement from collection, editable Source Analysis fields.

## 13. Non-regression tests

- A new Source is ingested and enriched to `ready` without any scoring Job. An installed 1.4.1 manifest creates no `source_scoring` Job.
- Both migrations can run again with no further effect. They keep the other Jobs, `chosenJobs`, Creative Families and Content Plans, and cancel an in-flight scoring Run.
- An Enrichment that returns a different count for one already stored leaves it unchanged; one that returns a count not yet stored fills it.
- `sourcePerformanceOf`:
  - zero and absent stay distinct;
  - `views` of 0 or absent gives no rates;
  - one missing interaction gives no Engagement Rate but keeps the other rates;
  - a rate above 100 % is kept;
  - it is recomputed when an Enrichment rewrites counts.
- **Sorting**: covers every page, missing values come last, and filters combined with a sort hold. Short pages continue until done, and an empty page that is not the end does not show "no results".
- **Search**: it respects the filters, and the sort is disabled while it is active.
- **Corrections**: a corrected field survives a new Enrichment and a retry; an uncorrected field is still updated; a correction emptying `marketing` is refused.
- **MCP**: `list_sources` is ordered by capture date and carries `performance`. `list_generation_sources` ignores `sort` and `minReplicationScore`.
- **Marketing Loop**: Understand shows only Enrichment, and no readiness or blocker mentions scoring.
- Creative Families, their statistics, Recipe Generation from selected Sources, Content Planning and Production Start behave as before.

## Out of scope

A Source Review or marketing intelligence Agent; any replacement score; automatic Creative Family classification; Source-to-Recipe automation; creator history; outlier detection; Strategic Review V2; Content Planning or Recipe intelligence; publication date; sorts other than the five above; editing Source Analysis fields.

## Definition of success

OpenGroow collects, enriches and explores Sources with no scoring step and no scoring code. The Sources page sorts and filters the whole library by collection date and objective performance, and never shows a quality score. A user can correct what the Enrichment understood, and the correction survives the next Enrichment. Creative Families are curated reference collections as before. The Marketing Loop's Understand phase is Enrichment only.

Making a Source optional for production is **not** delivered by this PRD: until [Optional Production Source](optional-production-source.md) ships, a Planned Content of the current production Mission types still references a Source.

**OpenGroow observes performance, understands content and learns from the market. It does not give external content a universal quality score.**
