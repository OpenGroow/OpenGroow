"use node";

/// <reference path="./swagger_client.d.ts" />

import { createServer } from "node:http";
import { once } from "node:events";
import Swagger from "swagger-client";
import { v } from "convex/values";
import { internalAction } from "./_generated/server";

/** Internal, bounded compatibility probe; no production submission or persisted credentials. */
export const run = internalAction({
  args: {},
  handler: async () => {
    const server = createServer(async (req, res) => {
      if (req.url === "/slow") return;
      let body = "";
      for await (const chunk of req) body += chunk;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ url: req.url, body: body ? JSON.parse(body) : null, apiKey: req.headers["x-api-key"] === "probe-key", bearer: req.headers.authorization === "Bearer probe-key" }));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Probe server did not start");
    const url = `http://127.0.0.1:${address.port}`;
    try {
      const spec = {
        openapi: "3.1.0", info: { title: "Example", version: "1" }, servers: [{ url }],
        components: { schemas: { Payload: { type: "object", required: ["message"], properties: { message: { type: "string" } } } }, securitySchemes: { key: { type: "apiKey", in: "header", name: "x-api-key" }, bearer: { type: "http", scheme: "bearer" } } },
        paths: {
          "/echo/{id}": { post: { operationId: "echo", security: [{ key: [], bearer: [] }], parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }, { name: "page", in: "query", schema: { type: "integer" } }], requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/Payload" } } } }, responses: { "200": { description: "OK", content: { "application/json": { schema: { type: "object" } } } } } } },
          "/slow": { get: { operationId: "slow", responses: { "200": { description: "OK" } } } },
        },
      };
      const client = await Swagger({ spec }) as {
        spec: { openapi: string; paths: Record<string, { post: { requestBody: { content: Record<string, { schema: { required: string[] } }> } } }> };
        execute(options: Record<string, unknown>): Promise<{ body: { url: string; body: { message: string }; apiKey: boolean; bearer: boolean } }>;
      };
      const resolved = client.spec.paths["/echo/{id}"].post.requestBody.content["application/json"].schema;
      if (resolved.required[0] !== "message") throw new Error("Local ref was not resolved");
      const response = await client.execute({ operationId: "echo", parameters: { id: "job 1", page: 2 }, requestBody: { message: "hello" }, securities: { authorized: { key: "probe-key", bearer: "probe-key" } } });
      const answer = response.body;
      if (answer.url !== "/echo/job%201?page=2" || answer.body.message !== "hello" || !answer.apiKey || !answer.bearer) throw new Error("Serialization or security failed");
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 50);
      let aborted = false;
      try { await client.execute({ operationId: "slow", signal: controller.signal }); } catch { aborted = controller.signal.aborted; } finally { clearTimeout(timer); }
      if (!aborted) throw new Error("Abort signal did not cancel execution");
      return { node: process.version, openapi: client.spec.openapi, localReferences: true, pathQueryBody: true, apiKey: true, bearer: true, abort: true, decision: "retain" };
    } finally {
      server.closeAllConnections();
      server.close();
    }
  },
});

/** Check artifact readability in the same Node runtime used by Publishers. */
export const readMedia = internalAction({
  args: { url: v.string() },
  handler: async (_ctx, { url }) => {
    const response = await fetch(url, { headers: { Range: "bytes=0-63" }, signal: AbortSignal.timeout(5_000) });
    const reader = response.body?.getReader();
    const first = await reader?.read();
    await reader?.cancel();
    const bytes = first?.value;
    return {
      status: response.status,
      contentType: response.headers.get("content-type"),
      rangeSupported: response.headers.has("content-range"),
      mp4: bytes !== undefined && String.fromCharCode(...bytes.slice(4, 8)) === "ftyp",
    };
  },
});
