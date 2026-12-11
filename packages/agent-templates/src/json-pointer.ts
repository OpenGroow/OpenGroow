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
  for (const segment of jsonPointerTokens(pointer)) {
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

/** The unescaped reference tokens of a pointer starting with "/" (`~1` is "/", `~0` is "~"); the empty pointer has none. */
export function jsonPointerTokens(pointer: string): string[] {
  if (pointer === "") return [];
  return pointer.slice(1).split("/").map((token) => token.replace(/~1/g, "/").replace(/~0/g, "~"));
}

/**
 * Sets `value` at a JSON Pointer of `root`, in place. The parent of the pointer must exist (callers resolve or check it
 * first): this walks without checks. On an array parent the last token is an index.
 */
export function setJsonPointer(root: Record<string, unknown>, pointer: string, value: unknown): void {
  const tokens = jsonPointerTokens(pointer);
  let parent: unknown = root;
  for (const token of tokens.slice(0, -1)) parent = (parent as Record<string, unknown>)[token];
  (parent as Record<string, unknown>)[tokens[tokens.length - 1]!] = value;
}
