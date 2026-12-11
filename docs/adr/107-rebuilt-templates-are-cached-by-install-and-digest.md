# ADR-107: Rebuilt Templates are cached by install and digest, and are never mutated

**Status:** Accepted. Complements ADR-054 (Templates are Claw packages installed in the Project).

## Context

Since ADR-054 a Template exists only as an installed package: resolving one reads every file of the install and rebuilds the Template from them (`clawPackageToTemplate`). Callers resolve Templates freely, often in loops: checking each item of a Content Plan, each Source of an ingestion result, each Mission type of a page. A Content Plan of 27 items resolved its Template about 80 times in one mutation and exceeded Convex's time limit, so its Run never ended. Pages that resolve Templates were slow for the same reason.

Memoizing per caller fixed that one mutation but had to be repeated in every loop, and passed already-resolved Templates through function parameters.

## Decision

- **The Project registry caches rebuilt Templates** (`template_registry.ts`), keyed by the installed row's id and its digest. Resolving reads the installed row only; the package files are read and parsed only when the key is not in the cache. Every caller benefits; no caller memoizes Templates on its own.
- **A key names immutable content.** A new version is a new installed row, and the digest covers every package file. An entry never goes stale, so the cache needs no invalidation; it is bounded and drops its oldest entries.
- **The files of an install never change without its digest.** Code that rewrites `templateFiles` must also write a new digest, or it is served the old Template.
- **A resolved Template is shared: callers never mutate it.** A caller that needs a variant copies it (as `applyMcpUrlOverrides` does).

## Consequences

- Resolving a Template inside a loop is cheap; a mutation over many items stays within Convex's limits.
- The cache lives in the memory of the process running the function: within one call it always applies, across calls only while Convex reuses that process. A cold process rebuilds once.
- Actions read Templates through internal queries that return the package files: the cache saves them the parsing, not the transfer.
- Tests that change the files of an install without a new digest see the cached Template; they change the digest to simulate a corrupted install.

## Rejected

- **Memoizing per mutation in each caller**: every new loop must remember it, and resolved Templates leak into function signatures (`preloaded`).
- **Storing the rebuilt Template in the database**: a second copy of the package to keep in sync, still read and deserialized on every call.
- **Invalidating on install or update**: the key already changes with the content, and an invalidation could not reach other processes.
