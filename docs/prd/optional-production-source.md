# PRD — Optional Production Source

**Status:** Draft, to be challenged against the code before implementation. Priority P0, pre-launch. Split from [Source Intelligence V1](source-intelligence-v1.md).

## Problem

A Planned Content says what the brand wants to communicate, a Recipe says how it is produced, and a Source may give a creative or editorial reference. Today the reference is mandatory. Every production Mission type of the official and private packages declares the `observation-production-source` context provider:

- MoneyPrinterTurbo;
- OpenMontage;
- visual-social carousel and single.

Declaring that provider makes the Source required (`contentTypeOf(...).sourceRequired`). As a result:

- `content_plans.ts` refuses a Planned Content without a `sourceId`;
- Production Start refuses to start one;
- `loop_phases.ts` reports a blocker when a format has only such Mission types.

So the editorial strategy cannot plan an original content that references no external publication. That contradicts what a Source is (ADR-089, ADR-101): inspiration, never a production order.

## Goal

A Source is optional for production by default. It is required only where the production contract cannot work without it. Content Planning can propose an original Planned Content with no Source.

## Requirements

- Whether a Source is required is stated by the Mission type's contract, explicitly. It is never inferred from the fact that the Mission type wants the Source's context when there is one.
- When a Planned Content has a Source, the production context still shows it. When it has none, the context says so and the Agent produces from the brief and the Recipe.
- Content Planning, Planned Content validation, Production Start and the Marketing Loop blockers read the same rule.
- There are no exceptions in the Core for an individual production engine. The direct Produce action from a Source is not reintroduced.
- Existing Content Plans, Planned Contents and Missions remain valid.

## Questions to answer first

1. Which of the four Mission types genuinely need a Source? A remake of a given post needs one; a carousel written from a brief does not.
2. Should requirement be a separate manifest declaration next to the provider, or should the provider become optional with a separate `required` flag? Which one changes fewer contracts?
3. How should each package's instructions handle "no Source": brief and Recipe only?
4. How does Content Planning decide when to attach a Source if none is required?
5. Which installed Template versions keep the old behaviour until they are updated, and is that acceptable?

## Out of scope

Choosing Sources automatically for a Planned Content; any score; changes to Source Intelligence V1.
