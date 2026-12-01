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

- `native-video.json`: the `tools/list` answer (5 tools, one page) of a native video-production MCP: a discriminated
  `oneOf` union as root `inputSchema`, JSON Schema 2020-12 (`$schema` on every schema), `outputSchema` success|error `oneOf`
  unions, `annotations`. Recorded read-only from a local server through the MCP SDK client (`listTools`, following cursors;
  the server answered a single page). Anonymisation: the answer was searched for domains, URLs (only the `json-schema.org`
  dialect URI remains), identifiers, UUIDs, accounts and proper nouns; it held none (descriptions use only the product
  vocabulary of the glossary, enum values are generic, colours and sound file names are placeholders), so the file is the
  recorded structure unchanged, re-serialised with two-space indentation.
