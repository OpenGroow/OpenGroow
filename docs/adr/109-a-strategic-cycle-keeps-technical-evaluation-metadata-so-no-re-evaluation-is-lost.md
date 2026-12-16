# ADR-109: A Strategic Cycle keeps technical evaluation metadata, so that no re-evaluation is lost

**Status:** Proposed. Amends ADR-108 (Learning, Decision assessments).

## Context

ADR-108 derives which cycles a Strategic Review evaluates: at each Run start OpenGroow reads the latest cycles and the latest Reviews, recomputes each cycle's data digest and evaluates those whose digest differs from the one of their latest evaluation. That scan needs bounds (a lookback of recent cycles, a few older never-evaluated ones, a number of rows scanned, a number of Reviews read for their findings). Whatever the bounds, a cycle that changes outside them is silently never evaluated again, and a cycle evaluated long ago looks "never evaluated" once its Review leaves the window. The Report also gave the Agent volumes and trends over windows that no longer mean anything now that a cycle is the unit of analysis.

## Decision

- **Technical metadata on the Strategic Cycle**, not a Strategic Evaluation entity (findings stay in the immutable Strategic Review and are never duplicated):
  - `evaluations`: an append-only list of `{ reviewId, digest, asOf }`, one element per successful evaluation, never purged. The last element is the latest evaluation: its findings are read from that Review, and the earlier elements are the links to earlier evaluations. The digest is the one computed as of the Run's start.
  - `evaluationDueAt`: a marker meaning "this cycle changed and may deserve an evaluation from this instant". It only goes up (the later instant wins), and is indexed with an evaluation round (0: never evaluated, 1: evaluated at least once) as `[instanceId, evaluationRound, evaluationDueAt]`.
- **A single helper, `markCycleChanged(ctx, cycleId, at)`**, raises the marker when: a Publication finishes (`at` is its publication time plus the Observation period plus the tolerance, computed by the pure function that decides observation states, so an adapter that cannot read at that age settles it at once), a reading is written (including a post the service no longer knows; `at` is now), a Mission becomes `done` or `cancelled`, or a cycle closes (so that a cycle without any Publication is evaluated on its execution). Cancelling a cycle clears its marker. A `missed` observation needs no new event: it is covered by the due computed at publication.
- **Selection at Review start**, as of the Run's `asOf`: the marked cycles whose due has come, first evaluations (round 0) strictly before re-evaluations, oldest first, at most 5 cycles retained per Run and at most 50 marked cycles examined. A marked cycle whose digest equals the one of its latest evaluation is a false alarm: its marker is cleared and it takes no place of the 5. A marked cycle that is still immature (an observation is pending, or it has not ended) is given its next due, in the future, and takes no place either; a future due leaves the index range, so nothing is examined twice.
- **Completion of a successful Review** appends `{ reviewId, digest, asOf }` to each evaluated cycle and clears its marker only if the marker is not later than the Run's `asOf` (compare-and-clear): a change that happened during the Run survives and the cycle is evaluated again. A failed Review changes nothing.
- **Bounds removed**: the lookback of 12 cycles, the 4 older never-evaluated ones, the 60 rows scanned and the 40 Reviews read. Kept: up to 3 comparison cycles of the same Configuration series (found by scanning the Project's cycles from the newest, at most 36 scanned), 2 provisional cycles and 5 evaluated cycles per Run.
- **No Publication outside a cycle enters the Review.** The Cycle Report distinguishes "No cycle data yet" (no cycle has a Publication) from "No mature cycle yet" (cycles exist, none is mature, day-7 observations may exist). Provisional observations may be cited in the Performance Report, marked provisional, and are never consolidated into the Strategic Memory as durable knowledge.
- **`not_executed` is imposed with its justification**: when nothing of a decision was published, OpenGroow sets the verdict and replaces the Agent's justification with a deterministic one, so verdict and text never contradict. `supported` and `contradicted` stay refused without a mature observation.
- **The Engine's operational indicators keep a rolling window**, labelled "Last 30 days", never compared with per-cycle Production targets. `list_production_recipes` keeps its free windows, whose description and the Strategy prompts state that frequency of use is not strategic performance.

## Accepted limit

A `drop` decision has no reason field, so "dropping a content type because of its performance on provisional data" cannot be checked by OpenGroow. For V1 it is enforced only by the Strategy prompts (a performance-based drop needs mature data). No reason field is added; the behaviour is validated functionally with the real Strategy Agent (issue #431).

## Considered options

- **Keep deriving eligibility from a bounded scan.** Rejected: loses re-evaluations beyond the bounds, or reads without bound.
- **A safety net recomputing the digests of recent cycles.** Rejected: duplicates the marker; the guard is one test per call site of `markCycleChanged`.
- **A Strategic Evaluation entity.** Rejected again (ADR-108): it would duplicate the findings of the immutable Review.
- **A due-sorted index alone.** Rejected: first evaluations would queue behind re-evaluations, hence the round in the index.

## Consequences

- New optional fields on `strategicCycles` (`evaluations`, `evaluationDueAt`, `evaluationRound`) and an index; no migration, nothing is in production.
- Every future writer that changes what a cycle's evaluation rests on must call `markCycleChanged`.
- A cycle's evaluation panel reads the latest evaluation and the links to earlier ones from `evaluations`.
