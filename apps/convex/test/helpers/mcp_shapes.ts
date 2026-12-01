import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readClawPackageFixture, withFile, type PackageFile } from "../../../../packages/agent-templates/src/__fixtures__/claw-package";
import type { FakeTool, RecordedPage } from "./fake_tools_list_mcp";

// The shapes of MCP server the discovery, cache, override and refresh tests run over (ADR-094, #276). A shape is data:
// the pages a server answers to `tools/list` and the manifest-only Template package that declares it. The tests have no
// code path per MCP: adding a recording is adding one JSON file to fixtures/mcp/recordings.
//
// Three kinds of shape, labelled so that no report can mistake one for another:
//   - "recording": a real `tools/list` answer, anonymised (fixtures/mcp/recordings). Only these are recordings.
//   - "synthetic": reconstructed by hand (fixtures/mcp/synthetic). NOT recordings.
//   - "synthetic fake": two tools written inline below, for the smallest tests.

export type McpShape = {
  label: string;
  kind: "recording" | "synthetic" | "synthetic fake";
  /** Claw package fixture (a manifest-only Template for that MCP); its tool `generate_image` is renamed to `produceTool`. */
  fixture: string;
  templateId: string;
  server: string;
  /** Tools as `tools/list` answers them, in order. */
  tools: FakeTool[];
  /** The recorded pages, replayed with their cursors. Absent for a shape the fake cuts into pages of `pageSize`. */
  pages?: RecordedPage[];
  pageSize?: number;
  /** The tool the Template's production calls: the first with an `outputSchema` that is not read-only. */
  produceTool: string;
  /** Another tool of the same server. */
  otherTool: string;
  /** A tool that has no `outputSchema`, when the server has one. */
  toolWithoutOutput?: string;
};

const SYNTHETIC_GENERATE: FakeTool = {
  name: "generate_image",
  description: "Generates an image.",
  inputSchema: { $schema: "https://json-schema.org/draft/2020-12/schema", type: "object", properties: { prompt: { type: "string" }, size: { $ref: "#/$defs/size" } }, $defs: { size: { enum: ["s", "m"] } } },
  outputSchema: { type: "object", properties: { imageUrl: { type: "string" } } },
};
const SYNTHETIC_LIST_STYLES: FakeTool = { name: "list_styles", inputSchema: { type: "object", properties: {} } };

const FIXTURES = join(import.meta.dirname, "..", "fixtures", "mcp");
const BASE = { fixture: "generic-manifest-only", templateId: "@example/media-generator", server: "media-mcp" } as const;
const BASE_TOOL = "generate_image";

function fromFiles(directory: string, kind: "recording" | "synthetic"): McpShape[] {
  return readdirSync(join(FIXTURES, directory))
    .filter((file) => file.endsWith(".json"))
    .sort()
    .map((file) => {
      const pages = JSON.parse(readFileSync(join(FIXTURES, directory, file), "utf8")) as RecordedPage[];
      const tools = pages.flatMap((page) => page.tools);
      const readOnly = (tool: FakeTool) => (tool.annotations as { readOnlyHint?: boolean } | undefined)?.readOnlyHint === true;
      const produce = tools.find((t) => t.outputSchema !== undefined && !readOnly(t)) ?? tools.find((t) => t.outputSchema !== undefined);
      if (!produce || tools.length < 2) throw new Error(`${directory}/${file}: needs at least two tools, one with an outputSchema`);
      return {
        ...BASE,
        label: `${kind} ${file.replace(/\.json$/, "")}`,
        kind,
        tools,
        pages,
        produceTool: produce.name,
        otherTool: tools.find((t) => t.name !== produce.name)!.name,
        toolWithoutOutput: tools.find((t) => t.outputSchema === undefined)?.name,
      };
    });
}

export const RECORDINGS = fromFiles("recordings", "recording");
export const SYNTHETIC = fromFiles("synthetic", "synthetic");

export const SHAPES: McpShape[] = [
  {
    label: "synthetic fake, two inline tools",
    kind: "synthetic fake",
    fixture: "generic-sync",
    templateId: "@example/image-generator",
    server: "image-mcp",
    tools: [SYNTHETIC_GENERATE, SYNTHETIC_LIST_STYLES],
    produceTool: BASE_TOOL,
    otherTool: "list_styles",
    toolWithoutOutput: "list_styles",
  },
  ...RECORDINGS,
  ...SYNTHETIC,
];

/** What the fake serves for the shape: the recorded pages replayed, else the tools cut into pages. `edit` maps every tool (a server that changed). */
export function serveShape(shape: McpShape, edit: (tool: FakeTool) => FakeTool = (tool) => tool) {
  return shape.pages
    ? { tools: shape.tools.map(edit), pages: shape.pages.map((page) => ({ ...page, tools: page.tools.map(edit) })) }
    : { tools: shape.tools.map(edit), pageSize: shape.pageSize };
}

/** Replaces the schemas of the shape's production tool, keeping its pages. */
export const changeProduceTool = (shape: McpShape, change: Partial<Pick<FakeTool, "inputSchema" | "outputSchema">>) =>
  serveShape(shape, (tool) => (tool.name === shape.produceTool ? { ...tool, ...change } : tool));

/** Number of `tools/list` calls one full discovery makes. */
export const pageCount = (shape: McpShape) => shape.pages?.length ?? Math.ceil(shape.tools.length / (shape.pageSize ?? shape.tools.length));

export const toolOf = (shape: McpShape, name: string): FakeTool => shape.tools.find((t) => t.name === name)!;

// The fixture's recipe holds a `$generate` marker, which Convex cannot store until the `$`-key codec lands (a parallel
// change): the helper still replaces it for the install tests that go through the store. No test of the dialect and
// fingerprint work depends on it, and it goes away with the codec.
const RECIPE = `recipes/${BASE_TOOL}/product-photo.yml`;
const PROFILE = "profiles/opengroow.yml";
const OVERRIDE_FILES = [`schemas/${BASE_TOOL}.input.json`, `schemas/${BASE_TOOL}.output.json`];

/** The shape's package as the install receives it: its own name and version, a storable recipe, optional Schema Overrides. */
export function shapeFiles(shape: McpShape, options: { version?: string; withOverrides?: boolean; editProfile?: (yaml: string) => string } = {}): PackageFile[] {
  let files = withFile(readClawPackageFixture(shape.fixture), "package.json", JSON.stringify({ name: shape.templateId, version: options.version ?? "1.0.0", openclaw: { claw: "CLAW.md" } }));
  const recipe = files.find((f) => f.path === RECIPE)!.content;
  files = withFile(files, RECIPE, recipe.replace(/ {2}prompt:\n {4}\$generate: .*\n/, "  prompt: A premium product photograph.\n"));
  let profile = files.find((f) => f.path === PROFILE)!.content;
  if (options.withOverrides) {
    for (const path of OVERRIDE_FILES) files = withFile(files, path, readClawPackageFixture("generic-overrides").find((f) => f.path === path)!.content);
    profile = profile.replace("    publish:\n", "      schemaOverrides:\n        input: schemas/generate_image.input.json\n        output: schemas/generate_image.output.json\n    publish:\n");
  }
  files = withFile(files, PROFILE, (options.editProfile ?? ((p) => p))(profile));
  return shape.produceTool === BASE_TOOL ? files : files.map((file) => ({ path: file.path.replaceAll(BASE_TOOL, shape.produceTool), content: file.content.replaceAll(BASE_TOOL, shape.produceTool) }));
}
