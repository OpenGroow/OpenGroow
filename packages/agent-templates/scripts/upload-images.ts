/**
 * Sends a package's Presentation images to the deployment before the install
 * action runs (ADR-096): a command line cannot carry them. Used by
 * `template:add`, `template:add-git` and `template:link`.
 */
import { spawn } from "node:child_process";
import { RAW_IMAGE_UPLOAD_TYPE, type PackageImage } from "../src/presentation-image.js";

export type ImageRef = { path: string; storageId: string; sha256: string };
export type ConvexRun = (npxArgs: string[]) => Promise<{ status: number; stdout: string; output: string }>;
export type UploadDeps = { run: ConvexRun; fetch: (url: string, init: RequestInit) => Promise<Response> };

/** `npx <args>` from `cwd`, capturing what it prints. */
export function runConvex(args: string[], cwd: string): ReturnType<ConvexRun> {
  return new Promise((resolve) => {
    const child = spawn("npx", args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let output = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      output += chunk;
    });
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("error", (error) => resolve({ status: 1, stdout, output: `Failed to run npx: ${error.message}` }));
    child.on("close", (status) => resolve({ status: status ?? 1, stdout, output }));
  });
}

export async function uploadPackageImages(
  images: readonly PackageImage[],
  projectId: string,
  convexArgs: readonly string[],
  deps: UploadDeps,
): Promise<ImageRef[]> {
  const refs: ImageRef[] = [];
  const convexRun = (name: string, args: object) => deps.run(["convex", "run", name, JSON.stringify(args), ...convexArgs]);
  for (const { path, bytes } of images) {
    const call = async <R>(name: string, args: object): Promise<R> => {
      const { status, stdout, output } = await convexRun(name, args);
      if (status !== 0) throw new Error(`Could not upload ${path}: ${output.trim()}`);
      return JSON.parse(stdout) as R;
    };
    try {
      const url = await call<string>("template_images:scriptUploadUrl", {});
      const response = await deps.fetch(url, { method: "POST", headers: { "Content-Type": RAW_IMAGE_UPLOAD_TYPE }, body: new Uint8Array(bytes) });
      if (!response.ok) throw new Error(`Could not upload ${path}: HTTP ${response.status}`);
      const { storageId } = (await response.json()) as { storageId: string };
      refs.push(await call<ImageRef>("template_images:scriptClaim", { projectId, path, storageId }));
    } catch (error) {
      // The package is refused: nothing will take the earlier uploads.
      if (refs.length > 0) await convexRun("template_images:discardUploads", { projectId, storageIds: refs.map((r) => r.storageId) });
      throw error;
    }
  }
  return refs;
}
