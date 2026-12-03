import { canonicalJson, type NativeTool } from "./mcp_tools_list.js";

type JsonObject = Record<string, any>;
export type OpenApiExecution = {
  protocol: "openapi"; method: "get" | "post"; route: string; operationId: string;
  operation: JsonObject;
  securitySchemes: JsonObject;
  apiKeyHeader?: string;
};
export type OpenApiTool = NativeTool & { executionJson: string };
const object = (value: unknown): value is JsonObject => !!value && typeof value === "object" && !Array.isArray(value);
const fail = (message: string): never => { throw new Error(`OpenAPI: ${message}`); };

/** Resolve only document-local references, without any network requests. Cyclic contracts are refused in V1. */
function resolve(value: unknown, document: JsonObject, seen = new Set<string>(), schema = false): any {
  if (Array.isArray(value)) return value.map((child) => resolve(child, document, seen, schema));
  if (!object(value)) return value;
  if ("$ref" in value) {
    const ref = value.$ref;
    if (typeof ref !== "string" || !ref.startsWith("#/")) return fail("only local $ref references are supported");
    if (seen.has(ref)) return fail(`cyclic reference ${ref} is unsupported`);
    let target: any = document;
    for (const token of ref.slice(2).split("/")) {
      const key = decodeURIComponent(token).replace(/~1/g, "/").replace(/~0/g, "~");
      if (!object(target) || !Object.prototype.hasOwnProperty.call(target, key)) return fail(`unresolved reference ${ref}`);
      target = target[key];
    }
    const { $ref: _, ...siblings } = value;
    const resolved = resolve(target, document, new Set([...seen, ref]), schema);
    if (!Object.keys(siblings).length) return resolved;
    const resolvedSiblings = resolve(siblings, document, seen, schema);
    if (schema) return { allOf: [resolved, resolvedSiblings] };
    return { ...resolved, ...resolvedSiblings };
  }
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, resolve(child, document, seen, schema || key === "schema")]));
}

/** Discover production-compatible operations; a required unsupported operation is always an actionable error. */
export function discoverOpenApiTools(document: unknown, requiredOperationIds?: readonly string[]): OpenApiTool[] {
  if (!object(document) || !/^3\.1\./.test(document.openapi)) return fail("expected OpenAPI 3.1");
  if (!object(document.paths)) return fail("paths must be an object");
  const tools: OpenApiTool[] = [];
  const ids = new Set<string>();
  for (const [route, rawPath] of Object.entries(document.paths)) {
    const path = resolve(rawPath, document);
    if (!object(path)) return fail(`invalid path ${route}`);
    for (const method of ["get", "post", "put", "patch", "delete", "head", "options", "trace"]) {
      const rawOperation = path[method];
      if (!rawOperation) continue;
      if (typeof rawOperation.operationId !== "string" || !rawOperation.operationId.trim()) return fail(`${method.toUpperCase()} ${route} needs an operationId`);
      const id: string = rawOperation.operationId;
      if (ids.has(id)) return fail(`duplicate operationId ${id}`);
      ids.add(id);
      if (requiredOperationIds && !requiredOperationIds.includes(id)) continue;
      if (method !== "get" && method !== "post") {
        if (requiredOperationIds) return fail(`${id}: only GET and POST are supported`);
        continue;
      }
      const operation = resolve(rawOperation, document);
      if (!route.startsWith("/") || route.startsWith("//") || /[?#]/.test(route)) return fail(`${id}: invalid operation route`);
      const parameters = new Map<string, JsonObject>();
      for (const parameter of [...(path.parameters ?? []), ...(operation.parameters ?? [])]) {
        if (!object(parameter) || typeof parameter.name !== "string") return fail(`${id}: invalid parameter`);
        parameters.set(`${parameter.in}.${parameter.name}`, parameter);
      }
      const properties: JsonObject = {};
      const required: string[] = [];
      for (const location of ["path", "query"]) {
        const members = [...parameters.values()].filter((p) => p.in === location);
        if (!members.length) continue;
        const requiredNames = members.filter((p) => p.required === true).map((p) => p.name);
        properties[location] = { type: "object", additionalProperties: false, properties: Object.fromEntries(members.map((p) => {
          if (!object(p.schema) && typeof p.schema !== "boolean") return fail(`${id}: parameter ${p.name} requires a schema`);
          if (p.content || p.style && !["simple", "form"].includes(p.style)) return fail(`${id}: unsupported serialization for ${p.name}`);
          return [p.name, p.schema];
        })), ...(requiredNames.length ? { required: requiredNames } : {}) };
        if (requiredNames.length) required.push(location);
      }
      if ([...parameters.values()].some((p) => !["path", "query", "header"].includes(p.in))) return fail(`${id}: only path/query parameters and execution headers are supported`);
      for (const token of route.matchAll(/\{([^}]+)\}/g)) if (!parameters.has(`path.${token[1]}`)) return fail(`${id}: missing path parameter ${token[1]}`);
      if (operation.requestBody) {
        const content = operation.requestBody.content;
        if (!content?.["application/json"]) {
          if (requiredOperationIds) return fail(`${id}: only JSON request bodies are supported`);
          continue;
        }
        properties.body = content["application/json"].schema ?? {};
        if (operation.requestBody.required) required.push("body");
      }
      const successes = Object.entries(operation.responses ?? {}).filter(([code]) => /^2\d\d$/.test(code));
      const outputs = successes.map(([, response]) => (response as JsonObject).content?.["application/json"]?.schema).filter((schema) => schema !== undefined);
      if (successes.some(([, response]) => Object.keys((response as JsonObject).content ?? {}).some((mime) => mime !== "application/json"))) {
        if (requiredOperationIds) return fail(`${id}: only JSON responses are supported`);
        continue;
      }
      const schemes = resolve(document.components?.securitySchemes ?? {}, document);
      const security = operation.security ?? document.security ?? [];
      for (const alternative of security) for (const name of Object.keys(alternative)) {
        const scheme = schemes[name];
        if (!scheme || !(scheme.type === "apiKey" && scheme.in === "header" || scheme.type === "http" && scheme.scheme?.toLowerCase() === "bearer")) return fail(`${id}: unsupported security scheme ${name}`);
      }
      // Header values and defaults never travel into cached contracts. Runtime configuration supplies their values.
      operation.parameters = [...parameters.values()].filter((p) => p.in !== "header");
      operation.security = security;
      delete operation.servers;
      const apiKeyHeader = [...parameters.values()].find((p) => p.in === "header" && /^(x-)?api-key$/i.test(p.name))?.name;
      const execution: OpenApiExecution = { ...(apiKeyHeader ? { apiKeyHeader } : {}), protocol: "openapi", method, route, operationId: id, operation, securitySchemes: schemes };
      tools.push({ name: id, ...(typeof operation.description === "string" ? { description: operation.description } : {}), inputSchemaJson: canonicalJson({ type: "object", additionalProperties: false, properties, ...(required.length ? { required } : {}) }), ...(outputs.length ? { outputSchemaJson: canonicalJson(outputs.length === 1 ? outputs[0] : { anyOf: outputs }) } : {}), executionJson: canonicalJson(execution) });
    }
  }
  for (const id of requiredOperationIds ?? []) if (!tools.some((tool) => tool.name === id)) return fail(`operationId ${id} is not available`);
  return tools;
}
