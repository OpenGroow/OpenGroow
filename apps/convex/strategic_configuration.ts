import { v } from "convex/values";
import { mutation, query } from "./_generated/server.js";
import { ownerIdFor, ownerIdsFor } from "./instance_ownership.js";
import { ensureLoopRecord, strategicConfigurationFor } from "./marketing_loop_jobs.js";
import { planningOptionsOf } from "./content_planning_jobs.js";
import {
  configurationChangeWarnings,
  strategicConfigurationOf,
  validateStrategicConfiguration,
} from "@opengroow/protocol/strategic-configuration";

// The strategic configuration of a Project, kept with its Marketing Loop (ADR-108, issue #414): cycle duration,
// Observation period and Production targets per cycle. Every Marketing Loop reading takes its targets from here.

export const get = query({
  args: { instanceId: v.string() },
  handler: async (ctx, args) => {
    if ((await ownerIdsFor(ctx, args.instanceId)) === null) return strategicConfigurationOf(undefined);
    return await strategicConfigurationFor(ctx, args.instanceId);
  },
});

/**
 * Saves the configuration; refused with every reason when the validator does not accept it. Returns what the change
 * means for the user (comparability, production frequency). It starts no work.
 */
export const save = mutation({
  args: {
    instanceId: v.string(),
    cycleDurationDays: v.number(),
    observationDays: v.number(),
    productionTargets: v.array(v.object({ contentType: v.string(), quantity: v.number(), publishTargets: v.array(v.string()) })),
  },
  handler: async (ctx, args) => {
    await ownerIdFor(ctx, args.instanceId);
    const { instanceId, ...raw } = args;
    const checked = validateStrategicConfiguration(raw, await planningOptionsOf(ctx, instanceId));
    if (!checked.ok) throw new Error(checked.errors.join(" "));
    const record = await ensureLoopRecord(ctx, instanceId);
    const warnings = configurationChangeWarnings(strategicConfigurationOf(record.strategicConfiguration), checked.value);
    await ctx.db.patch(record._id, { strategicConfiguration: checked.value, updatedAt: Date.now() });
    return { warnings };
  },
});
