// Display rules of the Creative Library (ADR-082).

/** "5", "100+" when the server capped the count. */
export function sourceCountValue(family: { sourceCount: number; sourceCountCapped: boolean }): string {
  return family.sourceCountCapped ? `${family.sourceCount}+` : `${family.sourceCount}`;
}

/** "5 sources", "1 source", "100+ sources" when the server capped the count. */
export function sourceCountLabel(family: { sourceCount: number; sourceCountCapped: boolean }): string {
  return `${sourceCountValue(family)} ${family.sourceCount === 1 && !family.sourceCountCapped ? "source" : "sources"}`;
}

/** The post's own link: `analysis.postUrl`, else the Source's origin. */
export function postUrlOf(source: { origin: string; analysis?: unknown }): string {
  const analysis = typeof source.analysis === "object" && source.analysis !== null ? (source.analysis as Record<string, unknown>) : {};
  return typeof analysis.postUrl === "string" ? analysis.postUrl : source.origin;
}

/** True for a family that can receive Sources. */
export function isActiveFamily(family: { status: "active" | "archived" }): boolean {
  return family.status === "active";
}

/** What a Source is called in lists: its summary, else its origin. */
export function sourceTitle(source: { origin: string; marketing: { summary?: string } }): string {
  return source.marketing.summary ?? source.origin;
}
