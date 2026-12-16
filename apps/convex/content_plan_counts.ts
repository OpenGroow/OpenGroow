// Counting Planned Contents by Content Type (ADR-086). Production targets are per Strategic Cycle (ADR-108): one
// approved plan per cycle, so a plan's own contents are all that count against them.

/** How many of `items` there are per Content Type. */
export function countByContentType(items: Iterable<{ contentType: string }>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const contentType = item.contentType;
    counts.set(contentType, (counts.get(contentType) ?? 0) + 1);
  }
  return counts;
}
