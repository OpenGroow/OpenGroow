# ADR-111: Background work of an MCP service is followed through MCP Tasks

**Status:** Proposed (issue #443). Amends ADR-094 (asynchronous production) and ADR-110.

## Context

A Template names a status tool for each background job of an MCP service (`poll.tool`, `externalJobsByMissionType.*.mcpTool`), and OpenGroow calls it until the job ends. The 2026-07-28 revision of the protocol replaces such tools by Tasks: the tool returns a task, read with `tasks/get`, and with `tasks/result` once it has ended. A service that moves to that revision retires its status tools, and a Template that still names one fails with "Tool not found". All the MCP services of the hubs move to the revision.

## Decision

- **An MCP service's background work is followed through its Task, and only so.** The status tool format is removed from MCP services, not kept beside Tasks. OpenGroow writes no compatibility layer for it.
- **A Template says nothing about the lifecycle but where the result is.** `async` has no `poll` (no status tool, field, or success and failure values) and no result tool: the protocol defines the states and `tasks/result` returns the result. The Artifact Outputs stay declared and are read in that result.
- **OpenGroow polls.** The client has no event stream, so it reads `tasks/get` at the interval the service gives, within OpenGroow's own bounds, and its overall budget stays the ceiling. A task that outlives its time-to-live ends the Run.
- **A task that is `failed` or `cancelled` fails the Run with the service's message; `input_required` fails it with that reason** (a Run answers no request, ADR-110).
- **The Agent never reads a Task.** For an External Job the Agent starts the tool and writes the task identifier in its result, and OpenGroow follows it. This holds only if what OpenClaw gives the Agent and the service's rules let OpenGroow read a task another client created: a spike settles it before the code is written, and the decision is amended if it fails.
- **OpenAPI services keep their declared polling:** they have no Tasks.

## Considered options

- **Keep status tools beside Tasks.** Rejected: each service would keep a tool its own protocol revision retires, and OpenGroow would carry two ways to follow a job for nothing.
- **Let the Agent read the Task.** Rejected: the Run would depend on the model polling reliably, and it costs tokens for each read.

## Consequences

- Every Template of an MCP service that polls loses its `poll`, and every such service must serve Tasks first. The order is: service, then Template, then the OpenGroow release that removes the status format.
