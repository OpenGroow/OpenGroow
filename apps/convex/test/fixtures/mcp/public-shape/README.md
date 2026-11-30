# `tools/list` answers modelled on a public MCP server shape

These files are **reconstructed from the publicly documented shape** of off-the-shelf MCP servers (the MCP
specification's `tools/list` result, pagination with `nextCursor`, `outputSchema`, and the JSON Schema dialects that
the common server SDKs emit: `$schema` draft-07 with `additionalProperties: false`, and `$defs`/`$ref`/`anyOf` with
`null`). They are **not a recording** of a live server. Every name, description, URL and value is synthetic and
anonymised (`example.com`, neutral tool names).

A maintainer should replace `tools-list.json` with a real, anonymised recording of an unmodified third-party MCP when
one is available (record each `tools/list` page, in order, replace any real identifier). Nothing else needs to change:
the tests run over whatever pages this file holds, as long as it exposes the tools `generate_image` (with an
`outputSchema`) and `list_styles` (without one), and spreads them over at least two pages.

`tools-list.json` is an array of pages, each the `result` of one `tools/list` answer.
