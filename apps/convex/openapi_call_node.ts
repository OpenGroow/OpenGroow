/// <reference path="./swagger_client.d.ts" />
"use node";

import Swagger from "swagger-client";
import type { OpenApiExecution } from "./openapi_contract.js";
import { McpToolError } from "./mcp_errors.js";
import type { McpToolResult } from "./mcp_client.js";
import { CAPTURE_LIMIT, filterSecretsInValue, headersOf, secretsOf, serverReport } from "./mcp_error_report.js";

export type OpenApiEndpoint = {
  url: string; headers?: Record<string, string>; apiKey?: string;
  /** Seconds, as with Template MCP declarations. */
  callTimeout?: number;
  remainingBudgetMs?: number;
};

function failure(message: string, retryable: boolean, afterSeconds?: number, submissionUncertain = false, status?: number): McpToolError {
  return new McpToolError(message, { ...(status === undefined ? {} : { status }), envelope: { errorCategory: "external_api", isRetryable: retryable, submissionUncertain, ...(afterSeconds === undefined ? {} : { retry: { afterSeconds } }) } });
}

/** A single HTTP operation; retry and submission uncertainty remain owned by the native engine. */
export async function callOpenApiOperation(endpoint: OpenApiEndpoint, executionJson: string, args: Record<string, unknown>): Promise<McpToolResult> {
  const contract = JSON.parse(executionJson) as OpenApiExecution;
  if (contract.protocol !== "openapi" || !["get", "post"].includes(contract.method)) throw failure("Invalid HTTP operation descriptor", false);
  const base = new URL(endpoint.url);
  if (!["http:", "https:"].includes(base.protocol) || base.username || base.password) throw failure("Invalid HTTP server URL", false);
  const controller = new AbortController();
  const milliseconds = Math.max(1, Math.min((endpoint.callTimeout ?? 30) * 1000, (endpoint.remainingBudgetMs ?? 540_000) - 5_000));
  const timer = setTimeout(() => controller.abort(), milliseconds);
  /** The answer without the credentials sent, for when its body says the job failed (ADR-110). */
  let filtered: Pick<McpToolResult, "report" | "redacted"> = {};
  try {
    const parameters = Object.fromEntries(["path", "query"].flatMap((location) => Object.entries((args[location] ?? {}) as Record<string, unknown>).map(([name, value]) => [`${location}.${name}`, value])));
    const headers = new Headers(endpoint.headers);
    if (endpoint.apiKey) {
      const security = contract.operation.security ?? [];
      const alternative = security.find((candidate: Record<string, unknown>) => Object.keys(candidate).length > 0);
      if (alternative) {
        for (const name of Object.keys(alternative)) {
          const scheme = contract.securitySchemes[name];
          if (scheme.type === "apiKey" && scheme.in === "header") headers.set(scheme.name, endpoint.apiKey);
          else if (scheme.type === "http" && scheme.scheme?.toLowerCase() === "bearer") headers.set("Authorization", `Bearer ${endpoint.apiKey}`);
          else throw failure("Unsupported HTTP authentication", false);
        }
      } else if (contract.apiKeyHeader) headers.set(contract.apiKeyHeader, endpoint.apiKey);
      else headers.set("Authorization", `Bearer ${endpoint.apiKey}`);
    }
    const result = await Swagger.execute({
      spec: { openapi: "3.1.0", info: { title: "Production", version: "1" }, servers: [{ url: base.href.replace(/\/$/, "") }], paths: { [contract.route]: { [contract.method]: contract.operation } }, components: { securitySchemes: contract.securitySchemes } },
      operationId: contract.operationId, parameters, requestBody: args.body,
      http: async (request: { url: string; method: string; headers?: Record<string, string>; body?: string }) => {
        const target = new URL(request.url);
        if (target.origin !== base.origin || target.username || target.password) throw failure("HTTP request escaped configured origin", false);
        const requestHeaders = new Headers(request.headers);
        headers.forEach((value, key) => requestHeaders.set(key, value));
        let response: Response;
        try {
          response = await fetch(target.href, { method: request.method, headers: requestHeaders, body: request.body, signal: controller.signal, redirect: "manual" });
        } catch {
          throw failure(controller.signal.aborted ? "HTTP production request timed out" : "HTTP production network failure", true, undefined, contract.method === "post");
        }
        const secrets = secretsOf(endpoint.url, headersOf(requestHeaders));
        /** The whole answer of the server, without the credentials sent to it (ADR-110). */
        const reportOf = (body: string) => serverReport(
          { status: response.status, statusText: response.statusText, headers: headersOf(response.headers), body: body.slice(0, CAPTURE_LIMIT), truncated: body.length > CAPTURE_LIMIT },
          secrets,
        );
        const report = async () => reportOf(await response.text().catch(() => ""));
        if (response.status >= 300 && response.status < 400) throw failure(`HTTP production redirect refused\n${await report()}`, false, undefined, contract.method === "post");
        if (!response.ok) {
          const retryAfter = response.headers.get("retry-after");
          const seconds = retryAfter === null ? undefined : /^\d+$/.test(retryAfter) ? Number(retryAfter) : Math.max(0, Math.ceil((Date.parse(retryAfter) - Date.now()) / 1000));
          throw failure(`HTTP production operation failed (${response.status})\n${await report()}`, response.status === 408 || response.status === 429 || response.status >= 500, seconds !== undefined && Number.isFinite(seconds) ? Math.min(seconds, 3600) : undefined, contract.method === "post" && (response.status === 408 || response.status >= 500),
            // The statuses that may come from a stale contract are told apart: the schema is then read again (ADR-110).
            response.status === 400 || response.status === 422 ? response.status : undefined);
        }
        if (!(response.headers.get("content-type") ?? "").toLowerCase().includes("application/json")) throw failure(`HTTP production response must be JSON\n${await report()}`, false, undefined, contract.method === "post");
        let body: unknown;
        let text: string;
        try { text = await response.text(); body = JSON.parse(text); } catch { throw failure(controller.signal.aborted ? "HTTP production request timed out" : "HTTP production response was invalid JSON", controller.signal.aborted, undefined, contract.method === "post"); }
        filtered = { report: reportOf(text), redacted: filterSecretsInValue(body, secrets) };
        return { status: response.status, body, obj: body, headers: {} };
      },
    });
    return { structuredContent: result.body, content: [], isError: false, ...filtered };
  } catch (error) {
    if (error instanceof McpToolError) throw error;
    throw failure("HTTP production operation could not be executed", false);
  } finally { clearTimeout(timer); }
}
