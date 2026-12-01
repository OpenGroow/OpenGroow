import { describe, expect, it } from "vitest";
import { productionDeclarationProblem } from "../../../packages/agent-templates/src/production-contract";
import { RECORDINGS, toolOf } from "./helpers/mcp_shapes.helpers";

// The asynchronous production lifecycle (PRD 7.2) declared against the REAL tool names and schemas of a recorded native
// video MCP (fixtures/mcp/recordings/native-video.json, a contract 2.0.0 answer). The declaration below is data written
// from what that server publishes; the test then checks that every tool, argument and pointer it names exists in the
// recorded schemas. No code path knows this MCP: the helper only walks JSON Schemas.

type Schema = Record<string, unknown>;
const isSchema = (value: unknown): value is Schema => typeof value === "object" && value !== null && !Array.isArray(value);

/** The sub-schemas a value at this schema may take: the schema itself, and the branches of its `oneOf` / `anyOf` / `allOf`. */
const variants = (schema: Schema): Schema[] => [schema, ...["oneOf", "anyOf", "allOf"].flatMap((key) => (Array.isArray(schema[key]) ? (schema[key] as unknown[]).filter(isSchema).flatMap(variants) : []))];

/** Schemas reached by a JSON Pointer (RFC 6901) from a schema, following `properties` and, for a numeric or `*` segment, `items`. */
function resolvePointer(schema: Schema, pointer: string): Schema[] {
  let current: Schema[] = [schema];
  for (const raw of pointer.split("/").slice(1)) {
    const segment = raw.replaceAll("~1", "/").replaceAll("~0", "~");
    current = current.flatMap(variants).flatMap((node) => {
      const properties = node.properties;
      if (isSchema(properties) && isSchema(properties[segment])) return [properties[segment] as Schema];
      if (/^(\d+|\*)$/.test(segment) && isSchema(node.items)) return [node.items];
      return [];
    });
  }
  return current;
}

const properties = (schema: unknown): string[] => (isSchema(schema) && isSchema(schema.properties) ? Object.keys(schema.properties) : []);
const required = (schema: unknown): string[] => (isSchema(schema) && Array.isArray(schema.required) ? (schema.required as string[]) : []);
const readOnly = (tool: { annotations?: unknown }) => (tool.annotations as { readOnlyHint?: boolean } | undefined)?.readOnlyHint === true;
/** Enum values a pointer can take in a tool's output. */
const enumsAt = (schema: Schema, pointer: string) => resolvePointer(schema, pointer).flatMap((node) => (Array.isArray(node.enum) ? (node.enum as unknown[]) : []));

const recording = RECORDINGS.find((shape) => shape.label === "recording native-video")!;

// What the Mission type's `production` block says for this server (PRD 7.2), with the recorded names. Output pointers
// are rooted at the tool result (`/structuredContent/...`); the output schema describes `structuredContent` itself.
const production = {
  server: "video-engine",
  produceTool: "produce_video",
  idempotency: { argument: "idempotencyKey" },
  validateTool: "validate_video",
  async: {
    jobId: "/structuredContent/jobId",
    poll: { tool: "get_job_status", arguments: { jobId: "{jobId}" }, status: "/structuredContent/status", success: ["completed"], failure: ["failed"] },
    result: { tool: "get_video", arguments: { jobId: "{jobId}" } },
  },
  artifactOutputs: [{ path: "/structuredContent/videoUrl", kind: "video" }],
};
const underStructuredContent = (pointer: string) => pointer.replace(/^\/structuredContent/, "");

describe("recorded native video MCP: the asynchronous lifecycle against its real schemas", () => {
  const tool = (name: string) => toolOf(recording, name);

  it("is the recording the tests derive their roles from, and holds the three tools of the async contract", () => {
    expect(recording.kind).toBe("recording");
    expect(recording.produceTool).toBe(production.produceTool);
    for (const name of [production.produceTool, production.async.poll.tool, production.async.result.tool, production.validateTool]) {
      expect(recording.tools.map((t) => t.name), name).toContain(name);
    }
  });

  it("is a production declaration the manifest reader accepts", () => {
    expect(productionDeclarationProblem(production, 'missionTypes["render_video"]', 4)).toBeUndefined();
  });

  it("finds the job id in the produce tool's real result, as a string", () => {
    const nodes = resolvePointer(tool(production.produceTool).outputSchema as Schema, underStructuredContent(production.async.jobId));
    expect(nodes.length).toBeGreaterThan(0);
    expect(nodes.every((node) => node.type === "string")).toBe(true);
  });

  it("passes the job id, in the polling and result tools' real input, under the declared argument name", () => {
    for (const call of [production.async.poll, production.async.result]) {
      const input = tool(call.tool).inputSchema;
      const [name] = Object.entries(call.arguments).find(([, value]) => value === "{jobId}")!;
      expect(properties(input), `${call.tool} argument`).toContain(name);
      expect(required(input), `${call.tool} requires the job id`).toContain(name);
      expect(Object.keys(call.arguments).every((key) => properties(input).includes(key)), `${call.tool} takes only declared arguments`).toBe(true);
    }
  });

  it("reads the status in the polling tool's real result, and every success and failure literal is a status the server can answer", () => {
    const output = tool(production.async.poll.tool).outputSchema as Schema;
    const statuses = enumsAt(output, underStructuredContent(production.async.poll.status));
    expect(statuses.length).toBeGreaterThan(0);
    for (const literal of [...production.async.poll.success, ...production.async.poll.failure]) expect(statuses, `status ${literal}`).toContain(literal);
    expect(production.async.poll.success.filter((literal) => production.async.poll.failure.includes(literal))).toEqual([]);
  });

  it("reads the Artifact Output in the result tool's real result, as a string, and the result tool is a read", () => {
    const resultTool = tool(production.async.result.tool);
    const nodes = resolvePointer(resultTool.outputSchema as Schema, underStructuredContent(production.artifactOutputs[0].path));
    expect(nodes.length).toBeGreaterThan(0);
    expect(nodes.every((node) => node.type === "string")).toBe(true);
    expect(readOnly(resultTool)).toBe(true);
    expect(readOnly(tool(production.async.poll.tool))).toBe(true);
    expect(readOnly(tool(production.produceTool))).toBe(false);
  });

  it("names the real idempotency argument and a validate tool that is a read", () => {
    expect(properties(tool(production.produceTool).inputSchema)).toContain(production.idempotency.argument);
    expect(readOnly(tool(production.validateTool))).toBe(true);
  });

  it("answers every tool with a success and an error branch, so a pointer absent from the success branch is detected", () => {
    for (const name of [production.produceTool, production.async.poll.tool, production.async.result.tool]) {
      const branches = (tool(name).outputSchema as { oneOf: Schema[] }).oneOf;
      expect(branches.map((branch) => properties(branch).includes("errorCode")), name).toEqual([false, true]);
    }
    expect(resolvePointer(tool(production.async.result.tool).outputSchema as Schema, "/doesNotExist")).toEqual([]);
  });
});
