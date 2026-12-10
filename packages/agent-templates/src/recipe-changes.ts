/**
 * Technical Recipe changes and the difference between two recipes (ADR-104). Pure, shared by Convex and the dashboard.
 *
 * A Recipe Generation returns its Technical Recipe changes as a flat map of JSON Pointer to new value, the format of the
 * Production Content (ADR-094). Each entry replaces the value at an existing pointer, or adds a key under an existing
 * object. There is no removal and no array insertion: the Agent replaces the parent instead. Whether an added key is
 * allowed is decided by the schema validation of the complete recipe, not here.
 */
import { jsonPointerProblem, jsonPointerTokens, resolveJsonPointer, setJsonPointer } from "./json-pointer";

export type TechnicalRecipe = Record<string, unknown>;

export type AppliedChanges = { ok: true; technicalRecipe: TechnicalRecipe } | { ok: false; problems: string[] };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const overlaps = (a: string, b: string) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);

/** Why one entry cannot be applied to `technicalRecipe`, or `undefined`. */
function changeProblem(technicalRecipe: TechnicalRecipe, pointer: string): string | undefined {
  const syntax = jsonPointerProblem(pointer, { wildcard: false });
  if (syntax) return syntax;
  const tokens = jsonPointerTokens(pointer);
  const parentPointer = pointer.slice(0, pointer.lastIndexOf("/"));
  const parent = resolveJsonPointer(technicalRecipe, parentPointer);
  if (!parent.found) return "its parent does not exist in the Starting Recipe. Change an existing value, or replace the nearest existing parent whole";
  const key = tokens[tokens.length - 1]!;
  if (Array.isArray(parent.value)) {
    if (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= parent.value.length) {
      return `the array has ${parent.value.length} element(s): an index must be one of them. To add or remove elements, replace the whole array at ${parentPointer || "the root"}`;
    }
    return undefined;
  }
  if (!isRecord(parent.value)) return `its parent ${parentPointer} is not an object: a new key can only be added under an object. Replace ${parentPointer} whole`;
  return undefined;
}

/**
 * The Technical Recipe with `changes` applied, or a reason per refused pointer. Refused: a pointer whose parent does not
 * exist, a new key under a parent that is not an object, an array index out of range, and two entries that overlap (one
 * pointer equal to, or under, another), so the result never depends on the order of the entries. Nothing is modified.
 */
export function applyTechnicalRecipeChanges(technicalRecipe: TechnicalRecipe, changes: Record<string, unknown>): AppliedChanges {
  const pointers = Object.keys(changes);
  const problems: string[] = [];
  for (const pointer of pointers) {
    const problem = changeProblem(technicalRecipe, pointer);
    if (problem) problems.push(`${pointer}: ${problem}`);
    const other = pointers.find((candidate) => candidate !== pointer && overlaps(candidate, pointer));
    if (other) problems.push(`${pointer}: overlaps ${other}. Give one entry per value: change the parent whole, or only its children`);
  }
  if (problems.length > 0) return { ok: false, problems };
  const changed = structuredClone(technicalRecipe);
  for (const pointer of pointers) setJsonPointer(changed, pointer, structuredClone(changes[pointer]));
  return { ok: true, technicalRecipe: changed };
}

/** The content of a recipe version: what a new version changes. */
export type ComparedContent = {
  technicalRecipe?: TechnicalRecipe;
  instructions: string;
  constraints: readonly string[];
};

/** What the difference compares: a recipe's metadata (name, description) and the content of one of its versions. */
export type ComparedRecipe = ComparedContent & { name: string; description: string };

export type TechnicalValueChange = { pointer: string; before?: unknown; after?: unknown };
export type TextChange = { before: string; after: string };

/**
 * What changed between two recipes. Technical values are listed by JSON Pointer, at the deepest level where both sides
 * are still objects or same-length arrays (an absent `before` is an added key, an absent `after` a removed one). The
 * editorial fields are present only when they changed; constraints are compared as a set of lines.
 */
export type RecipeDifference = {
  technicalRecipe: TechnicalValueChange[];
  name?: TextChange;
  description?: TextChange;
  instructions?: TextChange;
  constraints: { added: string[]; removed: string[] };
};

const escapeToken = (token: string) => token.replace(/~/g, "~0").replace(/\//g, "~1");

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, index) => sameValue(item, b[index]));
  if (isRecord(a) && isRecord(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => Object.prototype.hasOwnProperty.call(b, key) && sameValue(a[key], b[key]));
  }
  return false;
}

function technicalChanges(before: unknown, after: unknown, pointer: string, out: TechnicalValueChange[]): void {
  if (sameValue(before, after)) return;
  if (isRecord(before) && isRecord(after)) {
    const keys = [...Object.keys(before), ...Object.keys(after).filter((key) => !Object.prototype.hasOwnProperty.call(before, key))];
    for (const key of keys) {
      const child = `${pointer}/${escapeToken(key)}`;
      const has = (side: Record<string, unknown>) => Object.prototype.hasOwnProperty.call(side, key);
      if (has(before) && has(after)) technicalChanges(before[key], after[key], child, out);
      else if (has(before)) out.push({ pointer: child, before: before[key] });
      else out.push({ pointer: child, after: after[key] });
    }
    return;
  }
  if (Array.isArray(before) && Array.isArray(after) && before.length === after.length) {
    before.forEach((item, index) => technicalChanges(item, after[index], `${pointer}/${index}`, out));
    return;
  }
  out.push({ pointer, before, after });
}

/** The content normalised as a version is stored: trimmed instructions, no blank constraint, `{}` for no Technical Recipe. */
function normalisedContent(content: ComparedContent) {
  return {
    instructions: content.instructions.trim(),
    constraints: content.constraints.map((line) => line.trim()).filter((line) => line !== ""),
    technicalRecipe: content.technicalRecipe ?? {},
  };
}

type ContentDifference = Pick<RecipeDifference, "technicalRecipe" | "instructions" | "constraints">;

function contentDifference(before: ComparedContent, after: ComparedContent): ContentDifference {
  const a = normalisedContent(before);
  const b = normalisedContent(after);
  const technicalRecipe: TechnicalValueChange[] = [];
  technicalChanges(a.technicalRecipe, b.technicalRecipe, "", technicalRecipe);
  return {
    technicalRecipe,
    ...(a.instructions === b.instructions ? {} : { instructions: { before: a.instructions, after: b.instructions } }),
    constraints: {
      added: b.constraints.filter((line) => !a.constraints.includes(line)),
      removed: a.constraints.filter((line) => !b.constraints.includes(line)),
    },
  };
}

/** What changed from `before` (a Starting Recipe at its pinned version) to `after` (a proposal or the review form). */
export function recipeDifference(before: ComparedRecipe, after: ComparedRecipe): RecipeDifference {
  // The name is normalised as a recipe stores it: trimmed, spaces collapsed.
  const name = (recipe: ComparedRecipe) => recipe.name.trim().replace(/\s+/g, " ");
  const text = (field: "name" | "description", a: string, b: string) => (a === b ? {} : { [field]: { before: a, after: b } });
  return {
    ...text("name", name(before), name(after)),
    ...text("description", before.description.trim(), after.description.trim()),
    ...contentDifference(before, after),
  };
}

const sameContentIn = (difference: ContentDifference) =>
  difference.technicalRecipe.length === 0 && !difference.instructions && difference.constraints.added.length === 0 && difference.constraints.removed.length === 0;

/** Whether two version contents are the same: no technical value, instructions or constraint changed. */
export function isSameContent(before: ComparedContent, after: ComparedContent): boolean {
  return sameContentIn(contentDifference(before, after));
}

/** Whether nothing changed: no technical value, no editorial field, no constraint. */
export function isSameRecipe(before: ComparedRecipe, after: ComparedRecipe): boolean {
  const difference = recipeDifference(before, after);
  return sameContentIn(difference) && !difference.name && !difference.description;
}
