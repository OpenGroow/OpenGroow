import { vi } from "vitest";

// An in-test fake of a production MCP (the Recipe Schema, `validate_recipe`), built from the wire shapes of the
// production contract: no dependency on any other repository. A recipe is valid when it has a `scenes` array.

export const FAKE_MCP_URL = "https://video-mcp.example.com/mcp";

export type FakeMcpOptions = {
  /** The schemaVersion the server answers with. */
  schemaVersion?: string;
  /** No answer at all: fetch rejects. */
  unreachable?: boolean;
  /** The `revision` of the Recipe Schema (contract v2). Mutable between calls: a change is a changed schema. */
  revision?: string;
  /** Defaults the server applies: `validate_recipe` answers the recipe with these added where it left them out. */
  defaults?: Record<string, unknown>;
  /** Answers like a v1 server: no `revision`, no resolved recipe. */
  v1?: boolean;
  /** `validate_recipe` answers a `schema_version_mismatch` conflict. */
  versionMismatch?: boolean;
};

export type FakeMcp = {
  calls: Array<{ tool: string; args: Record<string, unknown>; authorization: string | null }>;
  options: FakeMcpOptions;
};

function reply(body: unknown) {
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function ok(payload: unknown) {
  return reply({ result: { content: [{ type: "text", text: JSON.stringify(payload) }] } });
}

function toolError(envelope: unknown) {
  return reply({ result: { isError: true, content: [{ type: "text", text: JSON.stringify(envelope) }] } });
}

/** Installs the fake as the global `fetch`. Call `vi.unstubAllGlobals()` after the test. */
export function stubProductionMcp(options: FakeMcpOptions = {}): FakeMcp {
  const fake: FakeMcp = { calls: [], options };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: { body: string; headers: Record<string, string> }) => {
      if (fake.options.unreachable) throw new TypeError("fetch failed");
      const rpc = JSON.parse(init.body) as { params: { name: string; arguments: Record<string, unknown> } };
      const { name, arguments: args } = rpc.params;
      fake.calls.push({ tool: name, args, authorization: init.headers.Authorization ?? null });
      const schemaVersion = fake.options.schemaVersion ?? "2";
      if (name === "get_recipe_schema") {
        return ok({ schemaVersion, ...(fake.options.v1 ? {} : { revision: fake.options.revision ?? "rev-1" }), schema: { type: "object", required: ["scenes"] } });
      }
      if (name === "get_content_schema") return ok({ schemaVersion, schema: { type: "object" } });
      if (name === "validate_manifest") {
        // The version is an opaque string: a number (or any other version than the server's) is a mismatch.
        const manifest = args.manifest as Record<string, unknown> | undefined;
        if (manifest?.schemaVersion !== schemaVersion) {
          return toolError({
            isError: true,
            errorCategory: "conflict",
            errorCode: "schema_version_mismatch",
            isRetryable: false,
            message: "Schema version mismatch",
            details: { supportedSchemaVersion: schemaVersion },
          });
        }
        return ok({ valid: true, schemaVersion });
      }
      if (name === "validate_recipe") {
        if (fake.options.versionMismatch) {
          return toolError({
            isError: true,
            errorCategory: "conflict",
            errorCode: "schema_version_mismatch",
            isRetryable: false,
            message: "Recipe Schema version changed",
            details: { supportedSchemaVersion: "2" },
          });
        }
        const recipe = args.recipe as Record<string, unknown> | undefined;
        if (!recipe || !Array.isArray(recipe.scenes)) {
          return toolError({
            isError: true,
            errorCategory: "validation",
            errorCode: "recipe_invalid",
            isRetryable: true,
            message: "The recipe is not valid",
            issues: [{ path: "recipe.scenes", problem: "is required", expected: "array" }],
          });
        }
        return ok({ valid: true, schemaVersion, ...(fake.options.v1 ? {} : { recipe: { ...fake.options.defaults, ...recipe } }) });
      }
      throw new Error(`fake MCP: unknown tool ${name}`);
    }),
  );
  return fake;
}
