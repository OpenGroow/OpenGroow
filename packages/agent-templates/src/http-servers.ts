import type { HttpServerConfig } from "./types";

const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

function httpUrl(value: unknown): boolean {
  if (!text(value)) return false;
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password && !url.hash;
  } catch { return false; }
}

/** Specifications shipped in a Template must stay inside its package. */
function packagePath(value: unknown): boolean {
  return text(value) && !/^[A-Za-z]:|[\\\\\x00-\x1f]/.test(value) && value.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

export function httpServersProblem(value: unknown, mcpNames: readonly string[]): string | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return "httpServers must be an array";
  const names = new Set(mcpNames);
  for (const [index, server] of value.entries()) {
    const at = `httpServers[${index}]`;
    if (!record(server) || !text(server.name)) return `${at}.name must be a non-empty string`;
    if (names.has(server.name)) return `${at}.name ${JSON.stringify(server.name)} must be unique across httpServers and mcpServers`;
    names.add(server.name);
    if (!httpUrl(server.url)) return `${at}.url must be an absolute HTTP(S) URL without credentials or a fragment`;
    if ((server.openapiUrl !== undefined) === (server.openapiFile !== undefined)) return `${at} must declare exactly one of openapiUrl or openapiFile`;
    if (server.openapiUrl !== undefined) {
      if (!text(server.openapiUrl)) return `${at}.openapiUrl must be a non-empty URL`;
      try {
        const source = new URL(server.openapiUrl, server.url as string);
        if (!httpUrl(source.href) || source.origin !== new URL(server.url as string).origin) return `${at}.openapiUrl must stay on the configured service origin`;
      } catch { return `${at}.openapiUrl must be a valid URL`; }
    }
    if (server.openapiFile !== undefined && !packagePath(server.openapiFile)) return `${at}.openapiFile must be a relative path inside the package`;
    if (server.callTimeout !== undefined && (typeof server.callTimeout !== "number" || !Number.isFinite(server.callTimeout) || server.callTimeout <= 0)) return `${at}.callTimeout must be a positive finite number`;
    if (server.publicBaseUrl !== undefined && !httpUrl(server.publicBaseUrl)) return `${at}.publicBaseUrl must be an absolute HTTP(S) URL`;
    if (server.headers !== undefined && (!record(server.headers) || Object.entries(server.headers).some(([name, value]) => !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || typeof value !== "string" || /[\r\n]/.test(value)))) return `${at}.headers must map valid header names to strings without newlines`;
  }
  return undefined;
}

export function httpServerFilesProblem(servers: readonly HttpServerConfig[], files: Readonly<Record<string, string>>): string | undefined {
  for (const server of servers) {
    if (!server.openapiFile) continue;
    const source = files[server.openapiFile];
    const at = `httpServers[${JSON.stringify(server.name)}].openapiFile`;
    if (source === undefined) return `${at}: the package has no ${server.openapiFile}`;
    try { JSON.parse(source); } catch { return `${at}: ${server.openapiFile} is not valid JSON`; }
  }
  return undefined;
}
