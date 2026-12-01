# MCP `tools/list` fixtures

- `recordings/`: **real** `tools/list` answers recorded from running MCP servers, then anonymised. Only these count as recordings.
- `synthetic/`: shapes reconstructed by hand from the public MCP specification. They are **not recordings** and must never be described as one; they exist to cover schema shapes no recording holds yet (`$ref` / `$defs` / `definitions`, Draft-07, nullable `anyOf`, a tool without `outputSchema`, a cursor that is not a number).

The Convex tests (`helpers/mcp_shapes.helpers.helpers.ts`) run the discovery, cache, Schema Override and refresh tests over **every** file of both directories. There is no per-MCP code path: a file is data.

## Status

- Present: `recordings/native-video.json`, a native video MCP, contract 2.0.0 (see `recordings/README.md`).
- **STILL MISSING**: a recording of the demo video MCP (its local server was not reachable), and a recording of a third-party standard MCP. Until they exist, the criterion "a real recording of a standard third-party MCP" of #276 is not met, and the `synthetic/` shapes do not replace it.
