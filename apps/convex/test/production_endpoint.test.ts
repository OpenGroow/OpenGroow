// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import type { ActionCtx } from "../_generated/server";
import type { AgentTemplate } from "@opengroow/agent-templates";
import { productionEndpoint } from "../mission_dispatcher/production_endpoint_node";
import { callNativeProductionTool } from "../mission_dispatcher/production_node";
import { callOpenApiOperation } from "../openapi_call_node";
vi.mock("../openapi_call_node", () => ({ callOpenApiOperation: vi.fn(async () => ({ structuredContent: {}, content: [], isError: false })) }));
afterEach(() => { vi.clearAllMocks(); });
const template = { manifest: { httpServers: [{ name: "api", url: "https://example.com", callTimeout: 500 }] } } as unknown as AgentTemplate;
it("refuses a refreshed operation before sending stale validated arguments", async () => {
  const ctx = { runQuery: vi.fn(async () => JSON.stringify({ fingerprint: "new", executionJson: "new descriptor" })) } as unknown as ActionCtx;
  const endpoint = productionEndpoint(ctx, template, { instanceId: "project", templateId: "example" }, "api", undefined, { pin: { tool: "submit", fingerprint: "old", executionJson: "old descriptor" } });
  await expect(callNativeProductionTool(endpoint, "submit", {})).rejects.toThrow("changed");
  expect(callOpenApiOperation).not.toHaveBeenCalled();
});
it("limits validate and submit calls to a shared deadline below the submission lease", async () => {
  const ctx = { runQuery: vi.fn(async () => JSON.stringify({ fingerprint: "same", executionJson: "pinned descriptor" })) } as unknown as ActionCtx;
  const endpoint = productionEndpoint(ctx, template, { instanceId: "project", templateId: "example" }, "api", undefined, { deadline: Date.now() + 100_000, pin: { tool: "submit", fingerprint: "same", executionJson: "pinned descriptor" } });
  await callNativeProductionTool(endpoint, "submit", {});
  expect(vi.mocked(callOpenApiOperation).mock.calls[0][0].remainingBudgetMs).toBeLessThanOrEqual(100_000);
  expect(vi.mocked(callOpenApiOperation).mock.calls[0][1]).toBe("pinned descriptor");
});
it("refuses a failed-job resubmission when the persisted fingerprint differs from the current route contract", async () => {
  const ctx = { runQuery: vi.fn(async () => JSON.stringify({ fingerprint: "new", executionJson: "changed route" })) } as unknown as ActionCtx;
  const endpoint = productionEndpoint(ctx, template, { instanceId: "project", templateId: "example" }, "api", undefined, { expected: { tool: "submit", fingerprint: "persisted" } });
  await expect(callNativeProductionTool(endpoint, "submit", {})).rejects.toThrow("changed");
  expect(callOpenApiOperation).not.toHaveBeenCalled();
});
it("uses the verified descriptor for a failed-job resubmission", async () => {
  const query = vi.fn(async () => JSON.stringify({ fingerprint: "persisted", executionJson: "verified route" }));
  const ctx = { runQuery: query } as unknown as ActionCtx;
  const endpoint = productionEndpoint(ctx, template, { instanceId: "project", templateId: "example" }, "api", undefined, { expected: { tool: "submit", fingerprint: "persisted" } });
  await callNativeProductionTool(endpoint, "submit", {});
  expect(query).toHaveBeenCalledTimes(1);
  expect(vi.mocked(callOpenApiOperation).mock.calls[0][1]).toBe("verified route");
});
