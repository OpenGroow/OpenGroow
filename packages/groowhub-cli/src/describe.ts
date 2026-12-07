/**
 * `groowhub describe <archive.tgz>`: what a package archive holds, as the product reads it, as JSON.
 * The website's catalogue generator works from this output, so it never reads a package itself (ADR-096).
 * Only what a visitor may see: no prompt, no server URL or header, no default or placeholder value.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { clawPackageToTemplate } from "../../agent-templates/src/claw-package.js";
import { readPackageArchive } from "../../agent-templates/src/git-archive.js";
import type { PackageContents } from "../../agent-templates/src/package-entries.js";
import { presentationImagesProblem } from "../../agent-templates/src/presentation-image.js";
import { flattenRequirementFields } from "../../agent-templates/src/requirements.js";
import { parseAnalyticsManifest } from "../../publisher-sdk/src/analytics.js";
import { parseCapabilities } from "../../publisher-sdk/src/capabilities.js";
import { parsePublisherManifest } from "../../publisher-sdk/src/manifest.js";

type Identity = { id: string; version: string; description: string };

function reader(contents: PackageContents) {
  const files = new Map(contents.files.map((file) => [file.path, file.content]));
  const json = (path: string): unknown => {
    const content = files.get(path);
    if (content === undefined) throw new Error(`${path} is missing`);
    try {
      return JSON.parse(content);
    } catch {
      throw new Error(`${path} is not valid JSON`);
    }
  };
  const identity = (): Identity => {
    const pkg = json("package.json") as { name?: unknown; version?: unknown; description?: unknown };
    if (typeof pkg.name !== "string" || typeof pkg.version !== "string") throw new Error("package.json needs a name and a version");
    return { id: pkg.name, version: pkg.version, description: typeof pkg.description === "string" ? pkg.description : "" };
  };
  return { files, json, identity };
}

function describeAgent(contents: PackageContents) {
  const { files, identity } = reader(contents);
  const converted = clawPackageToTemplate(Object.fromEntries(files));
  if (!converted.ok) throw new Error(converted.reason);
  const { template } = converted;
  const { manifest } = template;
  const problem = presentationImagesProblem(template, contents.images.map((i) => i.path));
  if (problem) throw new Error(problem);

  const digests = new Map(contents.images.map((i) => [i.path, `sha256:${createHash("sha256").update(i.bytes).digest("hex")}`]));
  const imageOf = (path: string | undefined) => (path === undefined ? null : { path, sha256: digests.get(path)! });
  const missionTypes = manifest.missionTypes ?? [];
  const tools = manifest.machinePrerequisites ?? [];

  return {
    type: "agent" as const,
    ...identity(),
    name: manifest.name,
    description: manifest.description,
    category: manifest.category,
    image: imageOf(template.image),
    missionTypes: missionTypes.map((m) => ({ type: m.type, label: m.label, kind: m.kind ?? null, contentType: m.publish?.kind ?? null })),
    dependencies: {
      mcpServers: manifest.mcpServers.map((s) => s.name),
      httpServers: (manifest.httpServers ?? []).map((s) => s.name),
      skills: (manifest.skills ?? []).map(({ source, spec, version }) => ({ source, spec, version })),
      plugins: (template.plugins ?? []).map((p) => p.id),
    },
    prerequisites: {
      tools: tools.map(({ name, minVersion, instructionsUrl }) => ({ name, ...(minVersion ? { minVersion } : {}), instructionsUrl })),
      programs: tools.flatMap((t) => t.externalPrerequisites ?? []).map(({ name, instructionsUrl }) => ({ name, instructionsUrl })),
    },
    requirements: flattenRequirementFields(manifest.requirements).map(({ key, label, type, required }) => ({ key, label, type, required })),
    recipes: (template.recipes ?? []).map((recipe) => ({
      id: recipe.id,
      missionType: recipe.missionType,
      name: recipe.name,
      description: recipe.description,
      image: imageOf(recipe.image),
      instructions: recipe.instructions,
      constraints: recipe.constraints,
      parameters: recipe.technicalRecipe ?? null,
      path: missionTypes.find((m) => m.type === recipe.missionType)!.recipes!.find((r) => r.id === recipe.id)!.path,
    })),
  };
}

function describePublisher(contents: PackageContents) {
  const { json, identity } = reader(contents);
  const parsed = parsePublisherManifest(json("manifest.json"));
  if (!parsed.ok) throw new Error(parsed.error);
  const { name, icon } = parsed.manifest;
  return { type: "publisher" as const, ...identity(), name, icon: icon ?? null, capabilities: parseCapabilities(json("data/capabilities.json")).platforms };
}

function describeAnalytics(contents: PackageContents) {
  const { json, identity } = reader(contents);
  const parsed = parseAnalyticsManifest(json("manifest.json"));
  if (!parsed.ok) throw new Error(parsed.error);
  const { name, icon, metrics, publisher } = parsed.manifest;
  return { type: "analytics" as const, ...identity(), name, icon: icon ?? null, capabilities: { metrics }, publisher: publisher ?? null };
}

/** The kind is read from what the archive holds: a Claw package, or an Integration's data file. */
export function describeArchive(file: string) {
  const contents = readPackageArchive(readFileSync(file));
  const paths = new Set(contents.files.map((f) => f.path));
  if (paths.has("CLAW.md")) return describeAgent(contents);
  if (paths.has("data/capabilities.json")) return describePublisher(contents);
  if (paths.has("data/metrics.json")) return describeAnalytics(contents);
  throw new Error("Not a hub package: expected CLAW.md, data/capabilities.json or data/metrics.json");
}
