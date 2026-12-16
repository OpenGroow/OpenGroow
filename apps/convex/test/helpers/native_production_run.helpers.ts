import { expect } from "vitest";
import type { convexTest } from "convex-test";
import { internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { RUNTIME_OPENCLAW_EXEC, RUNTIME_OPENCLAW_EXEC_RESULT, RUNTIME_WORKSPACE_FILE_READ, RUNTIME_WORKSPACE_FILE_READ_RESULT, buildRuntimeResultEventId } from "@opengroow/protocol";
import { fixtureTemplate } from "./template_registry.helpers";
import type { NativeShape, NativeTool } from "./native_production_mcp.helpers";
import { schemaFingerprint } from "../../mcp_tool_schemas";

// The harness of the native production tests: a discovered server, a pending Mission Run, and the Agent writing its result.

// `commands_node` is left out: its scheduled dispatch would run between two tests and break their transactions.
export const modules = {
  "../_generated/api.ts": () => import("../../_generated/api.js"),
  "../commands.ts": () => import("../../commands.js"),
  "../connect_tickets.ts": () => import("../../connect_tickets.js"),
  "../connect_tickets_node.ts": () => import("../../connect_tickets_node.js"),
  "../events.ts": () => import("../../events.js"),
  "../health.ts": () => import("../../health.js"),
  "../http.ts": () => import("../../http.js"),
  "../instances.ts": () => import("../../instances.js"),
  "../instances_node.ts": () => import("../../instances_node.js"),
  "../missions.ts": () => import("../../missions.js"),
  "../runs.ts": () => import("../../runs.js"),
  "../runs_native_production.ts": () => import("../../runs_native_production.js"),
  "../project_agents.ts": () => import("../../project_agents.js"),
  "../project_agents_node.ts": () => import("../../project_agents_node.js"),
  "../runtime_commands_node.ts": () => import("../../runtime_commands_node.js"),
  "../mission_dispatcher.ts": () => import("../../mission_dispatcher.js"),
  "../mission_dispatcher_node.ts": () => import("../../mission_dispatcher_node.js"),
  "../mcp_tool_schemas.ts": () => import("../../mcp_tool_schemas.js"),
  "../mcp_discovery_state.ts": () => import("../../mcp_discovery_state.js"),
  "../mcp_tool_refresh.ts": () => import("../../mcp_tool_refresh.js"),
  "../project_templates.ts": () => import("../../project_templates.js"),
  "../schedules.ts": () => import("../../schedules.js"),
  "../recipe_save.ts": () => import("../../recipe_save.js"),
};

export type T = ReturnType<typeof convexTest>;
export type Json = Record<string, unknown>;

export const PROJECT = "inst-native-production";
export const OWNER = "owner-native-production";
export const API_KEY = "key-native-production";
export const TYPE = "render_video";
export const DRAFT = { kind: "video", caption: "Watch this", title: "A clip", tags: ["spring"] };

export const templateFor = (shape: Omit<NativeShape, "answers">, options: { kind?: string; idempotent?: boolean } = {}) => {
  const { idempotent = true, kind = "video" } = options;
  const { idempotency: _idempotency, ...rest } = shape.production;
  return fixtureTemplate(shape.templateId, {
    schemaVersion: 4,
    mcpServers: [{ name: shape.server, transport: "streamable-http", url: "https://video.example.com/mcp" }],
    missionTypes: [
      {
        type: TYPE, kind: "creative", label: "Render a video", payload: "{}", agentsMd: "render_video.md",
        production: { server: shape.server, ...rest, ...(idempotent ? { idempotency: shape.production.idempotency } : {}), artifactOutputs: [{ path: "/structuredContent/videoUrl", kind }] },
        publish: { kind: kind === "audio" ? "video" : kind },
      },
    ],
  } as never);
};

/** The server's produce tool no longer demands an idempotency key (the idempotency of a server that has none). */
export function withoutKey(tools: NativeTool[], shape: Omit<NativeShape, "answers">): NativeTool[] {
  const argument = shape.production.idempotency.argument;
  const strip = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(strip);
    if (typeof node !== "object" || node === null) return node;
    return Object.fromEntries(
      Object.entries(node as Json).map(([key, value]) => [key, key === "required" && Array.isArray(value) ? value.filter((name) => name !== argument) : strip(value)]),
    );
  };
  return tools.map((tool) => (tool.name === shape.production.produceTool ? { ...tool, inputSchema: strip(tool.inputSchema) as Json } : tool));
}

export const discover = (t: T, shape: Omit<NativeShape, "answers">, tools: NativeTool[] = shape.tools, state: "ready" | "unreachable" = "ready") =>
  t.mutation(internal.mcp_tool_schemas.recordDiscovery, {
    instanceId: PROJECT,
    templateId: shape.templateId,
    discovered: [
      {
        server: shape.server,
        tools: tools.map((tool) => ({ name: tool.name, inputSchemaJson: JSON.stringify(tool.inputSchema), ...(tool.outputSchema ? { outputSchemaJson: JSON.stringify(tool.outputSchema) } : {}) })),
      },
    ],
    states: [{ server: shape.server, state, declarationDigest: "digest" }],
  });

export const fingerprintOf = (shape: Omit<NativeShape, "answers">, tools: NativeTool[] = shape.tools) => {
  const tool = tools.find((candidate) => candidate.name === shape.production.produceTool)!;
  return schemaFingerprint(JSON.stringify(tool.inputSchema), tool.outputSchema ? JSON.stringify(tool.outputSchema) : undefined);
};

/** A Mission pending its first Run, its Recipe Snapshot holding the Technical Recipe. */
export async function seedPendingRun(t: T, shape: Omit<NativeShape, "answers">, snapshot: { technicalRecipe?: Json } = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert("projectAgents", {
      instanceId: PROJECT, templateId: shape.templateId, workspaceKey: "ws-native", openclawAgentName: "video", status: "active",
      mcpServerKeys: [], config: { apiKey: API_KEY }, createdAt: now, updatedAt: now,
    });
    const recipeId = await ctx.db.insert("productionRecipes", { instanceId: PROJECT, templateId: shape.templateId, missionType: TYPE, name: "Reel", description: "" });
    const missionId = await ctx.db.insert("missions", {
      ownerId: OWNER, instanceId: PROJECT, templateId: shape.templateId, type: TYPE, payload: {}, status: "todo",
      recipeSnapshot: {
        recipeId, recipeName: "Reel", version: 1,
        technicalRecipe: snapshot.technicalRecipe ?? shape.recipe,
        instructions: "Write a calm hook.", constraints: [],
      },
      brief: "Announce the spring launch.", createdAt: now, updatedAt: now,
    });
    const runId = await ctx.db.insert("runs", {
      missionId, ownerId: OWNER, instanceId: PROJECT, templateId: shape.templateId, agentName: "video", sessionKey: `mega-mission-${missionId}`,
      status: "pending", createdAt: now, updatedAt: now,
    });
    return { missionId, runId };
  });
}

/** The Agent finished: exec ok, then its result file read back by the next tick. */
export async function agentWrites(t: T, runId: Id<"runs">, resultFile: unknown) {
  const exec = await t.run(async (ctx) => (await ctx.db.get(runId))!.dispatchCommandId!);
  await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert("events", { instanceId: PROJECT, eventId: buildRuntimeResultEventId(exec), type: RUNTIME_OPENCLAW_EXEC_RESULT, payload: { ok: true }, ts: now, createdAt: now });
  });
  await t.action(internal.mission_dispatcher_node.reconcileRuns, {});
  const read = await t.run(async (ctx) => (await ctx.db.get((await ctx.db.get(runId))!.resultReadCommandId!))!);
  expect(read.type).toBe(RUNTIME_WORKSPACE_FILE_READ);
  await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert("events", {
      instanceId: PROJECT, eventId: buildRuntimeResultEventId(read._id), type: RUNTIME_WORKSPACE_FILE_READ_RESULT,
      payload: { ok: true, data: { content: JSON.stringify(resultFile) } }, ts: now, createdAt: now,
    });
  });
  await t.action(internal.mission_dispatcher_node.reconcileRuns, {});
}

export const AGENT_RESULT = { status: "success", summary: "Submitted.", content: {}, publishable: DRAFT };
/** How a failed Run ended: `markFailed` writes `<code>: <message>`. */
export const failure = (run: { status: string; errorMessage?: string | undefined }) => ({ status: run.status, code: run.errorMessage?.split(":")[0] });
export const runOf = (t: T, runId: Id<"runs">) => t.run(async (ctx) => (await ctx.db.get(runId))!);
export const execCommands = (t: T) => t.run(async (ctx) => (await ctx.db.query("commands").collect()).filter((c) => c.type === RUNTIME_OPENCLAW_EXEC));
export const contextOf = (t: T, missionId: Id<"missions">) =>
  t.run(async (ctx) => {
    const exec = (await ctx.db.query("commands").collect()).find((c) => c.type === RUNTIME_OPENCLAW_EXEC)!;
    const files = (exec.payload as { filesToWrite: Array<{ filePath: string; content: string }> }).filesToWrite;
    return files.find((f) => f.filePath === `missions/${missionId}/context.md`)!.content;
  });

