# Programme — Production Recipes V2 across the five repositories

**Status: partly superseded by `docs/prd/generic-mcp-integration.md` (ADR-094).** Superseded: the OpenGroow workstreams C6 and C8, the single fixed contract v2 (the principle "no alias" is replaced by a transitional coexistence), and the Provided Recipe acceptance lines. Still independent and relevant, to be re-planned against the new PRD, not discarded: C1 (scene duration from a reference Asset), C3 (deletion of marketing code in the demo MCP), the capability parity gate (it blocks deployment, whichever contract is used), and C9 (the Video and Demo Templates, reframed as `schemaVersion: 4` Templates). C0, C2, C4, C5 and C7 are contract work: their value is kept only for the part the new Manifest can declare (job lifecycle, idempotence, recipes as Bundled Recipes).

Decisions: ADR-092, ADR-093 (OpenGroow), ADR-0018/0019 (demo-video-mcp), ADR-0004/0005/0006 (video-mcp). Contract: `mcp-compat-tests/docs/production-contract.md` (v2). Principles, applied to every workstream:

- The consistency of the target architecture outranks backward compatibility: no alias, no field kept for former consumers. Historical data (Jobs, Runs, Missions, Publications, Recipe Snapshots, Recipe Versions) is preserved.
- One production abstraction, no inter-Agent communication, no schema duplication, no new concept without need.
- Deleting code is preferred to adding an abstraction.
- demo-video-mcp depends on neither video-mcp nor OpenGroow. video-mcp depends on no product. moneyprinterturbo is out of this programme and will be aligned separately.

## Repositories and PRDs

| Repository | PRD |
|---|---|
| mcp-compat-tests | `docs/prd/contract-v2-suite.md` |
| video-mcp | `docs/prd/production-recipes-v2.md` (C1, C2, C7) |
| demo-video-mcp | `docs/prd/production-recipes-v2.md` (C3, C4, C5) |
| OpenGroow | `docs/prd/provided-recipes.md` (C6, C8) |
| groowhub | `docs/prd/video-and-demo-templates.md` (C9) |

## Workstreams and order

| # | Workstream | Repository | Depends on |
|---|---|---|---|
| C0 | Contract v2 frozen: document, suite, fake | mcp-compat-tests | none |
| C1 | Scene duration from a reference Asset | video-mcp | none |
| C2 | Contract v2 alignment and Recipe Catalog | video-mcp | C0 |
| C3 | Deletion of marketing code | demo-video-mcp | none |
| C4 | Contract, idempotency, Jobs, Letter lock | demo-video-mcp | C0, C3 |
| C5 | `recipes[]` and `list_recipes` | demo-video-mcp | C4 |
| C6 | Template contract v3 and the ADR-092 pipeline without Provider | OpenGroow | C0 |
| C7 | Delegated source | video-mcp | C0, C1, C2 (C5 for the real end-to-end test) |
| C8 | Provided Recipes | OpenGroow | C2 or C5, C6 |
| C9 | Video Template, then Demo Template | groowhub | C2 + C6 (Video), C5 + C8 (Demo) |
| C10 | Deployment and clean-up | all | all |

C1, C2, C3 and C6 run in parallel once C0 is accepted (C1 and C3 can start before). The Video Template ships first; the Demo Template ships after C8.

## Reference case and roadmap

`video-mcp/docs/reference-cases/reference-case-letter-video` is the permanent reference case of the Generic Video MCP. Its missing capabilities (speech, captions, audio engine, audio-driven durations, graphic primitives, Content constraints) are the roadmap items R1 to R6 of video-mcp; none blocks C0 to C10. The former product-specific Template (the private hub, `packages/video-demo`) is retired by C9, see `groowhub/docs/prd/video-and-demo-templates.md`.

## Capability parity gate

Interfaces break, creative capabilities do not. `demo-video-mcp/docs/prd/capability-transfer.md` lists every capability deleted from demo-video-mcp with where it lives in video-mcp and its ticket. It does not block C3, C4 or C5 development; it blocks their **deployment** in C10: the legacy marketing Mission is retired only when each required row is delivered or an accepted gap is recorded.

## Cross-repository acceptance

- A script alone can produce a `chat-mock` and a `letter-capture` Video on demo-video-mcp.
- A Generic Video Agent produces a Video from a Brief with a Bundled or Custom recipe through video-mcp.
- A Project whose video-mcp catalogue contains a recipe combining a generated clip and a delegated demo sees it provisioned as a Provided Recipe, validates it and produces it.
- Withdrawing a recipe from a catalogue keeps its identity, pauses its Schedules and never turns it into Custom.
- The shared suite is green on the fake and on both real servers.
- No `runId`, `get_run_status`, `get_project_status`, `runSuccessStatus` or `review.path` remains in any of the five repositories except in historical documents (superseded ADRs).

## Deployment order (C10)

The deployment of demo-video-mcp (C3, C4, C5) additionally waits for the capability parity gate. Per ADR-091's rollout: contract (C0) → servers (C2, C4, C5, C7; demo needs the drain-and-migrate procedure of its PRD) → OpenGroow reader and `groowhub-cli` release (C6, C8) → CLI pin → Template versions (C9) → enforcement. No server is deployed while OpenGroow still calls it with v1 names.
