import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { internal } from "../_generated/api";
import schema from "../schema";
import { installTemplateRegistry } from "./helpers/template_registry.helpers";
import { TASK_SHAPE as shape, stubTaskProductionMcp, type TaskMcpOptions } from "./helpers/native_production_mcp.helpers";
import { modules, PROJECT, TYPE, templateFor, discover, seedPendingRun, agentWrites, AGENT_RESULT, runOf } from "./helpers/native_production_run.helpers";

// The submission of a production followed by Task (ADR-111): the call declares the Tasks extension, and the task the
// service answers is what the Run awaits. It is sent once.

describe("submitting a version 4 production followed by Task", () => {
  let restore: () => void;
  beforeEach(() => {
    restore = installTemplateRegistry([PROJECT], [templateFor(shape)]);
  });
  afterEach(() => {
    restore();
    vi.unstubAllGlobals();
  });

  async function submitted(options: TaskMcpOptions = {}) {
    const t = convexTest(schema, modules);
    const mcp = stubTaskProductionMcp(shape, options);
    const { runId } = await seedPendingRun(t, shape);
    await discover(t, shape);
    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});
    await agentWrites(t, runId, AGENT_RESULT);
    return { t, mcp, runId };
  }

  it("awaits the task the service started, which is the job of the Run", async () => {
    const { t, mcp, runId } = await submitted();
    const call = mcp.seen.find((request) => request.method === "tools/call")!;
    expect(call.params).toMatchObject({ _meta: { "io.modelcontextprotocol/clientCapabilities": { extensions: { "io.modelcontextprotocol/tasks": {} } } } });
    expect(mcp.called(shape.production.produceTool)).toHaveLength(1);
    const run = await runOf(t, runId);
    expect(run.status).toBe("awaiting_job");
    expect(run.mcpJob).toMatchObject({ serverName: shape.server, jobId: "task-1", jobType: shape.production.produceTool, missionType: TYPE });
  });

  it("fails the Run when the service answers no task", async () => {
    const { t, runId } = await submitted({ produceWithoutTask: true });
    const run = await runOf(t, runId);
    expect(run.status).toBe("failed");
    expect(run.errorMessage).toContain("holds no task");
  });
});
