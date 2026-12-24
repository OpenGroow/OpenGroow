# Skipping a Mission

**Status** Accepted. Extends ADR-108 and ADR-109.

A Mission can end deliberately when no suitable opportunity exists. Marking it `done` would count an unmet objective as achieved. Marking it `failed` would mix editorial decisions with errors. Use the terminal Mission status `skipped` and preserve the decision in history.

An Agent may return `{"status":"skipped","skipReason":"no_compatible_keyword","summary":"No candidate matches the brief."}` only when the Mission type declares that code in `skipReasons` with a label. The summary is required. An operator can also choose **Skip** and optionally explain why.

Show **Skipped** with a neutral badge, actor and reason in filterable history. Remove the Mission from active work without a failure alert or automatic retry. A manual Retry keeps the Brief, Recipe and history, clearing intermediate results and retry counters.

For a Strategic Cycle, retain the approved Planned Content as an Unmet target, counted separately from failures. Seven publications, two skips and one failure among ten targets yield 70% attainment. Do not schedule a replacement automatically.

## Execution and history

An accepted Agent Skip completes the Run with a `skipped` RunResult and sets the Mission to `skipped`. Keep the existing Run statuses. An External Job reporting `skipped` still follows the Template's polling contract. In particular, a skipped planning job can resume the Mission to try another query.

Operators can skip Missions in `todo`, `failed`, `blocked`, `to_validate` or `cancelled`. Stop an in-progress Mission first. Refuse Skip if a Publication is pending, being sent, scheduled or published. Preserve previous Runs and any deliverable awaiting review, both in history and on the MCP. Skip triggers no publication.

Skip affects one occurrence. Future Schedule occurrences proceed normally. Existing failed Missions keep their status until an operator acts.

## SEO Template

Try a compatible alternative when possible. When none fits the Brief the user approved, the Agent does not skip: giving up on it is the user's decision. The Template declares `no_compatible_keyword`, `no_viable_keyword`, `unsupported_content_type` and `format_not_allowed` as blockers, and the Agent ends the Run with `blocked_external`. The operator then retries or skips the Mission.

`skipReasons` and the `skipped` RunResult stay available to a Template that wants its Agent to decide.

An unavailable MCP or incomplete Editorial Profile remains a failure. The first keyword batch awaiting human validation remains blocked.
