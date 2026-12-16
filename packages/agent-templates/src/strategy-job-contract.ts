import type { InternalMcpToolName } from "./internal-mcp";

/**
 * What a Template declaring a strategy Job type must also declare (ADR-098,
 * #355): the Internal MCP tools without which its Run cannot produce a valid
 * result, and the context provider that gives it the Run's pins. The public
 * contract is written in docs/TEMPLATE_DEVELOPMENT.md.
 *
 * An install rule, not a manifest rule: stored snapshots are read again on
 * every resolve and must stay readable.
 */
const STRATEGY_JOB_CONTRACTS: Record<string, { tools: readonly InternalMcpToolName[]; contextProvider: string }> = {
  // The memory it consolidates, the measures of the cycles by age, and the ids its references may name (ADR-085).
  strategic_review: {
    tools: ["get_strategic_memory", "get_analytics_summary", "list_publications", "list_production_recipes"],
    contextProvider: "strategic-cycle-report",
  },
  // The memory it plans from, the Recipe and Mission type of each item, and the Source some types require (ADR-086).
  content_planning: {
    tools: ["get_strategic_memory", "list_production_recipes", "list_sources"],
    contextProvider: "strategic-cycle-plan",
  },
};

type DeclaringManifest = {
  id: string;
  jobTypes?: readonly { type: string }[];
  mcpServers: readonly { internal?: { tools: readonly string[] } }[];
  contextProviders?: readonly string[];
};

/** Returns the refusal naming what is missing, or undefined. */
export function strategyJobContractProblem(manifest: DeclaringManifest): string | undefined {
  const tools = new Set(manifest.mcpServers.flatMap((server) => server.internal?.tools ?? []));
  const problems = (manifest.jobTypes ?? []).flatMap(({ type }) => {
    const contract = STRATEGY_JOB_CONTRACTS[type];
    if (!contract) return [];
    const missing: string[] = [];
    const absent = contract.tools.filter((tool) => !tools.has(tool));
    if (absent.length > 0) missing.push(`the Internal MCP tool${absent.length > 1 ? "s" : ""} ${absent.join(", ")}`);
    if (!manifest.contextProviders?.includes(contract.contextProvider)) missing.push(`the context provider "${contract.contextProvider}"`);
    return missing.length > 0 ? [`the Job type "${type}" needs ${missing.join(" and ")}`] : [];
  });
  return problems.length > 0 ? `Template "${manifest.id}" is refused: ${problems.join("; ")}` : undefined;
}
