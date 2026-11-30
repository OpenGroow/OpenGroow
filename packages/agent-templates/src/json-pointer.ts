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
