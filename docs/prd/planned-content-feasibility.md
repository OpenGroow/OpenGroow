# PRD — Feasibility Check of Planned Contents

**Status:** Reviewed (grilling closed 2026-12-16). Decision: ADR-111 (amends ADR-086, ADR-100, ADR-108). Terms: `GLOSSARY.md`.

## Problem

A Planned Content can be impossible to produce, and nobody learns it before the Mission fails. Seen with `create_article`: the Mission holds no keyword, so the Agent takes the best-ranked one, unrelated to the Brief; and the search results of a keyword may not suit an article, which the production service only finds while planning it.

## Goal

A draft holds contents the production service has already planned, and production reuses that planning.

## User stories

1. I see the draft once its contents are checked and the refused ones replaced. Until then The Engine says the preparation is checking.
2. A checked content shows the service's summary; an unchecked one says so, with the reason.
3. A decision with no feasible content says so.
4. When nothing is feasible, the preparation fails and lists the reasons.
5. I edit a title or Brief: the content is checked again and Approve waits. If refused, the previous version comes back with the reason.
6. The Mission of a checked article is generated from the planning I approved.

## Template contract

```yaml
missionTypes:
  - type: create_article
    payload: '{"keyword":"","keywordId":"","articlePlan":null}'
    feasibility:
      server: seo-mcp
      mcpTool: check_article_feasibility
      statusTool: get_article_feasibility_status
```

| Tool | Input | Output |
| --- | --- | --- |
| `mcpTool` | `{ key, title, brief, taken }` | `{ runId }` |
| `statusTool` | `{ runId }` | `{ status: "running" \| "completed" \| "failed", output?: { feasible: boolean, summary: string, payload?: object } }` |

`key` identifies the content and its text: the same key returns the same run, unless that run failed or could give a payload now in `taken`, which opens a new one. `taken` lists the payloads already given to other contents of the plan, so that the service does not repeat them.

## Behaviour

- Order: planning result, checks, one replacement round for the infeasible ones, their checks, then the draft. A content dropped at the end is not stored; its reason stays in the Run History.
- Checks of one plan and Mission type run one after the other, because of `taken`.
- A call that fails transiently (timeout, network, 5xx) is made again, twice at most in a row.
- A failed call, an invalid answer, an undeclared `payload` key or a check still running after 15 minutes makes the content `unchecked`. An `unchecked` content does not trigger a replacement.
- The replacement request gives the Strategy Agent each refused content with its reason. A replacement keeps the decision and Content Type. A replacement Run that fails drops the refused contents.
- A decision other than `drop` may end without content; the Strategic Review assesses it `not_executed`, as it already does.
- After a user edit, approval is refused while the check runs. Changing the Recipe does not check again.
- A result for a text that has changed, or for a superseded plan, is ignored.
- Production Start merges the stored `payload` over the Mission type's defaults.
- Manual and scheduled Missions are not checked.

## Changes by repository

**OpenGroow**
- Manifest: the `feasibility` declaration and its validation.
- Planning preparation: the checking step, the replacement round, the draft made visible only afterwards.
- `plannedContents`: check state, summary, payload, and the previous version during a user edit.
- Start and poll of the checks with the Project's MCP credentials.
- Decision rule: a decision may be left without content.
- Production payload, approval rule, The Engine and Content Plan review UI.
- `TEMPLATE_DEVELOPMENT.md` and domain docs.
- To verify first: the Mission payload accepts an object value such as `articlePlan`.

**seo-mcp**
- `check_article_feasibility` and its status tool: choose a keyword from the Brief, preferring one of the inventory with no article and not in `taken`, adding one otherwise; run the planning of `plan_article`; return `payload: { keyword, keywordId, articlePlan }`.
- While the first keyword batch awaits validation, the check fails, so contents are `unchecked`.

**SEO Template**
- Declare `feasibility` and the three payload keys.
- With `payload.articlePlan`, call `generate_article` directly, without `plan_article` or `list_keywords`. A refusal ends the Mission as `failed`.

**Strategy Template**
- Handle the replacement request.

## Safety net, shippable first

Needed for unchecked contents and manual Missions:

- the SEO Template picks a keyword that matches the Brief, never merely the best-ranked one, and passes the Brief as `missionContext`;
- with no article possible it ends `failed` with the service's explanation, never `success` or `needs_human_review`;
- OpenGroow's refusal message tells the Agent that `failed` is accepted.

## Acceptance

- A plan with one infeasible article gets a replacement; if that is refused too, the draft holds neither.
- With the production service stopped, contents are `unchecked`, the draft appears and can be approved.
- The Mission of a checked article generates without planning again.
- Two articles of one plan never share a keyword.
- A Template without `feasibility` behaves as today.
