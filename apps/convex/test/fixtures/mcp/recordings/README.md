# Recordings

One JSON file per recorded MCP server. A file is an array of pages, each page being the `result` of one `tools/list`
answer, in order (`{ "tools": [...], "nextCursor": "..." }`). The fake MCP replays the pages faithfully: the first page
answers a request without cursor, every further page answers the `nextCursor` of the previous one. A file with a single
page is a server that does not paginate.

## Adding a recording

1. Call `tools/list` on the server, following `nextCursor` until it is absent, and keep each answer's `result` as a page.
   Record read-only: `tools/list` only, never a tool call.
2. Anonymise (see below), keeping every schema key, nesting and keyword exactly.
3. Save it here as `<name>.json`. Nothing else changes: the tests pick it up. The recording must expose at least two tools,
   one of them with an `outputSchema`; the first tool with an `outputSchema` that is not `readOnlyHint` (else the first with
   an `outputSchema`) is the one the tests treat as the production tool.

## Anonymisation rules (the repository is public)

No real brand, domain, URL, project, account, key or id. Use `example.com`, `Example`, `article-1`. Check descriptions, `enum`,
`default`, `const`, `pattern` and example values too. Never change the structure: the point of a recording is its exact shape.
`recordings.test.ts` refuses a recording holding a URL other than a JSON Schema dialect URI or `example.com`.

## Files

- `native-video.json`: the `tools/list` answer (6 tools, one page) of a native video-production MCP, contract 2.0.0:
  `list_providers`, `validate_video`, `produce_video`, `resume_job`, `get_job_status`, `get_video`. JSON Schema 2020-12
  (`$schema` on every schema, `if`/`then`, `dependentRequired`, `propertyNames`, `exclusiveMinimum`, `const`), an `outputSchema`
  success|error `oneOf` union on every tool, `annotations`. It replaces an earlier recording of a pre-2.0.0 server (5 tools),
  now outdated. Source: the published reference answer of that contract version (the raw `result` of `tools/list`), copied as
  data without any server run. Anonymisation: every string was listed and checked (domains, URLs, identifiers, accounts,
  proper nouns). The only URL left is the `json-schema.org` dialect URI; the example values are generic (colours, ratios,
  open fonts). One change: a mention of a third-party generation tool in the description of `validate_video` became
  "the provider workflows". Structure, keywords and types are unchanged, the page being re-serialised with two-space
  indentation. The UUID `pattern` of the job id holds the nil and max UUID constants, which are not identifiers
  (`mcp_fixtures.test.ts` ignores them). `mcp_recorded_async_contract.test.ts` declares the async lifecycle against this
  recording's real tools and checks every tool, argument and pointer in its real schemas.

## Still missing

- A recording of the demo video MCP: its local server was not reachable when this was recorded.
- A recording of a third-party standard MCP (a server that ships with no OpenGroow-specific convention).
