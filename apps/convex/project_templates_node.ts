"use node";

import { action } from "./_generated/server.js";
import { internal } from "./_generated/api.js";
import { v } from "convex/values";
import { clawPackageToTemplate } from "@opengroow/agent-templates";
import { presentationImagesProblem, readImage, type PackageImage } from "@opengroow/agent-templates/presentation-image";
import type { AgentManifest } from "@opengroow/agent-templates/types";
import { buildInstallationPlan, type InstallationPlan } from "@opengroow/agent-templates/installation-plan";
import { assetField, fetchGitPackage, type GitOrigin } from "@opengroow/agent-templates/git-archive";
import { fetchHubIndex, type HubEntry, type HubIndex, type HubVerification } from "@opengroow/agent-templates/hub-index";
import { isNewerVersion, versionOfHubTag } from "@opengroow/agent-templates/update-plan";
import { messageOf } from "./error_message.js";
import { env } from "./env.js";
import { requireAuthenticatedUser, requireInstanceOwner } from "./project_agents/auth.js";
import { assertLocalFolderInstallAllowed } from "./local_folder_gate.js";
import { discardingUploads, withStagedImages } from "./template_images.js";
import { imageRefsV } from "./template_image_store.js";
import { packageFilesV, toClawFiles, validatePackage, type PackageFile } from "./template_registry_store.js";

/**
 * Add Agent from the hub (#668). The hub is a GitHub repository whose
 * `index.json` lists installable Templates (repository, tag, release archive
 * digest, category, trust level); its location is configured by
 * `OPENGROOW_HUB_REPOSITORY` / `OPENGROOW_HUB_REF`. Installing an entry downloads
 * the release and verifies it against the digest recorded in the index, never
 * one supplied by the caller: the client only names a Template id.
 */

export type HubCatalogueEntry = {
  templateId: string;
  name: string;
  description: string;
  category: string;
  tag: string;
  verification: HubVerification;
};

const toCatalogueEntry = (entry: HubEntry): HubCatalogueEntry => ({
  templateId: entry.id,
  name: entry.name,
  description: entry.description,
  category: entry.category,
  tag: entry.tag,
  verification: entry.verification,
});

const loadHubIndex = () =>
  fetchHubIndex({
    repository: env.OPENGROOW_HUB_REPOSITORY,
    ref: env.OPENGROOW_HUB_REF,
    fetch: (url) => fetch(url),
  });

/** The hub's Templates with their trust badge. A hub that cannot be read is reported, so the rest of the catalogue still shows. */
export const hubCatalogue = action({
  args: {},
  handler: async (ctx): Promise<{ entries: HubCatalogueEntry[]; error?: string }> => {
    await requireAuthenticatedUser(ctx);
    try {
      return { entries: (await loadHubIndex()).packages.map(toCatalogueEntry) };
    } catch (error) {
      return { entries: [], error: messageOf(error) };
    }
  },
});

type HubDownload = { files: PackageFile[]; images: PackageImage[]; gitOrigin: GitOrigin; manifest: AgentManifest; imagePath?: string };

/** Downloads the entry's release, verified against the index's digest, and checks it is the Template the entry names. */
async function downloadHubTemplate(templateId: string, index?: HubIndex): Promise<HubDownload> {
  const entry = (index ?? (await loadHubIndex())).packages.find((candidate) => candidate.id === templateId);
  if (!entry) throw new Error(`Template ${templateId} is not listed in the hub`);
  const { files, images, gitOrigin } = await fetchGitPackage({
    repository: entry.repository,
    tag: entry.tag,
    ...assetField(entry.asset),
    digest: entry.digest,
    fetch: (url) => fetch(url),
  });
  const converted = clawPackageToTemplate(toClawFiles(files));
  if (!converted.ok) throw new Error(converted.reason);
  const manifest = converted.template.manifest;
  if (manifest.id !== entry.id) {
    throw new Error(`The hub lists ${entry.id} but the package declares ${manifest.id}. Installation refused`);
  }
  const problem = presentationImagesProblem(converted.template, images.map((i) => i.path));
  if (problem) throw new Error(problem);
  return { files, images, gitOrigin, manifest, imagePath: converted.template.image };
}

type OwnedResult = { ok: true } | { ok: false; errorMessage: string };

async function requireOwner(ctx: Parameters<typeof requireAuthenticatedUser>[0], instanceId: string): Promise<OwnedResult> {
  const user = await requireAuthenticatedUser(ctx);
  return await requireInstanceOwner(ctx, instanceId, user);
}

/** The Agent's image of a verified download, inline: nothing is stored by a preview. */
function agentImageDataUrl(images: readonly PackageImage[], path: string | undefined): string | undefined {
  const image = images.find((candidate) => candidate.path === path);
  if (!image) return undefined;
  const read = readImage(image.path, image.bytes);
  return read.ok ? `data:image/${read.image.format};base64,${Buffer.from(image.bytes).toString("base64")}` : undefined;
}

/**
 * What adding a hub Template would do (its requirements and installation
 * plan), from a verified download, before anything is installed.
 */
export const previewHubTemplate = action({
  args: { instanceId: v.string(), templateId: v.string() },
  handler: async (
    ctx,
    { instanceId, templateId },
  ): Promise<{ status: "ok"; manifest: AgentManifest; plan: InstallationPlan; image?: string } | { status: "error"; errorMessage: string }> => {
    const owner = await requireOwner(ctx, instanceId);
    if (!owner.ok) return { status: "error", errorMessage: owner.errorMessage };
    try {
      const { manifest, images, imagePath } = await downloadHubTemplate(templateId);
      const image = agentImageDataUrl(images, imagePath);
      return { status: "ok", manifest, plan: buildInstallationPlan(manifest), ...(image ? { image } : {}) };
    } catch (error) {
      return { status: "error", errorMessage: messageOf(error) };
    }
  },
});

/** Installs a hub Template into the Project's registry (origin `hub`) and reconciles the Instance. Activation is a separate step (`addProjectAgent`). */
export const installHubTemplate = action({
  args: { instanceId: v.string(), templateId: v.string() },
  handler: async (
    ctx,
    { instanceId, templateId },
  ): Promise<{ status: "installed"; templateId: string; version: string } | { status: "error"; errorMessage: string }> => {
    const owner = await requireOwner(ctx, instanceId);
    if (!owner.ok) return { status: "error", errorMessage: owner.errorMessage };
    try {
      const { files, images, gitOrigin } = await downloadHubTemplate(templateId);
      const installed = await withStagedImages(ctx, instanceId, images, (refs) =>
        ctx.runAction(internal.template_install_local.addFromHub, { projectId: instanceId, files, images: refs, gitOrigin }),
      );
      return { status: "installed", templateId: installed.templateId, version: installed.version };
    } catch (error) {
      return { status: "error", errorMessage: messageOf(error) };
    }
  },
});

/**
 * Offers the hub's newer versions of the Project's hub Templates (#669): for
 * each Template installed from the hub whose index entry names a newer
 * version, the release is downloaded, verified against the index and offered
 * (`offerHubUpdate`), so the updates panel shows it with its plan. Nothing is
 * applied. A version already offered is not downloaded again. A hub that
 * cannot be read, or a release that cannot be offered, is reported. With
 * `templateId` (an Agent's Version card), only that Template is checked, so
 * another Template's release neither is offered nor fails the check. The
 * releases are downloaded and offered concurrently.
 */
export const checkHubUpdates = action({
  args: { instanceId: v.string(), templateId: v.optional(v.string()) },
  handler: async (ctx, { instanceId, templateId }): Promise<{ offered: Array<{ templateId: string; version: string }>; error?: string }> => {
    const owner = await requireOwner(ctx, instanceId);
    if (!owner.ok) return { offered: [], error: owner.errorMessage };
    let index: HubIndex;
    try {
      index = await loadHubIndex();
    } catch (error) {
      return { offered: [], error: messageOf(error) };
    }
    const installs = await ctx.runQuery(internal.project_templates.hubInstalls, { projectId: instanceId });
    const outdated = installs.filter((install) => {
      if (templateId !== undefined && install.templateId !== templateId) return false;
      const entry = index.packages.find((candidate) => candidate.id === install.templateId);
      const version = entry ? versionOfHubTag(entry.tag) : undefined;
      return version !== undefined && isNewerVersion(version, install.version) && version !== install.offeredVersion;
    });
    const settled = await Promise.allSettled(
      outdated.map(async (install) => {
        const { files, images, gitOrigin } = await downloadHubTemplate(install.templateId, index);
        const result = await withStagedImages(ctx, instanceId, images, (refs) =>
          ctx.runMutation(internal.template_install_local.offerHubUpdate, { projectId: instanceId, files, images: refs, gitOrigin }),
        );
        return { templateId: install.templateId, version: result.version };
      }),
    );
    const offered: Array<{ templateId: string; version: string }> = [];
    const errors: string[] = [];
    settled.forEach((outcome, i) => {
      if (outcome.status === "fulfilled") offered.push(outcome.value);
      else errors.push(`${outdated[i].templateId}: ${messageOf(outcome.reason)}`);
    });
    return { offered, ...(errors.length > 0 ? { error: errors.join("; ") } : {}) };
  },
});

/**
 * Add Agent from a local folder (#707), self-host only. The dashboard reads
 * the folder in the browser and sends its files (the server may not see the
 * owner's disk). The preview validates them as the install would and returns
 * the installation plan; nothing is stored.
 */
export const previewLocalFolder = action({
  args: { instanceId: v.string(), files: packageFilesV, imagePaths: v.optional(v.array(v.string())) },
  handler: async (
    ctx,
    { instanceId, files, imagePaths = [] },
  ): Promise<{ status: "ok"; manifest: AgentManifest; plan: InstallationPlan } | { status: "error"; errorMessage: string }> => {
    const owner = await requireOwner(ctx, instanceId);
    if (!owner.ok) return { status: "error", errorMessage: owner.errorMessage };
    try {
      assertLocalFolderInstallAllowed();
      // The browser checked the bytes and shows them itself; nothing is uploaded before the owner confirms.
      const { manifest } = await validatePackage(files, imagePaths.map((path) => ({ path, sha256: "" })));
      return { status: "ok", manifest, plan: buildInstallationPlan(manifest) };
    } catch (error) {
      return { status: "error", errorMessage: messageOf(error) };
    }
  },
});

/** Installs the folder's package into the Project's registry (origin `local_folder`) and reconciles the Instance. Activation is a separate step (`addProjectAgent`). */
export const installLocalFolder = action({
  args: { instanceId: v.string(), files: packageFilesV, images: imageRefsV },
  handler: async (
    ctx,
    { instanceId, files, images = [] },
  ): Promise<{ status: "installed"; templateId: string; version: string } | { status: "error"; errorMessage: string }> => {
    const owner = await requireOwner(ctx, instanceId);
    if (!owner.ok) return { status: "error", errorMessage: owner.errorMessage };
    try {
      assertLocalFolderInstallAllowed();
      const installed = await discardingUploads(ctx, instanceId, images, () =>
        ctx.runAction(internal.template_install_local.addFromFolder, { projectId: instanceId, files, images }),
      );
      return { status: "installed", templateId: installed.templateId, version: installed.version };
    } catch (error) {
      return { status: "error", errorMessage: messageOf(error) };
    }
  },
});
