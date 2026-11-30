import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readClawPackageFixture, withFile, type PackageFile } from "../../../../packages/agent-templates/src/__fixtures__/claw-package";
import type { FakeTool } from "./fake_tools_list_mcp";

// The shapes of MCP server the discovery, cache, override and refresh tests run over (ADR-094, #276). A shape is data:
// the tools a server answers to `tools/list`, how it paginates, and the manifest-only Template package that declares it.
// The tests have no code path per MCP.
//
// "public-shape" is RECONSTRUCTED from the publicly documented shape of off-the-shelf MCP servers, not recorded from a
// live server (see apps/convex/test/fixtures/mcp/public-shape/README.md). Replace its tools-list.json with a real,
// anonymised recording when one is available.

export type McpShape = {
  label: string;
  /** Claw package fixture (a manifest-only Template for that MCP). */
  fixture: string;
  templateId: string;
  server: string;
  /** Tools as `tools/list` answers them, in order; must expose `generate_image` (with an outputSchema) and `list_styles` (without). */
  tools: FakeTool[];
  /** Tools per page: more than one page when smaller than the tool count. */
  pageSize?: number;
};

const SYNTHETIC_GENERATE: FakeTool = {
  name: "generate_image",
  description: "Generates an image.",
  inputSchema: { $schema: "https://json-schema.org/draft/2020-12/schema", type: "object", properties: { prompt: { type: "string" }, size: { $ref: "#/$defs/size" } }, $defs: { size: { enum: ["s", "m"] } } },
  outputSchema: { type: "object", properties: { imageUrl: { type: "string" } } },
};
const SYNTHETIC_LIST_STYLES: FakeTool = { name: "list_styles", inputSchema: { type: "object", properties: {} } };

type RecordedPage = { tools: FakeTool[]; nextCursor?: string };
const pages = JSON.parse(readFileSync(join(import.meta.dirname, "..", "fixtures", "mcp", "public-shape", "tools-list.json"), "utf8")) as RecordedPage[];

export const SHAPES: McpShape[] = [
  { label: "synthetic fake", fixture: "generic-sync", templateId: "@example/image-generator", server: "image-mcp", tools: [SYNTHETIC_GENERATE, SYNTHETIC_LIST_STYLES] },
  {
    label: "public MCP shape (reconstructed)",
    fixture: "generic-public-shape",
    templateId: "@example/media-generator",
    server: "media-mcp",
    tools: pages.flatMap((p) => p.tools),
    pageSize: pages[0]!.tools.length,
  },
];

export const toolOf = (shape: McpShape, name: string): FakeTool => shape.tools.find((t) => t.name === name)!;

// The fixture's recipe holds a `$generate` marker, which Convex cannot store (a later ticket of the programme).
const RECIPE = "recipes/generate_image/product-photo.yml";
const PROFILE = "profiles/opengroow.yml";
const OVERRIDE_FILES = ["schemas/generate_image.input.json", "schemas/generate_image.output.json"];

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
  return withFile(files, PROFILE, (options.editProfile ?? ((p) => p))(profile));
}
