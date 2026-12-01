import { describe, expect, it } from "vitest";
import { jsonSchemaProblem } from "../../../packages/agent-templates/src/json-schema-structure";
import { RECORDINGS, SHAPES, SYNTHETIC } from "./helpers/mcp_shapes.helpers";
import { stubToolsListMcp } from "./helpers/fake_tools_list_mcp.helpers";

// Guards on the MCP fixture directory (ADR-094, #276): what counts as a recording, that none holds an identifier, and that
// every recorded and synthetic schema is a valid schema in its own dialect.

const urlsIn = (value: unknown): string[] => JSON.stringify(value).match(/https?:\/\/[^"\\\s]+/g) ?? [];
const ALLOWED_URL = /^https?:\/\/(json-schema\.org\/|([a-z0-9-]+\.)*example\.com(\/|$))/;
const FORBIDDEN = [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}/, /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/, /\b(sk|pk|key|tok)[-_][A-Za-z0-9]{16,}/];

describe("MCP fixtures", () => {
  it("holds at least one real recording, and the synthetic shapes are never counted as one", () => {
    expect(RECORDINGS.length).toBeGreaterThanOrEqual(1);
    expect(RECORDINGS.every((shape) => shape.kind === "recording" && shape.label.startsWith("recording "))).toBe(true);
    expect(SYNTHETIC.every((shape) => shape.kind === "synthetic" && shape.label.startsWith("synthetic "))).toBe(true);
    expect(SHAPES.filter((shape) => shape.kind === "recording")).toEqual(RECORDINGS);
  });

  describe.each(SHAPES)("$label", (shape) => {
    it("holds no URL but a JSON Schema dialect or example.com, and no email, UUID or key", () => {
      // The nil and max UUIDs are constants of a `format: uuid` pattern, not identifiers.
      const pages = JSON.stringify(shape.pages ?? shape.tools).replaceAll("00000000-0000-0000-0000-000000000000", "").replaceAll("ffffffff-ffff-ffff-ffff-ffffffffffff", "");
      expect(urlsIn(shape.pages ?? shape.tools).filter((url) => !ALLOWED_URL.test(url))).toEqual([]);
      for (const pattern of FORBIDDEN) expect(pages).not.toMatch(pattern);
    });

    it("has only valid JSON Schema documents, whatever the dialect", () => {
      for (const tool of shape.tools) {
        expect(jsonSchemaProblem(tool.inputSchema), `${tool.name} inputSchema`).toBeUndefined();
        if (tool.outputSchema !== undefined) expect(jsonSchemaProblem(tool.outputSchema), `${tool.name} outputSchema`).toBeUndefined();
      }
    });

    it("is replayed by the fake faithfully, page by page, with the recorded cursors", async () => {
      if (!shape.pages) return;
      stubToolsListMcp({ tools: shape.tools, pages: shape.pages });
      const answers: unknown[] = [];
      let cursor: string | undefined;
      do {
        const response = await fetch("https://images.example.com/mcp", { method: "POST", body: JSON.stringify({ id: 1, method: "tools/list", params: cursor ? { cursor } : {} }), headers: {} } as RequestInit);
        const { result } = (await response.json()) as { result: { nextCursor?: string } };
        answers.push(result);
        cursor = result.nextCursor;
      } while (cursor);
      expect(answers).toEqual(shape.pages);
    });
  });
});
