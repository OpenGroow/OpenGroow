// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import type { ActionCtx } from "../_generated/server";
import type { AgentTemplate } from "@opengroow/agent-templates";
import { productionEndpoint } from "../mission_dispatcher/production_endpoint_node";
import { callOpenApiOperation } from "../openapi_call_node";
vi.mock("../openapi_call_node", () => ({ callOpenApiOperation: vi.fn(async () => ({ structuredContent: {}, content: [], isError: false })) }));
afterEach(() => { vi.clearAllMocks(); });
const template = { manifest: { httpServers: [{ name: "api", url: "https://example.com", callTimeout: 500 }] } } as unknown as AgentTemplate;
it("calls the operation the arguments were checked against", async () => {
  const ctx = { runQuery: vi.fn(async () => JSON.stringify({ executionJson: "stored descriptor" })) } as unknown as ActionCtx;
  const endpoint = productionEndpoint(ctx, template, { instanceId: "project", templateId: "example" }, "api", undefined, { contract: { tool: "submit", executionJson: "checked descriptor" } });
  await endpoint.call("submit", {});
  expect(vi.mocked(callOpenApiOperation).mock.calls[0]![1]).toBe("checked descriptor");
});
it("limits production calls to a shared deadline below the submission lease", async () => {
  const ctx = { runQuery: vi.fn(async () => JSON.stringify({ fingerprint: "same", executionJson: "pinned descriptor" })) } as unknown as ActionCtx;
  const endpoint = productionEndpoint(ctx, template, { instanceId: "project", templateId: "example" }, "api", undefined, { deadline: Date.now() + 100_000, contract: { tool: "submit", executionJson: "pinned descriptor" } });
  await endpoint.call("submit", {});
  expect(vi.mocked(callOpenApiOperation).mock.calls[0][0].remainingBudgetMs).toBeLessThanOrEqual(100_000);
  expect(vi.mocked(callOpenApiOperation).mock.calls[0][1]).toBe("pinned descriptor");
});
it("otherwise follows the current contract of the service", async () => {
  const query = vi.fn(async () => JSON.stringify({ executionJson: "current route" }));
  const endpoint = productionEndpoint({ runQuery: query } as unknown as ActionCtx, template, { instanceId: "project", templateId: "example" }, "api");
  await endpoint.call("submit", {});
  expect(vi.mocked(callOpenApiOperation).mock.calls[0]![1]).toBe("current route");
});
