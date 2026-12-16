import type { AgentTemplate } from "@opengroow/agent-templates";
import { GENERIC_PRODUCTION_SCHEMA_VERSION, isTemplateVersionRunnable, profileSchemaVersionOf } from "@opengroow/agent-templates/schema-version";

/** The `production` declaration of a Mission type in a Template manifest, if any. */
export function productionOf(manifest: AgentTemplate["manifest"], missionType: string) {
  return manifest.missionTypes?.find((t) => t.type === missionType)?.production;
}

/** Whether the manifest declares its productions on the native MCP contract (ADR-094). */
export const isNativeProduction = (manifest: AgentTemplate["manifest"]) =>
  profileSchemaVersionOf(manifest) === GENERIC_PRODUCTION_SCHEMA_VERSION && isTemplateVersionRunnable(manifest);
