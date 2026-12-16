# ADR-111: Background work of an MCP service is followed through MCP Tasks

**Status:** Proposed (issue #443). Amends ADR-094 (asynchronous production).

## Context

A Template names a status tool for each background job of an MCP service (`poll.tool`, `externalJobsByMissionType.*.mcpTool`), and OpenGroow calls it until the job ends. The 2026-07-28 revision moves Tasks out of the core into the `io.modelcontextprotocol/tasks` extension: a client declares the extension on each request, the server alone decides to answer `tools/call` with a task (`resultType: "task"`), and the client reads it with `tasks/get`, which holds the final result inline (there is no `tasks/result`). A service that moves to that revision retires its status tools, and a Template that still names one fails with "Tool not found". Not every service has Tasks: services OpenGroow does not own keep their status tools, while the services of the hubs all move to Tasks.

## Decision

- **A service's background work is followed either by status tool (`poll`, as today) or by Task.** Both are valid ways to declare it, and a Template uses one of them, never both. Neither is a compatibility layer: a service without Tasks has no other way to be followed.
- **A Task needs no lifecycle in the Template.** `async` without `poll` and without a result tool means "followed by Task": the protocol defines the states and the task's `result` field holds the result. The Artifact Outputs stay declared and are read in that result.
- **OpenGroow declares the extension on every call of a tool that may run in the background**: a server must not return a task to a client that did not, and answers `-32021` when it cannot serve the call otherwise. The SDK client has no Tasks runtime (2.5.0): the client registers the extension itself.
- **OpenGroow polls.** The client has no event stream, so it reads `tasks/get` at the interval the service gives, within OpenGroow's own bounds, and its overall budget stays the ceiling. A task that outlives its time-to-live ends the Run.
- **A task that is `failed` or `cancelled` fails the Run with the service's message; `input_required` fails it with that reason** (a Run answers no request, ADR-110).
- **The Agent never reads a Task.** For an External Job the Agent starts the tool and writes the task identifier in its result, and OpenGroow follows it. This holds only if what OpenClaw gives the Agent and the service's rules let OpenGroow read a task another client created: a spike settles it before the code is written, and the decision is amended if it fails.
- **OpenAPI services keep their declared polling:** they have no Tasks.

## Considered options

- **Tasks only, status tools removed.** Rejected: services OpenGroow does not own have no Tasks, and would no longer be usable.
- **Let the Agent read the Task.** Rejected: the Run would depend on the model polling reliably, and it costs tokens for each read.

## Consequences

- The Templates of the hubs' services drop their `poll` once the service serves Tasks: the service first, then its Template. OpenGroow needs no release step to remove anything.
