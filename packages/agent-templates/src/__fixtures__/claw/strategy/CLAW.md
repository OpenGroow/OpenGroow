---
schemaVersion: 1
agent:
  id: acme--strategy
  name: Example Strategy Agent
  description: A community Strategy Agent that reviews performance and proposes Content Plans.
workspace:
  bootstrapFiles:
    AGENTS.md:
      source: workspace/AGENTS.md
  files:
    - source: workspace/jobs/strategic-review.md
      path: jobs/strategic-review.md
    - source: workspace/jobs/content-planning.md
      path: jobs/content-planning.md
---

Follow the instructions in AGENTS.md.
