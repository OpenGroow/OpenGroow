# ADR-099: A scheduled Strategic Review replaces the Content Planning recurrence

**Status:** Superseded by ADR-108. Amends ADR-086 (recurrence of Content Planning).

## Context

Strategic Review and Content Planning are independent Jobs, both provisioned weekly on Monday at 06:00 UTC, so a plan is normally built from the memory of the week before. Keeping the planning recurrence beside a completion trigger would plan twice.

## Decision

- While the chosen Strategic Review Job is active, the chosen Content Planning Job's recurrence is not read. It stays stored. Run Now still works. With the Review paused or absent, Content Planning follows its own recurrence.
- A **planning cycle** is one Strategic Review that was started by its recurrence and persisted. Persisting it records the cycle's pending trigger in the same mutation, keyed by the Review, so a repeated completion records nothing more. A Run Now Review, a failed Run and a memory conflict record nothing. "Started by its recurrence" is pinned on the Run and kept by its retries.
- The pending trigger waits while a draft Content Plan exists, a Content Planning or Standalone Run is in flight, or the chosen planning Job is paused.
- There is at most one: a newer cycle replaces it, and it expires at the next scheduled date of the Strategic Review.
- It is consumed when a Content Planning Run starts, or when the pass ends with nothing to run (targets met, no usable target, Agent inactive). Retries of that Run belong to the same cycle. A Planning period is always resolved when the Run starts, so it is never in the past.
- No switch enables this. Pausing the planning Job stops planning; pausing the Review gives planning its recurrence back, whose next date has moved on meanwhile.

## Considered options

- **Keep both.** Rejected: duplicate plans, or a draft that blocks the one built from fresh memory.
- **Order the two recurrences by time.** Rejected: a Review can run long or fail.
- **Drop the trigger when a draft is pending.** Rejected: a late decision would cost a whole week.

## Consequences

- If the active Strategic Review keeps failing, nothing is planned automatically; The Engine page says so.
