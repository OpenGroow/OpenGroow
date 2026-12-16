# Production shapes

One JSON file per native MCP the version 4 production tests (`production_native_submission.test.ts`) run over. A file holds the
tools as the server lists them, the `production` declaration written for them, a valid and an invalid fixed Recipe, and the
recorded answers of the produce and validate tools. The tests have no code path per MCP: a file is data.

- `native-video.json`: the tools are the recording `../recordings/native-video.json` (`toolsFrom`); the answers are the recorded exchanges of `../exchanges/native-video.json` and of the published reference of that contract.
- `demo-video.json`: an **excerpt** of a recorded `tools/list` (the `chat-mock` branch of the two union-typed tools, plus the polling and result tools) and recorded answers. It is not a full recording.

Anonymised like the recordings: no real brand, domain or id (`example.com`, zero-padded job ids).

- `task-video.json`: the tools of the recorded native-video (`toolsFrom`) with `async: {}`, a production followed by Task (ADR-111). Its answers are **written from the Tasks extension specification**, not recorded: no service of this kind was run. `task-video` is read by `stubTaskProductionMcp`, not by `NATIVE_SHAPES`.
