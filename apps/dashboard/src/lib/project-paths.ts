/** A page of a Project, such as `jobs` or `missions/<id>`. */
export function projectPagePath(projectId: string, page: string): string {
  return `/projects/${encodeURIComponent(projectId)}/${page}`;
}

/**
 * Where a Project opens: its Overview. (The project name and OpenClaw version
 * live under Settings > Overview.)
 */
export function projectHomePath(projectId: string): string {
  return `/projects/${projectId}/overview`;
}
