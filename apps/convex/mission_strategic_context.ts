import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel.js";
import { query, type QueryCtx } from "./_generated/server.js";
import { readOwnerId } from "./instance_ownership.js";
import { decisionRef, type StrategicDecisionKind } from "@opengroow/protocol/strategic-cycle";

// What a cycle Mission reaches through existing relations (ADR-108, issue #420): its cycle, its Planned Content, the
// Content Plan holding it and the decision it carries out. Nothing is copied onto the Mission: the approved plan is
// immutable, so reading it at dispatch is stable.

export type MissionStrategicContext = {
  cycle: { _id: Doc<"strategicCycles">["_id"]; number: number };
  planId: Doc<"contentPlans">["_id"];
  content: { _id: Doc<"plannedContents">["_id"]; title: string; rationale: string };
  /** `ref` is the decision as the Strategy Agent names it across cycles: `C4-d2`. */
  decision: { id: string; ref: string; kind: StrategicDecisionKind; statement: string; rationale: string };
};

/** The strategic context of a Mission, or `null` for one started outside a cycle. */
export async function strategicContextOf(
  ctx: QueryCtx,
  mission: Pick<Doc<"missions">, "strategicCycleId" | "plannedContentId">,
): Promise<MissionStrategicContext | null> {
  if (mission.strategicCycleId === undefined || mission.plannedContentId === undefined) return null;
  const cycle = await ctx.db.get(mission.strategicCycleId);
  const content = await ctx.db.get(mission.plannedContentId);
  const plan = content ? await ctx.db.get(content.planId) : null;
  const decision = plan?.decisions.find((d) => d.id === content!.decisionId);
  if (!cycle || !content || !plan || !decision) return null;
  return {
    cycle: { _id: cycle._id, number: cycle.number },
    planId: plan._id,
    content: { _id: content._id, title: content.title, rationale: content.rationale },
    decision: { id: decision.id, ref: decisionRef(cycle.number, decision.id), kind: decision.kind, statement: decision.statement, rationale: decision.rationale },
  };
}

/** For the Mission page: where the Mission comes from in the strategy, or `null`. */
export const forMission = query({
  args: { missionId: v.id("missions") },
  handler: async (ctx, { missionId }): Promise<MissionStrategicContext | null> => {
    const mission = await ctx.db.get(missionId);
    if (!mission || (await readOwnerId(ctx, mission.instanceId)) !== mission.ownerId) return null;
    return await strategicContextOf(ctx, mission);
  },
});
