# ADR-100: Production Start creates the Mission of an approved Planned Content

**Status:** Proposed. Amends ADR-086 (approval creates no Mission; an approved plan is read-only), ADR-089 (a Source reaches a Mission again, only through a Planned Content) and ADR-090 (which Planned Contents a Recipe deletion takes).

## Context

An approved Planned Content leads nowhere: the user re-types it as a Mission. It holds a Production Recipe, a brief, destinations, sometimes a Source, and a day, but no time and no publication date. Some Mission types require a Source, and since ADR-089 nothing hands one to a Mission.

## Decision

- **Production Start** is OpenGroow code that creates the Mission of an approved Planned Content: automatically as soon as its Content Plan is approved, or on the user's action. It uses the ordinary Mission creation and its checks; there is no new Mission status. It is neither a Job nor a Schedule.
- The **publication date** is the planned day and time, both chosen by the planning Agent (the time is required, ADR-086) and editable until approval, in the Project's IANA timezone. The instant is computed and stored at approval (`publishAt`): a later change of timezone moves nothing, and screens show it in the current one. Only a content holding one starts automatically, so a content approved before this decision waits for the user. Timing insights come from the Strategic Review and the Strategic Memory; nothing optimises it apart.
- **Approve and schedule**: approving the deliverable of a Planned Content with a date to come also sends its dated publication. A passed date publishes nothing on its own.
- The Mission takes the Recipe (latest version, snapshotted), the brief, the title as name, the destinations and `payload.publishAt`; `autoPublish` is not set. If a destination's Publisher cannot schedule, `publishAt` is left out and publishing stays manual.
- **At most one Mission per Planned Content**, recorded on the content in the creating transaction. The record outlives the Mission: nothing automatic ever creates a second one. After the Mission is deleted, only the user can start the content again, and the record keeps the former start.
- Past the publication date, nothing starts automatically (**Missed**); a manual start then sets no `publishAt`.
- An approved content that has not started can be **cancelled**; it no longer counts against Production targets.
- A Planned Content's Source is passed to the Mission when its type declares the Source context. It is inspiration; the existing requirement of some Mission types is kept for now.
- A content that cannot be produced (a required input no existing mechanism resolves) is refused when it is planned and approved, and the final payload is validated again before the Mission is created. OpenGroow invents no value and adds no field mapping.

## Considered options

- **A Schedule per Planned Content.** Rejected: a Schedule is a recurrence the user owns.
- **A publication time set once for the Project.** Rejected: when to publish is a strategic choice per content; the user keeps the last word at approval.
- **A lead time before production.** Rejected: it delays work for nothing the user asked, and added a setting. The trade-off: a plan's contents are produced at once, from the context of that day, and only deleting or stopping a Mission takes one back.

## Consequences

- The Source context provider needs its data fetched from the Mission again.
- Deleting a Recipe must keep the contents already started.
