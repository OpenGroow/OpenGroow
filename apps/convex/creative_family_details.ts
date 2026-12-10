import { v } from "convex/values";
import type { Id } from "./_generated/dataModel.js";
import { mutation, type MutationCtx } from "./_generated/server.js";
import { requireOwnedFamily } from "./creative_families.js";
import { ownerIdFor } from "./instance_ownership.js";
import { cleanFamilyName, familySlug, normalizeFamilyName } from "./family_slug.js";

// Create and edit a Creative Family (ADR-082, issue #130). The slug is derived
// from the name once, at creation, and never changes on rename (family_slug.ts).

function cleanFields(name: string, description: string) {
  const cleanName = cleanFamilyName(name);
  const cleanDescription = description.trim();
  if (cleanName === "") throw new Error("A Creative Family needs a name");
  if (cleanDescription === "") throw new Error("A Creative Family needs a description of its mechanic");
  return { name: cleanName, description: cleanDescription };
}

/** Throws when another family of the Instance (archived included) has this name. */
async function assertNameFree(ctx: MutationCtx, instanceId: string, name: string, selfId?: Id<"creativeFamilies">) {
  const wanted = normalizeFamilyName(name);
  // Read them all: a cap here would let a duplicate past it slip through.
  for await (const f of ctx.db.query("creativeFamilies").withIndex("by_instance", (q) => q.eq("instanceId", instanceId))) {
    if (f._id !== selfId && normalizeFamilyName(f.name) === wanted) {
      throw new Error(`A Creative Family named "${name}" already exists`);
    }
  }
}

export const create = mutation({
  args: { instanceId: v.string(), name: v.string(), description: v.string() },
  handler: async (ctx, args) => {
    await ownerIdFor(ctx, args.instanceId);
    const fields = cleanFields(args.name, args.description);
    const slug = familySlug(fields.name);
    if (slug === "") throw new Error("The name must contain letters or digits");
    await assertNameFree(ctx, args.instanceId, fields.name);
    const sameSlug = await ctx.db
      .query("creativeFamilies")
      .withIndex("by_instance_slug", (q) => q.eq("instanceId", args.instanceId).eq("slug", slug))
      .first();
    if (sameSlug) throw new Error(`A Creative Family with the slug "${slug}" already exists`);
    return await ctx.db.insert("creativeFamilies", { instanceId: args.instanceId, slug, status: "active", ...fields });
  },
});

export const update = mutation({
  args: { instanceId: v.string(), familyId: v.id("creativeFamilies"), name: v.string(), description: v.string() },
  handler: async (ctx, args) => {
    await ownerIdFor(ctx, args.instanceId);
    await requireOwnedFamily(ctx, args.instanceId, args.familyId);
    const fields = cleanFields(args.name, args.description);
    await assertNameFree(ctx, args.instanceId, fields.name, args.familyId);
    await ctx.db.patch(args.familyId, fields);
    return null;
  },
});
