/**
 * JSON Pointer (RFC 6901) paths of a Production declaration (ADR-094). Pure.
 * The segment `*` ("each element of an array") is an OpenGroow extension that
 * only an Artifact Input path may carry; an Artifact Output path never does.
 */

/** Why `path` is not an acceptable pointer, or `undefined`. */
export function jsonPointerProblem(path: unknown, options: { wildcard: boolean }): string | undefined {
  if (typeof path !== "string" || path === "") return 'must be a JSON Pointer starting with "/" (for example /structuredContent/imageUrl)';
  if (!path.startsWith("/")) return `${JSON.stringify(path)} must start with "/": a JSON Pointer such as /structuredContent/imageUrl`;
  for (const segment of path.slice(1).split("/")) {
    if (/~(?![01])/.test(segment)) return `${JSON.stringify(path)} has an invalid escape: "~" must be written "~0" and "/" "~1"`;
    if (segment === "*" && !options.wildcard) {
      return `${JSON.stringify(path)} contains "*": only an Artifact Input path may address each element of an array`;
    }
  }
  return undefined;
}

/**
 * The value a JSON Pointer (RFC 6901) addresses in `root`, or `{ found: false }`. Never throws. An out-of-range index,
 * a `-` and a pointer that does not start with "/" are not found; the empty pointer addresses the root itself.
 */
export function resolveJsonPointer(root: unknown, pointer: string): { found: true; value: unknown } | { found: false } {
  if (pointer === "") return { found: true, value: root };
  if (!pointer.startsWith("/")) return { found: false };
  let current = root;
  for (const raw of pointer.slice(1).split("/")) {
    const segment = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (Array.isArray(current)) {
      if (!/^(0|[1-9]\d*)$/.test(segment) || Number(segment) >= current.length) return { found: false };
      current = current[Number(segment)];
    } else if (typeof current === "object" && current !== null && Object.prototype.hasOwnProperty.call(current, segment)) {
      current = (current as Record<string, unknown>)[segment];
    } else {
      return { found: false };
    }
  }
  return { found: true, value: current };
}
