# Synthetic shapes (NOT recordings)

`public-shape.json` is **reconstructed by hand** from the publicly documented MCP `tools/list` result (pagination with
`nextCursor`, `outputSchema`) and from the JSON Schema constructs common server SDKs emit: `$schema` Draft-07 and 2020-12,
`additionalProperties: false`, `$defs` / `$ref`, `anyOf` with `null`. No live server was involved. Every name, description
and value is invented (`example.com`, neutral tool names). It is kept as a shape test, not as evidence of what a real
server answers: it does not satisfy, and must not be counted for, the "real recording" criterion (see `../recordings/`).

The file is an array of pages in the same format as the recordings; its first cursor is deliberately not a number.
Every `*.json` added here is run through the same tests as a recording, under the label "synthetic".

`draft07-definitions.json` is a second synthetic shape, in Draft-07 only: `definitions` with `$ref` into them, a root `oneOf`
union with nested `anyOf` / `oneOf`, the tuple form of `items` with `additionalItems`, `dependencies`, a pattern that is only
valid without the unicode flag, a success|error `outputSchema` union holding a `$ref`, and a cursor that is not a number.
