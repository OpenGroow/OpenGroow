---
schemaVersion: 1
agent:
  id: opengroow--source
  name: Source Agent
  description: A system-level agent that declares the social publication Source types every Project shares. Activated once per Project, independently of which Template(s) actually produce Sources — no configuration required.
workspace:
  bootstrapFiles:
    AGENTS.md:
      source: workspace/AGENTS.md
  files:
    - source: workspace/sources/instagram-reel.md
      path: sources/instagram-reel.md
    - source: workspace/sources/tiktok-post.md
      path: sources/tiktok-post.md
---

Follow the instructions in AGENTS.md.
