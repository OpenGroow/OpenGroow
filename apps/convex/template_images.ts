import { v } from "convex/values";
import { AGENT_IMAGE_OWNER, RAW_IMAGE_UPLOAD_TYPE, readImage, type PackageImage } from "@opengroow/agent-templates/presentation-image";
import { action, internalAction, internalMutation, mutation, query, type ActionCtx, type MutationCtx } from "./_generated/server.js";
import type { Id } from "./_generated/dataModel.js";
import { internal } from "./_generated/api.js";
import { canReadInstance } from "./project_agents.js";
import { assertLocalFolderInstallAllowed } from "./local_folder_gate.js";
import { requireAuthenticatedUser, requireInstanceOwner } from "./project_agents/auth.js";
import { readableProjectId } from "./project_templates.js";
import { currentImageUrls, pendingUpload, type PackageImageRef } from "./template_image_store.js";

/**
 * Presentation images of installed Templates (ADR-096). An image is uploaded
 * before its package is installed and install paths carry only a reference:
 * - the server reads the bytes, checks format and size, stores them and records
 *   the upload as pending (`packageImageUploads`);
 * - installing the package moves it to the version (`templateImages`);
 * - whatever is still pending after an install, accepted or refused, is deleted;
 * - `sweep` deletes what an interrupted installation left behind.
 */

export const ABANDONED_AFTER_MS = 24 * 60 * 60_000;

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** Checks one image, stores it and records it as pending. Throws a message naming the file. */
async function stageImage(ctx: ActionCtx, projectId: string, { path, bytes }: PackageImage): Promise<PackageImageRef> {
  const read = readImage(path, bytes);
  if (!read.ok) throw new Error(read.reason);
  const copy = new Uint8Array(bytes).buffer;
  const sha256 = hex(await crypto.subtle.digest("SHA-256", copy));
  const storageId = await ctx.storage.store(new Blob([copy], { type: `image/${read.image.format}` }));
  try {
    await ctx.runMutation(internal.template_images.recordUpload, { projectId, storageId, sha256 });
  } catch (error) {
    // Without its pending row nothing would ever delete the blob.
    await ctx.storage.delete(storageId);
    throw error;
  }
  return { path, storageId, sha256 };
}

/**
 * Runs `install` with the references of a downloaded package's images, then
 * deletes every upload it did not keep. A package without images does nothing
 * more than call `install`.
 */
export async function withStagedImages<R>(
  ctx: ActionCtx,
  projectId: string,
  images: readonly PackageImage[],
  install: (refs: PackageImageRef[]) => Promise<R>,
): Promise<R> {
  const refs: PackageImageRef[] = [];
  return await discardingUploads(ctx, projectId, refs, async () => {
    for (const image of images) refs.push(await stageImage(ctx, projectId, image));
    return await install(refs);
  });
}

/** Runs `install`, then deletes the uploads among `refs` that no version took. */
export async function discardingUploads<R>(ctx: ActionCtx, projectId: string, refs: readonly PackageImageRef[], install: () => Promise<R>): Promise<R> {
  try {
    return await install();
  } finally {
    if (refs.length > 0) {
      await ctx.runMutation(internal.template_images.discardUploads, { projectId, storageIds: refs.map((r) => r.storageId) });
    }
  }
}

export const recordUpload = internalMutation({
  args: { projectId: v.string(), storageId: v.id("_storage"), sha256: v.string() },
  handler: async (ctx, args) => {
    await ctx.db.insert("packageImageUploads", { ...args, createdAt: Date.now() });
  },
});

async function discardPending(ctx: MutationCtx, projectId: string, storageIds: readonly Id<"_storage">[]): Promise<void> {
  for (const storageId of storageIds) {
    const pending = await pendingUpload(ctx, storageId);
    if (!pending || pending.projectId !== projectId) continue;
    await ctx.db.delete(pending._id);
    await ctx.storage.delete(storageId);
  }
}

export const discardUploads = internalMutation({
  args: { projectId: v.string(), storageIds: v.array(v.id("_storage")) },
  handler: (ctx, { projectId, storageIds }) => discardPending(ctx, projectId, storageIds),
});

/** For the dashboard, when a later image of the same folder is refused. */
export const discard = mutation({
  args: { instanceId: v.string(), storageIds: v.array(v.id("_storage")) },
  handler: async (ctx, { instanceId, storageIds }) => {
    assertLocalFolderInstallAllowed();
    if (!(await canReadInstance(ctx, instanceId))) throw new Error("Project not found or not accessible");
    await discardPending(ctx, instanceId, storageIds);
  },
});

/** Turns a blob uploaded by a browser or a script into a checked, pending image. */
async function claimRawUpload(ctx: ActionCtx, args: { projectId: string; path: string; storageId: Id<"_storage"> }): Promise<PackageImageRef> {
  const blob = await ctx.storage.get(args.storageId);
  // Only a blob uploaded for this purpose may be read and deleted here.
  if (!blob || blob.type !== RAW_IMAGE_UPLOAD_TYPE) throw new Error(`${args.path}: the image was not uploaded`);
  try {
    return await stageImage(ctx, args.projectId, { path: args.path, bytes: new Uint8Array(await blob.arrayBuffer()) });
  } finally {
    await ctx.storage.delete(args.storageId);
  }
}

/** Upload URL for the dashboard's Add from folder. */
export const uploadUrl = mutation({
  args: { instanceId: v.string() },
  handler: async (ctx, { instanceId }): Promise<string> => {
    assertLocalFolderInstallAllowed();
    if (!(await canReadInstance(ctx, instanceId))) throw new Error("Project not found or not accessible");
    return await ctx.storage.generateUploadUrl();
  },
});

export const claim = action({
  args: { instanceId: v.string(), path: v.string(), storageId: v.id("_storage") },
  handler: async (ctx, { instanceId, path, storageId }): Promise<PackageImageRef> => {
    assertLocalFolderInstallAllowed();
    const user = await requireAuthenticatedUser(ctx);
    const owner = await requireInstanceOwner(ctx, instanceId, user);
    if (!owner.ok) throw new Error(owner.errorMessage);
    return await claimRawUpload(ctx, { projectId: instanceId, path, storageId });
  },
});

/** The same two steps for the `template:*` scripts, which run with the deployment's admin key. */
export const scriptUploadUrl = internalMutation({
  args: {},
  handler: async (ctx): Promise<string> => await ctx.storage.generateUploadUrl(),
});

export const scriptClaim = internalAction({
  args: { projectId: v.string(), path: v.string(), storageId: v.id("_storage") },
  handler: (ctx, args): Promise<PackageImageRef> => claimRawUpload(ctx, args),
});

// ─── Installed versions ────────────────────────────────────────────────────

/** The Presentation image of each Agent Template of the Project, at its current version. */
export const agentImages = query({
  args: { projectId: v.string() },
  handler: async (ctx, { projectId }): Promise<Record<string, string>> => {
    const readable = await readableProjectId(ctx, projectId);
    if (!readable) return {};
    // One current row per installed Template: bounded by the Project's installs.
    const versions = await ctx.db
      .query("installedTemplates")
      .withIndex("by_project_current_template", (q) => q.eq("projectId", readable).eq("current", true))
      .collect();
    const images: Record<string, string> = {};
    for (const { templateId } of versions) {
      const url = (await currentImageUrls(ctx, readable, templateId)).get(AGENT_IMAGE_OWNER);
      if (url) images[templateId] = url;
    }
    return images;
  },
});

// ─── Cleanup of interrupted installations ──────────────────────────────────

const SWEEP_BATCH = 100;

export const isAbandonedRawUpload = (file: { contentType?: string; _creationTime: number }, now: number) =>
  file.contentType === RAW_IMAGE_UPLOAD_TYPE && file._creationTime < now - ABANDONED_AFTER_MS;

export const sweep = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())), now: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const cutoff = now - ABANDONED_AFTER_MS;
    // Claimed and never installed.
    const pending = await ctx.db.query("packageImageUploads").withIndex("by_created_at", (q) => q.lt("createdAt", cutoff)).take(SWEEP_BATCH);
    for (const upload of pending) {
      await ctx.db.delete(upload._id);
      await ctx.storage.delete(upload.storageId);
    }
    // Uploaded and never claimed.
    const page = await ctx.db.system
      .query("_storage")
      .withIndex("by_creation_time", (q) => q.lt("_creationTime", cutoff))
      .paginate({ numItems: SWEEP_BATCH, cursor: args.cursor ?? null });
    for (const file of page.page) if (isAbandonedRawUpload(file, now)) await ctx.storage.delete(file._id);
    if (!page.isDone || pending.length === SWEEP_BATCH) {
      await ctx.scheduler.runAfter(0, internal.template_images.sweep, { cursor: page.isDone ? null : page.continueCursor, now });
    }
  },
});
