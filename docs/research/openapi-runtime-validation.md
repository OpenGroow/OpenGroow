# Native OpenAPI runtime validation

Compatibility probe for #294 and service contract observations for #295 (parent #293).

## Dependency decision

Retain `swagger-client` 3.39.0. An actual internal Convex Node action, deployed to the existing local development backend, completed the following checks on Node v24.15.0:

- OpenAPI 3.1 document loading and local schema reference resolution.
- Operation execution by `operationId` against a controlled HTTP endpoint.
- Path parameter escaping, query serialization and JSON request/response bodies.
- OpenAPI header API-key and HTTP bearer credential injection.
- AbortSignal cancellation of an outstanding HTTP request.

The probe uses a temporary in-process HTTP server, dummy credentials and a bounded abort. It writes no database records. Run `openapi_probe_node:run` using the Convex CLI against a development deployment after deploying the functions. The result reports the actual Node version and a retain decision only if all assertions pass. This evidence applies to the tested deployment runtime; repeat the action in another target runtime before its rollout.

## Real service observation

A real direct REST video task completed using a local three-second test material and an explicit short script. One creation request returned a task identifier at `/data/task_id`; subsequent task polling returned `/data/state` equal to `1`, progress `100`, and one video at `/data/videos/0`.

The video path returned by this service configuration was relative (`/tasks/<task-id>/final-1.mp4`). Resolving it against the configured service base URL produced a retrievable MP4. A range request returned HTTP 206 with `Content-Type: video/mp4` and an MP4 `ftyp` signature. The internal `openapi_probe_node:readMedia` action independently retrieved these bytes from the Convex Node runtime used for Publisher execution.

A Template therefore needs a configured public base URL when its service returns relative artifact paths. That base URL must be accessible to both the Review browser and the Publisher runtime. The initial probe did not establish browser playback or complete publication. Subsequent owner testing confirmed the working production and Review flow; the local deployment now records a completed native Run with an Artifact and a Mission awaiting Review (`to_validate`). No Publication is recorded for this Mission yet, so publication to an authorized standard Publisher destination remains the outstanding acceptance check for #299. No real credentials, deployment identifiers, task identifiers or service URLs are stored here.

## Integrated adapter validation

The integrated adapter discovered the real service's full OpenAPI 3.1 document with its create, task-poll and health operations selected. Its actual health operation returned the expected JSON success value through `swagger-client`. The integrated functions deployed successfully to the local development Convex backend after review fixes.

Deterministic HTTP lifecycle tests cover submission, persisted Job identity, polling path/query arguments, Review Artifact creation, approval and publication through the standard Publisher with the same media URL, uncertain POST protection, persisted bounded `Retry-After`, and Recipe validation staleness when only the execution route changes. These tests use controlled endpoints and Publisher fixtures; they do not establish publication to a real destination.

## Manual workflow follow-up

The HTTP-only Template was exercised with ComfyUI selected in its Recipe. The service returned a relative media path, resolved using `publicBaseUrl`. The owner reported successful operation after the runtime fixes. Authoritative local state confirms the latest Run completed with an Artifact and its Mission reached Review. No real Publication was present at this check.

Follow-up fixes cover HTTP-only profiles without a redundant `mcpServers` list, strict `parameters` Recipe files with migration of stored packages, nested service failure messages, and instructions to use file tools for result JSON. The service requires either configured text-generation credentials or explicit/generated narration and visual descriptions in the Recipe. Media addresses used for local Review must also be reachable from the actual Publisher before the remaining publication check.
