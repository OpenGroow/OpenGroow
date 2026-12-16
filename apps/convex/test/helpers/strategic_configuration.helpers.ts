import type { convexTest } from "convex-test";
import type { ProductionTarget } from "@opengroow/protocol/strategic-configuration";

/**
 * Stores Production targets on the Project's Marketing Loop as they are, without the validation of
 * `strategic_configuration.save`: for loop readings whose setup does not offer every format or channel.
 */
export async function setProductionTargets(t: ReturnType<typeof convexTest>, instanceId: string, productionTargets: ProductionTarget[]): Promise<void> {
  await t.run(async (ctx) => {
    const record = (await ctx.db.query("marketingLoops").collect()).find((loop) => loop.instanceId === instanceId);
    const strategicConfiguration = { cycleDurationDays: 7, observationDays: 30, productionTargets };
    if (record) await ctx.db.patch(record._id, { strategicConfiguration });
    else await ctx.db.insert("marketingLoops", { instanceId, chosenJobs: {}, strategicConfiguration, createdAt: 0, updatedAt: 0 });
  });
}
