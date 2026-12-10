import { v, type Infer } from "convex/values";
import type { Id } from "./_generated/dataModel.js";
import { cleanFamilyName, familySlug } from "./family_slug.js";

// The Classification Proposal of a Family Suggestion (ADR-103): its stored shape and the rules a result must meet before
// it is shown. Pure: the caller hands in the batch and the Instance's active families.

/** The fewest Sources a proposed new family carries: a mechanic seen once is no family yet. */
export const MIN_NEW_FAMILY_SOURCES = 2;

const rationaleV =v.optional(v.string());

export const classificationProposalV = v.union(
  v.object({
    kind: v.literal("proposal"),
    assignments: v.array(v.object({ sourceId: v.id("sources"), familyId: v.id("creativeFamilies") })),
    newFamilies: v.array(v.object({ name: v.string(), description: v.string(), sourceIds: v.array(v.id("sources")) })),
    rationale: rationaleV,
  }),
  v.object({ kind: v.literal("no_suggestion"), rationale: rationaleV }),
);

export type ClassificationProposal = Infer<typeof classificationProposalV>;

export type ProposalContext = {
  batch: Id<"sources">[];
  activeFamilies: { _id: Id<"creativeFamilies">; slug: string; name: string }[];
};

export type ProposalOutcome = { ok: true; proposal: ClassificationProposal } | { ok: false; errors: string[] };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The rationale when it is a non-empty string, else nothing. */
function rationaleOf(envelope: Record<string, unknown>): { rationale?: string } {
  return typeof envelope.rationale === "string" && envelope.rationale.trim() !== "" ? { rationale: envelope.rationale.trim() } : {};
}

/** Parses and validates a Family Suggestion result. Every problem is reported, so one retry can fix them all. */
export function parseClassificationProposal(envelope: unknown, context: ProposalContext): ProposalOutcome {
  if (envelope === undefined) return { ok: false, errors: ["The Run returned no Family Suggestion result."] };
  if (!isObject(envelope)) return { ok: false, errors: ["The result must be one JSON object."] };
  if (envelope.kind === "no_suggestion") return { ok: true, proposal: { kind: "no_suggestion", ...rationaleOf(envelope) } };
  if (envelope.kind !== "proposal") return { ok: false, errors: ['The result\'s "kind" must be "proposal" or "no_suggestion".'] };

  const errors: string[] = [];
  const assignments: { sourceId: Id<"sources">; familyId: Id<"creativeFamilies"> }[] = [];
  const newFamilies: { name: string; description: string; sourceIds: Id<"sources">[] }[] = [];

  for (const [i, item] of (Array.isArray(envelope.assignments) ? envelope.assignments : []).entries()) {
    if (!isObject(item) || typeof item.sourceId !== "string" || typeof item.familyId !== "string") {
      errors.push(`Assignment ${i + 1} must be { "sourceId": string, "familyId": string }.`);
      continue;
    }
    assignments.push({ sourceId: item.sourceId as Id<"sources">, familyId: item.familyId as Id<"creativeFamilies"> });
  }
  for (const [i, item] of (Array.isArray(envelope.newFamilies) ? envelope.newFamilies : []).entries()) {
    if (!isObject(item) || typeof item.name !== "string" || typeof item.description !== "string" || !Array.isArray(item.sourceIds) || !item.sourceIds.every((id) => typeof id === "string")) {
      errors.push(`New family ${i + 1} must be { "name": string, "description": string, "sourceIds": string[] }.`);
      continue;
    }
    newFamilies.push({ name: cleanFamilyName(item.name), description: item.description.trim(), sourceIds: item.sourceIds as Id<"sources">[] });
  }

  const batch = new Set<string>(context.batch);
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const sourceId of [...assignments.map((a) => a.sourceId), ...newFamilies.flatMap((f) => f.sourceIds)]) {
    if (!batch.has(sourceId)) errors.push(`Source ${sourceId} is not in the batch: cite only the Sources listed by list_generation_sources.`);
    else if (seen.has(sourceId)) repeated.add(sourceId);
    seen.add(sourceId);
  }
  for (const sourceId of repeated) errors.push(`Source ${sourceId} is cited more than once: cite each Source at most once, across assignments and new families.`);

  const active = new Set<string>(context.activeFamilies.map((f) => f._id));
  for (const familyId of new Set(assignments.map((a) => a.familyId))) {
    if (!active.has(familyId)) errors.push(`Family ${familyId} is not an active family of this Project: use an id from the existing families of run.md.`);
  }

  for (const family of newFamilies) {
    const count = new Set(family.sourceIds).size;
    if (count < MIN_NEW_FAMILY_SOURCES) {
      errors.push(`New family "${family.name}" has ${count} Source${count === 1 ? "" : "s"}: a new family needs at least ${MIN_NEW_FAMILY_SOURCES}, leave a lone Source out.`);
    }
  }

  const activeSlugs = new Set(context.activeFamilies.map((f) => f.slug));
  const proposedSlugs = new Set<string>();
  for (const family of newFamilies) {
    const slug = familySlug(family.name);
    if (slug === "") errors.push(`New family "${family.name}" needs a name with letters or digits.`);
    else if (activeSlugs.has(slug)) errors.push(`New family "${family.name}" has the slug "${slug}" of an active family: assign its Sources to that family instead.`);
    else if (proposedSlugs.has(slug)) errors.push(`New family "${family.name}" has the slug "${slug}" of another new family of the proposal: merge them or rename one.`);
    proposedSlugs.add(slug);
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, proposal: { kind: "proposal", assignments, newFamilies, ...rationaleOf(envelope) } };
}
