// A Creative Family's name and slug rules (ADR-082), shared by the Library's manual creation and the Classification
// Proposal (ADR-103). The slug is derived from the name once, at creation, and never changes on rename.

/** Lowercase, accent-free, single-spaced: two names that match here are the same name. */
export function normalizeFamilyName(name: string): string {
  return name.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/** The slug a family created with this name gets; empty when the name has no letter or digit. */
export function familySlug(name: string): string {
  return normalizeFamilyName(name).replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

/** Trimmed and single-spaced: the name as a family stores it. */
export function cleanFamilyName(name: string): string {
  return name.trim().replace(/\s+/g, " ");
}
