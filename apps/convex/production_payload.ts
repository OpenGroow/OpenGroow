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

/** The keys a Feasibility Check's payload may fill (ADR-111). */
export const declaredPayloadKeys = (missionType: { payload?: string }): string[] => Object.keys(defaultPayloadOf(missionType.payload));

/**
 * The default payload, under the values its Feasibility Check returned for declared keys (ADR-111), plus
 * `publishTargets` and `publishAt`. Without a `publishAt` the payload has none (ADR-069).
 */
export function buildProductionPayload(
  missionType: { payload?: string },
  content: { publishTargets: readonly string[]; publishAt?: number; checked?: Record<string, unknown> },
): Record<string, unknown> {
  const declared = defaultPayloadOf(missionType.payload);
  const filled = Object.fromEntries(Object.entries(content.checked ?? {}).filter(([key]) => Object.prototype.hasOwnProperty.call(declared, key)));
  const { publishAt: _default, ...defaults } = { ...declared, ...filled };
  return { ...defaults, publishTargets: [...content.publishTargets], ...(content.publishAt !== undefined ? { publishAt: content.publishAt } : {}) };
}
