import type { HttpServerConfig } from "@opengroow/agent-templates/types";
import { discoverOpenApiTools } from "./openapi_contract.js";
import { McpDiscoveryError, type NativeTool } from "./mcp_tools_list.js";

/** Both packaged and remote contracts enter the same parser. Credentials exist only during the fetch. */
export async function listOpenApiTools(server: HttpServerConfig, files: readonly { path: string; content: string }[], required: readonly string[], apiKey?: string): Promise<NativeTool[]> {
  try {
    let source: string;
    if (server.openapiFile !== undefined) {
      const file = files.find((candidate) => candidate.path === server.openapiFile);
      if (!file) throw new McpDiscoveryError("The packaged OpenAPI file is missing", false);
      source = file.content;
    } else {
      const url = new URL(server.openapiUrl!, server.url);
      if (url.origin !== new URL(server.url).origin) throw new McpDiscoveryError("OpenAPI URL must use the configured server origin", false);
      const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(20_000), headers: { ...server.headers, ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) } });
      if (!response.ok) throw new McpDiscoveryError(`OpenAPI request returned HTTP ${response.status}`, response.status === 408 || response.status === 429 || response.status >= 500, response.status === 401 || response.status === 403);
      source = await response.text();
    }
    return discoverOpenApiTools(JSON.parse(source), required);
  } catch (error) {
    if (error instanceof McpDiscoveryError) throw error;
    const network = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError" || error instanceof TypeError && /fetch/i.test(error.message));
    throw new McpDiscoveryError(network ? "OpenAPI request failed or timed out" : `Invalid OpenAPI contract: ${error instanceof Error ? error.message : "invalid JSON"}`, network);
  }
}
