import { v, type Infer } from "convex/values";
import type { Id } from "./_generated/dataModel.js";
import { cleanFamilyName, familySlug } from "./family_slug.js";

// The Classification Proposal of a Family Suggestion (ADR-103): its stored shape and the rules a result must meet before
// it is shown. Pure (no server import, so the dashboard shares its constants and validators): the caller hands in the
// batch and the Instance's families the result refers to.

/** The fewest Sources a proposed new family carries: a mechanic seen once is no family yet. */
export const MIN_NEW_FAMILY_SOURCES = 2;
/** The most Sources one Family Suggestion reads; a larger selection is refused, not cut. */
export const MAX_FAMILY_SUGGESTION_SOURCES = 50;

/** A Source put in an existing family, in a proposal or in the user's review of it. */
export const familyAssignmentV = v.object({ sourceId: v.id("sources"), familyId: v.id("creativeFamilies") });
export type FamilyAssignment = Infer<typeof familyAssignmentV>;
/** A new family, in a proposal or in the user's review of it. */
export const newFamilyV = v.object({ name: v.string(), description: v.string(), sourceIds: v.array(v.id("sources")) });
export type NewFamily = Infer<typeof newFamilyV>;

const rationaleV = v.optional(v.string());

export const classificationProposalV = v.union(
  v.object({ kind: v.literal("proposal"), assignments: v.array(familyAssignmentV), newFamilies: v.array(newFamilyV), rationale: rationaleV }),
  v.object({ kind: v.literal("no_suggestion"), rationale: rationaleV }),
);

export type ClassificationProposal = Infer<typeof classificationProposalV>;

/** A family of the Instance the result refers to, archived ones included (their slug is taken too). */
export type ProposalFamily = { _id: Id<"creativeFamilies">; slug: string; name: string; status?: "active" | "archived" };

export type ProposalContext = {
  batch: Id<"sources">[];
  /** The Instance's families the result cites by id, or whose slug one of its new families takes ({@link familyLookups}). */
  families: ProposalFamily[];
};

export type ProposalOutcome = { ok: true; proposal: ClassificationProposal } | { ok: false; errors: string[] };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
/** As `isActiveFamily` (creative_families.ts), kept here so this module stays free of server imports. */
const isActive = (family: ProposalFamily) => family.status !== "archived";

/** The rationale when it is a non-empty string, else nothing. */
function rationaleOf(envelope: Record<string, unknown>): { rationale?: string } {
  return typeof envelope.rationale === "string" && envelope.rationale.trim() !== "" ? { rationale: envelope.rationale.trim() } : {};
}

/**
 * What the caller reads for {@link parseClassificationProposal}: the family ids the result cites and the slugs its new
 * families take. Read leniently: a malformed item is reported by the parse itself.
 */
export function familyLookups(envelope: unknown): { familyIds: string[]; slugs: string[] } {
  if (!isObject(envelope) || envelope.kind !== "proposal") return { familyIds: [], slugs: [] };
  const items = (value: unknown) => (Array.isArray(value) ? value.filter(isObject) : []);
  const familyIds = items(envelope.assignments).flatMap((a) => (typeof a.familyId === "string" ? [a.familyId] : []));
  const slugs = items(envelope.newFamilies).flatMap((f) => (typeof f.name === "string" ? [familySlug(cleanFamilyName(f.name))] : []));
  return { familyIds: [...new Set(familyIds)], slugs: [...new Set(slugs)].filter((slug) => slug !== "") };
}

/** Parses and validates a Family Suggestion result. Every problem is reported, so one retry can fix them all. */
export function parseClassificationProposal(envelope: unknown, context: ProposalContext): ProposalOutcome {
  if (envelope === undefined) return { ok: false, errors: ["The Run returned no Family Suggestion result."] };
  if (!isObject(envelope)) return { ok: false, errors: ["The result must be one JSON object."] };
  if (envelope.kind === "no_suggestion") return { ok: true, proposal: { kind: "no_suggestion", ...rationaleOf(envelope) } };
  if (envelope.kind !== "proposal") return { ok: false, errors: ['The result\'s "kind" must be "proposal" or "no_suggestion".'] };

  const errors: string[] = [];
  const assignments: FamilyAssignment[] = [];
  const newFamilies: NewFamily[] = [];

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

  const active = new Set<string>(context.families.filter(isActive).map((f) => f._id));
  for (const familyId of new Set(assignments.map((a) => a.familyId))) {
    if (!active.has(familyId)) errors.push(`Family ${familyId} is not an active family of this Project: use an id from the existing families of run.md.`);
  }

  for (const family of newFamilies) {
    const count = new Set(family.sourceIds).size;
    if (count < MIN_NEW_FAMILY_SOURCES) {
      errors.push(`New family "${family.name}" has ${count} Source${count === 1 ? "" : "s"}: a new family needs at least ${MIN_NEW_FAMILY_SOURCES}, leave a lone Source out.`);
    }
  }

  // Every family of the Instance holds its slug, archived ones included, as in the Library's manual creation.
  const bySlug = new Map(context.families.map((f) => [f.slug, f]));
  const proposedSlugs = new Set<string>();
  for (const family of newFamilies) {
    const slug = familySlug(family.name);
    const clash = bySlug.get(slug);
    if (slug === "") errors.push(`New family "${family.name}" needs a name with letters or digits.`);
    else if (clash && isActive(clash)) errors.push(`New family "${family.name}" has the slug "${slug}" of the active family "${clash.name}" (${clash._id}): assign its Sources to that family instead.`);
    else if (clash) errors.push(`New family "${family.name}" has the slug "${slug}" of the archived family "${clash.name}": choose another name.`);
    else if (proposedSlugs.has(slug)) errors.push(`New family "${family.name}" has the slug "${slug}" of another new family of the proposal: merge them or rename one.`);
    proposedSlugs.add(slug);
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, proposal: { kind: "proposal", assignments, newFamilies, ...rationaleOf(envelope) } };
}
