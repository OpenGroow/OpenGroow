import { v, type Infer } from "convex/values";
import { recipeImageOwner, type PresentationImage } from "@opengroow/agent-templates/presentation-image";
import type { MutationCtx, QueryCtx } from "./_generated/server.js";
import type { Doc, Id } from "./_generated/dataModel.js";

/**
 * Storage of Presentation images (ADR-096), without any Convex function: the
 * registry, the Agent deletion and the install functions all use it. An upload
 * is pending (`packageImageUploads`) until a version takes it (`templateImages`).
 * The functions are in `template_images.ts`.
 */

export const imageRefV = v.object({ path: v.string(), storageId: v.id("_storage"), sha256: v.string() });
export const imageRefsV = v.optional(v.array(imageRefV));
export type PackageImageRef = Infer<typeof imageRefV>;

export const pendingUpload = (ctx: Pick<QueryCtx, "db">, storageId: Id<"_storage">) =>
  ctx.db.query("packageImageUploads").withIndex("by_storage", (q) => q.eq("storageId", storageId)).unique();

/**
 * Moves the uploads of a package to the version being stored. Each reference
 * must be a checked upload of this Project: a caller cannot name another blob.
 */
export async function attachImages(
  ctx: MutationCtx,
  args: { projectId: string; installedTemplateId: Id<"installedTemplates">; refs: readonly PackageImageRef[]; declared: readonly PresentationImage[] },
): Promise<void> {
  const owners = new Map(args.declared.map((image) => [image.path, image.owners]));
  for (const { path, storageId, sha256 } of args.refs) {
    const pending = await pendingUpload(ctx, storageId);
    if (!pending || pending.projectId !== args.projectId || pending.sha256 !== sha256) {
      throw new Error(`${path}: the image was not uploaded for this installation`);
    }
    await ctx.db.delete(pending._id);
    await ctx.db.insert("templateImages", { installedTemplateId: args.installedTemplateId, path, storageId, sha256, owners: owners.get(path) ?? [] });
  }
}

export const imageDocsOf = (ctx: Pick<QueryCtx, "db">, installedTemplateId: Id<"installedTemplates">) =>
  // One row per declared image: bounded by the package.
  ctx.db.query("templateImages").withIndex("by_installed_template", (q) => q.eq("installedTemplateId", installedTemplateId)).collect();

export async function deleteImage(ctx: MutationCtx, image: Doc<"templateImages">): Promise<void> {
  await ctx.db.delete(image._id);
  await ctx.storage.delete(image.storageId);
}

export async function deleteImagesOf(ctx: MutationCtx, installedTemplateId: Id<"installedTemplates">): Promise<void> {
  for (const image of await imageDocsOf(ctx, installedTemplateId)) await deleteImage(ctx, image);
}

/** The image URLs of the Template's current version, by who declares them (`agent`, `recipe:<missionType>/<recipeId>`). */
export async function currentImageUrls(ctx: Pick<QueryCtx, "db" | "storage">, projectId: string, templateId: string): Promise<Map<string, string>> {
  const version = await ctx.db
    .query("installedTemplates")
    .withIndex("by_project_current_template", (q) => q.eq("projectId", projectId).eq("current", true).eq("templateId", templateId))
    .unique();
  const urls = new Map<string, string>();
  if (!version) return urls;
  for (const image of await imageDocsOf(ctx, version._id)) {
    const url = await ctx.storage.getUrl(image.storageId);
    if (url) for (const owner of image.owners) urls.set(owner, url);
  }
  return urls;
}

/**
 * Reads the image of recipes: a Bundled Recipe's, from its Template's current
 * version. A Custom Recipe has none (ADR-096). Each Template is read once.
 */
export function recipeImageReader(ctx: Pick<QueryCtx, "db" | "storage">, projectId: string) {
  const byTemplate = new Map<string, Promise<Map<string, string>>>();
  return async (recipe: Doc<"productionRecipes">): Promise<{ imageUrl?: string }> => {
    if (recipe.bundledId === undefined) return {};
    let urls = byTemplate.get(recipe.templateId);
    if (!urls) byTemplate.set(recipe.templateId, (urls = currentImageUrls(ctx, projectId, recipe.templateId)));
    const imageUrl = (await urls).get(recipeImageOwner(recipe.missionType, recipe.bundledId));
    return imageUrl ? { imageUrl } : {};
  };
}
