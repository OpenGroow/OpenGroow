/** @vitest-environment jsdom */

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { manifestFixture } from "./fixtures/manifests";
import { AddAgentDialog } from "../src/components/add-agent-dialog";
import { Input } from "@/components/ui/input";
import { png } from "../../../packages/agent-templates/src/__fixtures__/images";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Add Agent from a local folder (#707): offered on self-hosted deployments only. */

const previewMock = vi.fn();
const installMock = vi.fn();
const hubCatalogueMock = vi.fn();
const catalogueMock = vi.fn();
const agentImagesMock = vi.fn();
const uploadUrlMock = vi.fn();
const claimMock = vi.fn();

vi.mock("convex/react", () => ({
  useQuery: (query: string) => (query === "template_images.agentImages" ? agentImagesMock() : catalogueMock()),
  useMutation: () => uploadUrlMock,
  useAction: (action: string) => {
    if (action === "template_images.claim") return claimMock;
    if (action === "project_templates_node.hubCatalogue") return hubCatalogueMock;
    if (action === "project_templates_node.previewLocalFolder") return previewMock;
    if (action === "project_templates_node.installLocalFolder") return installMock;
    return vi.fn();
  },
}));

vi.mock("@convex/_generated/api", () => ({
  api: {
    project_templates: { catalogue: "project_templates.catalogue" },
    template_images: { agentImages: "template_images.agentImages", uploadUrl: "template_images.uploadUrl", claim: "template_images.claim", discard: "template_images.discard" },
    project_templates_node: {
      hubCatalogue: "project_templates_node.hubCatalogue",
      previewHubTemplate: "project_templates_node.previewHubTemplate",
      installHubTemplate: "project_templates_node.installHubTemplate",
      previewLocalFolder: "project_templates_node.previewLocalFolder",
      installLocalFolder: "project_templates_node.installLocalFolder",
    },
  },
}));

const manifest = { ...manifestFixture("seo"), id: "@acme/seo", name: "Acme SEO" };
const PLAN = { mcpHosts: ["seo.acme.dev"], secrets: [], skills: [], prerequisites: [] };

/** A file as `<Input webkitdirectory>` reports it. */
function pickedFile(path: string, content: string | Uint8Array) {
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
  return { webkitRelativePath: path, size: bytes.byteLength, arrayBuffer: async () => bytes.slice().buffer as ArrayBuffer };
}

describe("Add Agent from a local folder (#707)", () => {
  let container: HTMLDivElement;
  let root: Root;
  const onAdd = vi.fn();

  beforeEach(() => {
    for (const mock of [previewMock, installMock, hubCatalogueMock, catalogueMock, agentImagesMock, uploadUrlMock, claimMock, onAdd]) mock.mockReset();
    hubCatalogueMock.mockResolvedValue({ entries: [] });
    catalogueMock.mockReturnValue([]);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    document.body.innerHTML = "";
  });

  async function renderDialog(selfHost: boolean) {
    await act(async () => {
      root.render(
        <AddAgentDialog projectId="p-1" instanceId="instance-1" selfHost={selfHost} open onOpenChange={() => {}} onAdd={onAdd} />,
      );
    });
  }

  async function pickFolder(files: ReturnType<typeof pickedFile>[]) {
    const input = document.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error("No folder input");
    Object.defineProperty(input, "files", { value: files, configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  const buttonLabels = () => Array.from(document.querySelectorAll("button")).map((b) => b.textContent?.trim());

  const GOOD_FOLDER = [pickedFile("acme-seo/package.json", "{}"), pickedFile("acme-seo/CLAW.md", "# c")];

  it("offers the option on a self-hosted deployment", async () => {
    await renderDialog(true);
    expect(buttonLabels()).toContain("Add from a local folder");
  });

  it("does not offer the option on the hosted deployment", async () => {
    await renderDialog(false);
    expect(buttonLabels()).not.toContain("Add from a local folder");
    expect(document.querySelector('input[type="file"]')).toBeNull();
  });

  it("only lists hub templates, even when the Project has other templates installed", async () => {
    catalogueMock.mockReturnValue([
      { templateId: manifest.id, manifest, version: "1.0.0", origin: "linked_folder", plan: PLAN, added: false },
      { templateId: "@example/local", manifest: { ...manifest, name: "Local only" }, version: "1.0.0", origin: "local_folder", plan: PLAN, added: false },
      { templateId: "@example/installed", manifest: { ...manifest, name: "Installed from hub" }, version: "1.0.0", origin: "hub", plan: PLAN, added: false },
      { templateId: "@example/added", manifest, version: "1.0.0", origin: "linked_folder", plan: PLAN, added: true },
    ]);
    hubCatalogueMock.mockResolvedValue({ entries: [
      { templateId: manifest.id, name: "Published SEO", category: "marketing", tag: "seo@1.0.0", verification: "official" },
      { templateId: "@example/added", name: "Already added", category: "marketing", tag: "added@1.0.0", verification: "official" },
    ] });

    await renderDialog(true);

    expect(document.body.textContent).toContain("Published SEO");
    expect(document.body.textContent).toContain("Installed from hub");
    expect(document.body.textContent).not.toContain("Acme SEO");
    expect(document.body.textContent).not.toContain("Local only");
    expect(document.body.textContent).not.toContain("Already added");
    expect(buttonLabels()).toContain("Add from a local folder");
  });

  it("sends the picked folder's files to the preview and shows the installation plan, installing nothing", async () => {
    previewMock.mockResolvedValue({ status: "ok", manifest, plan: PLAN });
    await renderDialog(true);
    await pickFolder([...GOOD_FOLDER, pickedFile("acme-seo/.git/HEAD", "ref")]);

    expect(previewMock).toHaveBeenCalledWith({
      instanceId: "instance-1",
      files: [
        { path: "CLAW.md", content: "# c" },
        { path: "package.json", content: "{}" },
      ],
    });
    expect(document.body.textContent).toContain("seo.acme.dev");
    expect(installMock).not.toHaveBeenCalled();
  });

  it("installs the folder then activates the Agent on confirmation", async () => {
    previewMock.mockResolvedValue({ status: "ok", manifest, plan: PLAN });
    installMock.mockResolvedValue({ status: "installed", templateId: "@acme/seo", version: "1.0.0" });
    onAdd.mockResolvedValue(undefined);
    await renderDialog(true);
    await pickFolder(GOOD_FOLDER);

    const apiKey = document.querySelector<HTMLInputElement>("input[type=password], input[type=text]");
    if (apiKey) {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      await act(async () => {
        setter.call(apiKey, "key-1");
        apiKey.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    const confirm = Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.includes("Install and activate"))!;
    await act(async () => {
      confirm.click();
    });

    expect(installMock).toHaveBeenCalledWith({
      instanceId: "instance-1",
      files: [
        { path: "CLAW.md", content: "# c" },
        { path: "package.json", content: "{}" },
      ],
    });
    expect(onAdd).toHaveBeenCalledWith("@acme/seo", expect.any(Object));
  });

  it("shows the Agent's image on the confirm step and uploads the images only on confirmation", async () => {
    const image = png(8, 8);
    previewMock.mockResolvedValue({ status: "ok", manifest: { ...manifest, image: "agent.png", requirements: [] }, plan: PLAN });
    uploadUrlMock.mockResolvedValue("https://upload.example.com");
    claimMock.mockResolvedValue({ path: "profiles/agent.png", storageId: "stored-1", sha256: "abc" });
    installMock.mockResolvedValue({ status: "installed", templateId: "@acme/seo", version: "1.0.0" });
    onAdd.mockResolvedValue(undefined);
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ storageId: "raw-1" })));
    vi.stubGlobal("fetch", fetchMock);
    await renderDialog(true);
    await pickFolder([...GOOD_FOLDER, pickedFile("acme-seo/profiles/opengroow.yml", "image: agent.png"), pickedFile("acme-seo/profiles/agent.png", image)]);

    expect(previewMock.mock.calls[0]![0]).toMatchObject({ imagePaths: ["profiles/agent.png"] });
    expect(document.querySelector<HTMLImageElement>("[data-slot=agent-image]")?.src).toBe(`data:image/png;base64,${Buffer.from(image).toString("base64")}`);
    expect(fetchMock).not.toHaveBeenCalled();

    const confirm = Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.includes("Install and activate"))!;
    await act(async () => {
      confirm.click();
    });

    expect([...(fetchMock.mock.calls[0]![1].body as Uint8Array)]).toEqual([...image]);
    expect(claimMock).toHaveBeenCalledWith({ instanceId: "instance-1", path: "profiles/agent.png", storageId: "raw-1" });
    expect(installMock.mock.calls[0]![0]).toMatchObject({ images: [{ path: "profiles/agent.png", storageId: "stored-1", sha256: "abc" }] });
    vi.unstubAllGlobals();
  });

  it("shows an installed Template's image in the catalogue, and the avatar of one without", async () => {
    catalogueMock.mockReturnValue(
      ["with", "without"].map((name) => ({ templateId: `@acme/${name}`, origin: "hub", added: false, version: "1.0.0", manifest: { ...manifest, id: `@acme/${name}`, name }, plan: PLAN })),
    );
    agentImagesMock.mockReturnValue({ "@acme/with": "https://files.example.com/with" });
    await renderDialog(false);

    expect(Array.from(document.querySelectorAll<HTMLImageElement>("[data-slot=agent-image]"), (img) => img.src)).toEqual(["https://files.example.com/with"]);
    expect(document.querySelectorAll("[data-slot=agent-avatar]")).toHaveLength(1);
  });

  it("shows the validation error of the server and installs nothing", async () => {
    previewMock.mockResolvedValue({ status: "error", errorMessage: "CLAW.md: missing agent.id" });
    await renderDialog(true);
    await pickFolder(GOOD_FOLDER);

    expect(document.body.textContent).toContain("CLAW.md: missing agent.id");
    expect(installMock).not.toHaveBeenCalled();
  });

  it("refuses a folder without CLAW.md or with a binary file before calling the server", async () => {
    await renderDialog(true);
    await pickFolder([pickedFile("acme-seo/package.json", "{}")]);
    expect(document.body.textContent).toContain("CLAW.md");

    await pickFolder([...GOOD_FOLDER, pickedFile("acme-seo/logo.png", new Uint8Array([0x89, 0xff, 0xfe]))]);
    expect(document.body.textContent).toContain("logo.png");
    expect(previewMock).not.toHaveBeenCalled();
  });
});
