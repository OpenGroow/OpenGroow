# ADR-105: A Bundled Recipe can be deleted, and a deleted one is not provisioned again

**Status:** Accepted. Amends ADR-091 (a Bundled Recipe is "deleted only with its Project") and the Default Schedule rule of ADR-092, carried forward by ADR-094 (a Default Schedule names its Bundled Recipe by id).

## Context

ADR-091 made Bundled Recipes undeletable on their own. The reason was provisioning, not a principle: provisioning creates every recipe a Template declares that the Project lacks, and it runs on install, on update and on every Agent activation, so a deleted Bundled Recipe would come straight back. Default Schedules also name their Bundled Recipe by id and refuse to be created without it.

The cost is a catalogue the user cannot curate. The recipes of an Agent they deleted stay forever, unusable, and so do the Bundled Recipes they never want to use.

## Decision

- **Every Production Recipe can be deleted on its own**, Bundled or Custom, through the existing deletion (ADR-090): its Schedules pause as "recipe unavailable", its Planned Contents not produced yet go with it, and Missions keep their Recipe Snapshot. A Bundled Recipe stays read-only otherwise: its name, description, content and target cannot be changed.
- **Deleting a Bundled Recipe records a deletion mark** for its identity (Project, Template, Mission type, bundled id), in the same transaction. Provisioning skips a declared recipe that has a mark. The mark is the user's choice about the Project's catalogue, so it belongs to the Project: it is kept when the Agent is deleted, added again or its Template updated, and it goes only with the Project.
- **A recipe new to the Template is provisioned as before**: only a recipe the user deleted has a mark.
- **A Default Schedule whose Bundled Recipe has a mark is created paused**, with the "recipe unavailable" reason and no recipe: the state a Schedule reaches when its recipe is deleted after it was created. It does not block adding the Agent. A Bundled Recipe missing without a mark stays a provisioning error, reported as before.
- No restore action, no archive, no new recipe state.

## Consequences

- A deleted Bundled Recipe never comes back by itself, even when the Agent is removed and added again or the Template ships a new version of it.
- Deleting every recipe of a creative Mission type leaves that type with none. Recipes are mandatory for creative Missions (ADR-091) and a Custom Recipe is only obtained from another recipe (ADR-104), so the type cannot be produced in that Project until a recipe exists again. A restore action is left for later.
- Recipe Snapshots and the attribution of performance are unchanged: both follow the recipe id and version stored on the Mission, as for a deleted Custom Recipe.

## Rejected

- **Clearing the marks when the Agent is deleted**: removing and adding an Agent would bring back what the user deleted; the catalogue belongs to the Project, not to the Agent.
- **Creating only the recipes a new Template version adds** (comparing with the previous version), with no mark: it depends on which version was installed before, and a reinstall or an install from a folder would not behave like an update.
- **Skipping the Default Schedule**: it would disappear with no explanation; a paused Schedule shows why and can be given another recipe.
- **Keeping the recipe with a "deleted" state**: ADR-090 deletes recipes rather than archiving them.
