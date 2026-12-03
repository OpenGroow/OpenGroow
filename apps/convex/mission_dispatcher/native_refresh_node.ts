"use node";

import type { ActionCtx } from "../_generated/server.js";
import type { Doc } from "../_generated/dataModel.js";
import type { AgentTemplate } from "@opengroow/agent-templates";
import { productionEndpoint, productionArtifactUrl } from "./production_endpoint_node.js";
import { loadProjectAgentApiKey } from "./awaiting_job.js";
import { callNativeProductionTool } from "./production_node.js";
import { productionDeclarationFor, productionVersionRefusal } from "./production.js";
import { readArtifactOutput, readExpiresAt, substituteJobId } from "./native_poll.js";

// A produced video stays viewable in Review after its signed URL expired (ADR-094, #285). Review asks the DECLARED result tool
// for a fresh URL with the persisted job id: no new job, no resubmission, no new Run. The poll tool is never reused for this.
// Nothing here names a tool; the Template's declaration and the shape of the answer drive everything.

export type RefreshedVideo = { status: "refreshed"; url: string; expiresAt?: string } | { status: "unavailable"; message: string };

const unavailable = (message: string): RefreshedVideo => ({ status: "unavailable", message });

export async function refreshProducedVideo(
  ctx: ActionCtx,
  mission: Pick<Doc<"missions">, "_id" | "type" | "instanceId" | "templateId">,
  run: Doc<"runs"> | null,
  template: AgentTemplate,
): Promise<RefreshedVideo> {
  const refusal = productionVersionRefusal(template.manifest);
  if (refusal) return unavailable(refusal.message);
  if (!run?.production?.fingerprint || run.missionId !== mission._id || run.instanceId !== mission.instanceId || run.templateId !== mission.templateId) {
    return unavailable("This Mission has no matching native production from which to renew the video link.");
  }
  const job = run.mcpJob;
  const production = productionDeclarationFor(template.manifest, mission.type);
  const pointer = production?.artifactOutputs?.[0]?.path;
  if (!job || !production?.async || pointer === undefined) return unavailable("This video link has expired and cannot be renewed for this Mission.");
  const declared = production.async.result;
  if (!declared) return unavailable("This video link has expired, and the production service declares no way to get a new one.");
  try {
    const apiKey = await loadProjectAgentApiKey(ctx, run.instanceId, run.templateId);
    const endpoint = productionEndpoint(ctx, template, { instanceId: run.instanceId, templateId: run.templateId }, production.server, apiKey);
    const answer = await callNativeProductionTool(endpoint, declared.tool, substituteJobId(declared.arguments, job.jobId) as Record<string, unknown>);
    const output = readArtifactOutput(answer, pointer, declared.tool);
    if (!output.ok) return unavailable(`This video link has expired and could not be renewed: ${output.message}.`);
    const expiresAt = readExpiresAt(answer, pointer);
    return { status: "refreshed", url: productionArtifactUrl(template, production.server, output.value), ...(expiresAt !== undefined ? { expiresAt } : {}) };
  } catch (err) {
    return unavailable(`This video link has expired and could not be renewed: ${err instanceof Error ? err.message : String(err)}`);
  }
}
