# ADR-110: Production services are called through the official MCP SDK, and Recipes carry no validation verdict

**Status:** Accepted (implemented by #435, #436 and #441, spec #434). Amends ADR-094 (and the OpenAPI adapter behaviour built on it).

## Context

OpenGroow reimplements the MCP client protocol by hand. Schema discovery and tool calls follow different rules (only discovery opens a session), and part of what a server returns on failure is lost. Separately, each Recipe Version holds a stored validation verdict against the production tool schema. That verdict has to be kept in step with a schema that changes on the service's side, can be wrong, and blocks or pauses work on the strength of a stale copy.

## Decision

### MCP client

- **The official MCP TypeScript SDK client is the only client.** The hand-written client is removed, not kept beside it. OpenGroow writes no backward-compatibility layer of its own: servers on older protocol revisions work through what the SDK provides natively.
- **The 2026-07-28 revision is preferred** when a server offers it.
- **Tool errors are preserved.** Everything the protocol returns on a failure reaches the Run, and the Agent when it writes again, after secrets are filtered out and its size is bounded. There is no error mapping in the Template manifest. The shared error envelope, when a server happens to use it, classifies a failure; it never filters what is passed on.
- **`validateTool` is removed** from the manifest contract. A production tool is responsible for checking its own arguments. OpenGroow does not compensate for a server that does it badly.

### Paid work

- **No automatic new execution when the service may already have started paid work.** The Agent is asked to write again only when it is certain nothing started: a local schema refusal, a protocol-level invalid-arguments refusal, or a refusal in the `validation` category of the shared envelope. A plain tool error fails the Run with the whole error; a manual Retry gives that error to the Agent.
- **A failed Job is retried only when the service declares the failure retryable**, within the existing limits. Resending the same arguments under the same idempotency key is unchanged.

### Recipes and tool schemas

- **No validation verdict.** No status, no button, no stored record. No Mission, Schedule or Planned Content is blocked for lack of a validation, and a schema change pauses nothing.
- **The tool schema is read at install and update, stored, and kept without expiry.** A Run in normal operation makes no discovery call.
- **On a refusal that may come from the schema** (local or from the service), the schema is read again once per Run, stored, and the refusal is evaluated again. Identifiable technical, authentication and quota errors do not trigger it. A Recipe is never declared incompatible, and a Schedule never paused, on a copy that may be stale. If the schema cannot be read, the Run fails as service unavailable.
- **A Custom Recipe is checked when it is saved**; a refusal is confirmed on a freshly read schema.
- **Before the Agent runs, only the Recipe's fixed values are checked.** Generated values and the service's own rules are checked afterwards.
- **A Schedule is paused** only when an incompatibility in the fixed values is confirmed on a fresh schema, with the reason. The user resumes it.
- **OpenAPI services behave like MCP services.** A changed contract no longer fails a Mission by itself. The protections on allowed destinations and operations stay.

## Consequences

- Services may make breaking changes. The Template maintainer answers for Bundled Recipes, the user for Custom Recipes.
- A new optional capability of a service stays invisible until an update or a refusal. A recent incompatibility can cost one Agent Run.
- A server without structured errors gets no automatic correction by the Agent, and its refusals cannot be attributed to the Recipe, so they pause no Schedule.
- An OpenAPI Mission follows the current address and method of the service.
- Nothing is in production: no migration.
