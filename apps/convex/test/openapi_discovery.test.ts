import { expect, it } from "vitest";
import { discoverServers, readyTools } from "../template_tool_discovery";
import { declarationDigests } from "../mcp_declaration";
import { schemaFingerprint } from "../mcp_tool_schemas";
import type { AgentManifest } from "@opengroow/agent-templates/types";

const manifest = {
  schemaVersion: 4, id: "example", name: "Example", description: "Example", category: "demo", mcpServers: [],
  httpServers: [{ name: "video", url: "https://example.com", openapiFile: "api.json" }],
  missionTypes: [{ type: "video", production: { server: "video", produceTool: "produce" } }],
} as unknown as AgentManifest;
const files = [{ path: "api.json", content: JSON.stringify({
  openapi: "3.1.0", info: { title: "Example", version: "1" },
  paths: { "/video": { post: { operationId: "produce", requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["title"], properties: { title: { type: "string" } } } } } }, responses: { "200": { description: "OK", content: { "application/json": { schema: { type: "object" } } } } } } } },
}) }];

it("discovers packaged HTTP operations through the production schema lifecycle", async () => {
  const outcomes = await discoverServers(manifest, files);
  expect(outcomes[0]?.state).toBe("ready");
  const tool = readyTools(outcomes)[0]!.tools[0]!;
  expect(JSON.parse(tool.inputSchemaJson)).toMatchObject({ required: ["body"], properties: { body: { required: ["title"] } } });
  expect(tool.executionJson).toBeDefined();
  expect(await schemaFingerprint(tool.inputSchemaJson, tool.outputSchemaJson, tool.executionJson)).not.toBe(await schemaFingerprint(tool.inputSchemaJson, tool.outputSchemaJson));
});

it("changes the discovery digest when a packaged OpenAPI contract changes", async () => {
  const before = await declarationDigests(manifest, files);
  const after = await declarationDigests(manifest, [{ path: "api.json", content: files[0]!.content.replace('/video', '/new-video') }]);
  expect(before.get("video")).not.toBe(after.get("video"));
});
