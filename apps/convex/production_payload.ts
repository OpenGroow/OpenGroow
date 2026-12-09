// The payload of the Mission that produces a Planned Content (PRD marketing-loop-v1 §4 and §5, issue #356): one
// function for the planning check and for Production Start. Pure: no Convex import.

/** The Mission type's default payload; empty when it declares none that is a JSON object. */
function defaultPayloadOf(payload: string | undefined): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(payload ?? "{}");
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** The default payload plus `publishTargets` and `publishAt`. Without a `publishAt` the payload has none (ADR-069). */
export function buildProductionPayload(
  missionType: { payload?: string },
  content: { publishTargets: readonly string[]; publishAt?: number },
): Record<string, unknown> {
  const { publishAt: _default, ...defaults } = defaultPayloadOf(missionType.payload);
  return { ...defaults, publishTargets: [...content.publishTargets], ...(content.publishAt !== undefined ? { publishAt: content.publishAt } : {}) };
}
