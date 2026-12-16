"use node";

import { action, type ActionCtx } from "./_generated/server.js";
import { v } from "convex/values";
import { internal } from "./_generated/api.js";
import {
  RUNTIME_AI_CONFIG_SET,
  RUNTIME_OPENCLAW_EXEC,
  type ReasoningEffort,
} from "@opengroow/protocol";
import { reasoningEffortV } from "./validators.js";
import {
  enqueueInteractiveCommand,
  waitForRuntimeEvent,
} from "./runtime_commands_node";
import {
  parseRuntimeAiConfigPayload,
  parseRuntimeOpenClawExecPayload,
} from "./runtime_commands_node_parsers";

export type ProjectProviderResult = {
  ok: boolean;
  provider?: string;
  model?: string;
  output: string;
  error?: string;
};

export type ProjectDeveloperCommandResult = {
  ok: boolean;
  commandText: string;
  output: string;
  exitCode: number | null;
  error?: string;
};

async function readRuntimeResult(
  ctx: ActionCtx,
  instanceId: string,
  type: string,
  payload: unknown,
  timeoutMs?: number,
): Promise<{ type?: string; payload?: unknown; error?: string }> {
  const dispatch = await enqueueInteractiveCommand(ctx, {
    instanceId,
    type,
    payload,
  });
  if (!dispatch.accepted || !dispatch.commandId) {
    return { error: "Runtime command was not accepted" };
  }
  const result = await waitForRuntimeEvent(ctx, instanceId, dispatch.commandId, timeoutMs);
  if (!result.found) {
    return {
      error:
        result.status === 500
          ? "Runtime command dispatch failed"
          : "Runtime command timed out",
    };
  }
  return { type: result.type, payload: result.payload };
}

const THINKING_PATH = "agents.defaults.thinkingDefault";

/** Writes the Instance's default reasoning effort; returns why it could not. */
async function writeReasoningEffort(
  ctx: ActionCtx,
  instanceId: string,
  effort: ReasoningEffort | undefined,
): Promise<string | undefined> {
  const commandText = effort
    ? `openclaw config set ${THINKING_PATH} ${effort}`
    : `openclaw config unset ${THINKING_PATH}`;
  const result = await readRuntimeResult(ctx, instanceId, RUNTIME_OPENCLAW_EXEC, { commandText }, 60_000);
  const parsed = parseRuntimeOpenClawExecPayload(result.type, result.payload);
  if (!parsed) return result.error ?? "Unexpected OpenClaw command result";
  if (parsed.ok && parsed.data.exitCode === 0) return undefined;
  // Unsetting what was never set is what was asked for.
  if (!effort && parsed.data.output.includes("Config path not found")) return undefined;
  return parsed.error ?? (parsed.data.output || "OpenClaw refused the reasoning effort");
}

/**
 * Makes the Instance reason as the Provider in use asks, after a switch of
 * Provider. An Instance where no effort was ever chosen is left alone, so a
 * value set by hand in OpenClaw stays.
 */
export async function syncReasoningEffort(ctx: ActionCtx, instanceId: string): Promise<string | undefined> {
  const instance = await ctx.runQuery(internal.instances.getUniqueByOpenclawId, { openclawId: instanceId });
  const providers = instance?.providers ?? [];
  if (!providers.some((entry) => entry.reasoningEffort)) return undefined;
  const error = await writeReasoningEffort(ctx, instanceId, providers.find((entry) => entry.inUse)?.reasoningEffort);
  return error ? `Provider activated, but its reasoning effort was not applied: ${error}` : undefined;
}

export const setReasoningEffort = action({
  args: {
    instanceId: v.string(),
    kind: v.union(v.literal("apikey"), v.literal("subscription")),
    provider: v.string(),
    // Absent: back to the model's default.
    reasoningEffort: v.optional(reasoningEffortV),
  },
  handler: async (ctx, args): Promise<{ ok: boolean; error?: string }> => {
    if (!(await ctx.auth.getUserIdentity())) throw new Error("Authentication required");
    const instance = await ctx.runQuery(internal.instances.getUniqueByOpenclawId, { openclawId: args.instanceId });
    const entry = instance?.providers?.find((item) => item.provider === args.provider && item.kind === args.kind);
    if (!entry || entry.provider !== "openai") {
      return { ok: false, error: "Reasoning effort is only available for a configured OpenAI Provider" };
    }
    if (entry.inUse) {
      const error = await writeReasoningEffort(ctx, args.instanceId, args.reasoningEffort);
      if (error) return { ok: false, error };
    }
    await ctx.runMutation(internal.instances.setProviderReasoningEffortByOpenclawId, {
      openclawId: args.instanceId,
      kind: args.kind,
      provider: args.provider,
      reasoningEffort: args.reasoningEffort,
    });
    return { ok: true };
  },
});

export const configureAiProvider = action({
  args: {
    instanceId: v.string(),
    provider: v.string(),
    apiKey: v.optional(v.string()),
    model: v.string(),
    baseUrl: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<ProjectProviderResult> => {
    const instanceId = args.instanceId.trim();
    const provider = args.provider.trim();
    const model = args.model.trim();
    const payload: Record<string, string> = { provider, model };
    if (args.apiKey?.trim()) payload.apiKey = args.apiKey.trim();
    if (args.baseUrl?.trim()) payload.baseUrl = args.baseUrl.trim();
    // The runtime can spend 60s writing config and 60s waiting for activation.
    // Keep the UI waiting for that verified result rather than timing out at 15s.
    const result = await readRuntimeResult(ctx, instanceId, RUNTIME_AI_CONFIG_SET, payload, 150_000);
    const parsed = parseRuntimeAiConfigPayload(result.type, result.payload);
    if (!parsed) {
      return { ok: false, output: "", error: result.error ?? "Unexpected AI provider result" };
    }
    if (parsed.ok) {
      await ctx.runMutation(internal.instances.upsertProviderByOpenclawId, {
        openclawId: instanceId,
        kind: "apikey",
        provider: parsed.data.provider ?? provider,
        model: parsed.data.model ?? model,
        baseUrl: parsed.data.baseUrl,
        updatedAt: new Date().toISOString(),
      });
    }
    const effortError = parsed.ok ? await syncReasoningEffort(ctx, instanceId) : undefined;
    return {
      ok: parsed.ok,
      provider: parsed.data.provider ?? provider,
      model: parsed.data.model ?? model,
      output: parsed.data.output,
      error: parsed.error ?? effortError,
    };
  },
});

export const executeDeveloperCommand = action({
  args: {
    instanceId: v.string(),
    commandText: v.string(),
    timeoutMs: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<ProjectDeveloperCommandResult> => {
    const instanceId = args.instanceId.trim();
    const commandText = args.commandText.trim();
    if (!commandText) {
      return { ok: false, commandText, output: "", exitCode: null, error: "OpenClaw command is required" };
    }
    const result = await readRuntimeResult(
      ctx,
      instanceId,
      RUNTIME_OPENCLAW_EXEC,
      { commandText, timeoutMs: args.timeoutMs },
      args.timeoutMs,
    );
    const parsed = parseRuntimeOpenClawExecPayload(result.type, result.payload);
    if (!parsed) {
      return {
        ok: false,
        commandText,
        output: "",
        exitCode: null,
        error: result.error ?? "Unexpected OpenClaw command result",
      };
    }
    return {
      ok: parsed.ok,
      commandText: parsed.data.commandText ?? commandText,
      output: parsed.data.output,
      exitCode: parsed.data.exitCode ?? null,
      error: parsed.error,
    };
  },
});
