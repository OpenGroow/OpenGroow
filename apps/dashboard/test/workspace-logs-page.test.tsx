/** @vitest-environment jsdom */

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceLogsPage } from "../src/components/workspace-logs-page";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const getWorkspaceRunTranscriptMock = vi.fn();
const useActionMock = vi.fn();
const useQueryMock = vi.fn();
const useAuthenticatedInstancesMock = vi.fn();
const routerPushMock = vi.fn();
const searchParamsGetMock = vi.fn().mockReturnValue(null);

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: routerPushMock }),
  useSearchParams: () => ({ get: searchParamsGetMock }),
}));

vi.mock("convex/react", () => ({
  useAction: (...args: unknown[]) => useActionMock(...args),
  useQuery: (...args: unknown[]) => useQueryMock(...args),
}));

vi.mock("@convex/_generated/api", () => ({
  api: {
    workspace_logs: {
      listMissionsForWorkspace: "workspace_logs.listMissionsForWorkspace",
      listRunsForMission: "workspace_logs.listRunsForMission",
      listJobsForWorkspace: "workspace_logs.listJobsForWorkspace",
      listRunsForJob: "workspace_logs.listRunsForJob",
      listStandaloneRunsForWorkspace: "workspace_logs.listStandaloneRunsForWorkspace",
    },
    workspace_logs_node: {
      getWorkspaceRunTranscript: "workspace_logs_node.getWorkspaceRunTranscript",
    },
    jobs_node: { cancelRun: "jobs_node.cancelRun" },
    missions_node: { cancelMission: "missions_node.cancelMission" },
    runs: { getStatus: "runs.getStatus" },
  },
}));

vi.mock("@/src/hooks/use-authenticated-instances", () => ({
  useAuthenticatedInstances: () => useAuthenticatedInstancesMock(),
}));

const MISSION_1 = {
  _id: "mission-1",
  name: "Weekly SEO report",
  number: 1,
  status: "done",
  updatedAt: 2000,
  createdAt: 1000,
};

const RUN_1 = {
  _id: "run-1",
  missionId: "mission-1",
  status: "completed",
  createdAt: 1500,
};

let jobRunning = false;
let standaloneGroups: unknown[] = [];
const GENERATION = {
  rootId: "gen-1",
  kind: "generation",
  detail: "A calm reaction",
  createdAt: 5000,
  attempts: [{ _id: "gen-1", status: "failed", createdAt: 5000 }, { _id: "gen-2", status: "completed", createdAt: 6000 }],
};
const JOB_1 = {
  _id: "job-1",
  jobType: "source_ingestion",
  label: "social-agent",
  lastOutcome: "failed",
  lastError: "2 Sources invalid",
  lastRunAt: 3000,
};

const GENERIC_JOB = {
  _id: "job-review-1",
  jobType: "strategic_review",
  label: "Strategy Agent",
  lastOutcome: "succeeded",
  lastRunAt: 4000,
};

const JOB_RUN_1 = {
  _id: "job-run-1",
  jobId: "job-1",
  status: "failed",
  createdAt: 3000,
  errorMessage: "Sources invalid at #2",
};

describe("WorkspaceLogsPage", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    routerPushMock.mockReset();
    getWorkspaceRunTranscriptMock.mockReset();
    useActionMock.mockReset();
    useQueryMock.mockReset();
    useAuthenticatedInstancesMock.mockReset();
    searchParamsGetMock.mockReturnValue(null);
    standaloneGroups = [];

    useAuthenticatedInstancesMock.mockReturnValue([
      { _id: "instance-record-1", jobId: "job-1", status: "ready", openclawId: "instance-1" },
    ]);
    useActionMock.mockImplementation((action: string) => {
      if (action === "workspace_logs_node.getWorkspaceRunTranscript") {
        return getWorkspaceRunTranscriptMock;
      }
      if (action === "jobs_node.cancelRun" || action === "missions_node.cancelMission") return vi.fn();
      throw new Error(`Unexpected action: ${action}`);
    });
    useQueryMock.mockImplementation((query: string, args: unknown) => {
      if (query === "workspace_logs.listMissionsForWorkspace") {
        return args === "skip" ? undefined : [MISSION_1];
      }
      if (query === "workspace_logs.listRunsForMission") {
        return args === "skip" ? undefined : [RUN_1];
      }
      if (query === "workspace_logs.listJobsForWorkspace") {
        return args === "skip" ? undefined : [{ ...JOB_1, running: jobRunning }];
      }
      if (query === "workspace_logs.listRunsForJob") {
        return args === "skip" ? undefined : [JOB_RUN_1];
      }
      if (query === "runs.getStatus") return undefined;
      if (query === "workspace_logs.listStandaloneRunsForWorkspace") return args === "skip" ? undefined : standaloneGroups;
      throw new Error(`Unexpected query: ${query}`);
    });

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

  async function renderPage() {
    const params = Promise.resolve({ projectId: "instance-1", workspaceKey: "ws-hello" });
    await act(async () => {
      root.render(<WorkspaceLogsPage params={params} />);
    });
  }

  const buttonWith = (text: string) =>
    Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.includes(text));
  async function click(el: Element | undefined) {
    if (!el) throw new Error("element not found");
    await act(async () => {
      el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
  }
  /** Expands the Mission and picks its Run, as the founder does. */
  async function openMissionRun() {
    await click(buttonWith("Weekly SEO report"));
    await click(buttonWith("Completed"));
  }
  const openJobsTab = () => click(Array.from(document.querySelectorAll('[role="tab"]')).find((tab) => tab.textContent === "Jobs"));
  const transcript = (value: unknown) => getWorkspaceRunTranscriptMock.mockResolvedValue(value);

  it("reads no transcript until a Run is picked", async () => {
    await renderPage();
    expect(getWorkspaceRunTranscriptMock).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("Execution details");
  });

  it("lists Missions belonging to this Workspace's Agent", async () => {
    await renderPage();
    expect(document.body.textContent).toContain("Weekly SEO report");
  });

  it("picking a Mission's Run reads that Run's transcript for the matched runtime instance and workspace key", async () => {
    getWorkspaceRunTranscriptMock.mockReturnValue(new Promise(() => {}));
    await renderPage();
    await openMissionRun();
    expect(getWorkspaceRunTranscriptMock).toHaveBeenCalledWith({ instanceId: "instance-1", workspaceKey: "ws-hello", runId: "run-1" });
    expect(document.body.textContent).toContain("Loading logs");
  });

  it("shows an empty state when the Run left no transcript", async () => {
    transcript({ found: false, turns: [] });
    await renderPage();
    await openMissionRun();
    expect(document.body.textContent).toContain("No runs yet");
  });

  it("renders the transcript turns without exposing infra terms", async () => {
    transcript({
      found: true,
      turns: [
        { kind: "message", role: "user", text: "Write the weekly report", timestamp: "2026-07-02T10:00:00.000Z" },
        { kind: "message", role: "assistant", text: "Here is the report.", timestamp: "2026-07-02T10:00:05.000Z" },
      ],
      runId: "run-1",
      parent: { kind: "mission", missionId: "mission-1" },
    });
    await renderPage();
    await openMissionRun();
    expect(document.body.textContent).toContain("Write the weekly report");
    expect(document.body.textContent).toContain("Here is the report.");
    expect(document.body.textContent).not.toContain("sessionKey");
    expect(document.body.textContent).not.toContain("instanceId");
    expect(document.body.textContent).not.toContain("session");
  });

  it("renders the Agent's Markdown and keeps the instruction as plain text", async () => {
    transcript({
      found: true,
      turns: [
        { kind: "message", role: "user", text: "Use **this** literally", timestamp: "2026-07-02T10:00:00.000Z" },
        {
          kind: "message",
          role: "assistant",
          text: "What the data showed:\n\n- **19 Publications** measured\n- see `report.json`",
          timestamp: "2026-07-02T10:00:05.000Z",
        },
      ],
      runId: "run-1",
      parent: { kind: "mission", missionId: "mission-1" },
    });
    await renderPage();
    await openMissionRun();
    expect(document.querySelector("strong")?.textContent).toBe("19 Publications");
    expect(document.querySelector("code")?.textContent).toBe("report.json");
    expect(document.body.textContent).not.toContain("**19 Publications**");
    expect(document.body.textContent).toContain("Use **this** literally");
  });

  it("shows an error state when the transcript cannot be read", async () => {
    getWorkspaceRunTranscriptMock.mockRejectedValue(new Error("boom"));
    await renderPage();
    await openMissionRun();
    expect(document.body.textContent).toContain("Could not load logs");
    expect(document.body.textContent).toContain("boom");
  });

  it("navigates back to the Workspace page", async () => {
    await renderPage();
    await click(buttonWith("Back to Workspace"));
    expect(routerPushMock).toHaveBeenCalledWith("/projects/instance-1/settings/workspaces/ws-hello");
  });

  it("has no back-to-Workspace button when it is an Agent page's Logs tab", async () => {
    const params = Promise.resolve({ projectId: "instance-1", workspaceKey: "ws-hello" });
    await act(async () => {
      root.render(<WorkspaceLogsPage params={params} agentTemplateId="hello" />);
    });
    expect(buttonWith("Back to Workspace")).toBeUndefined();
  });

  it("offers to stop a running job", async () => {
    jobRunning = true;
    try {
      await renderPage();
      await openJobsTab();
    } finally {
      jobRunning = false;
    }
    expect(document.body.textContent).toContain("social-agent");
    expect(buttonWith("Stop Run")).toBeDefined();
  });

  it("lists the Agent's jobs in their tab, the first one expanded with its executions and their attempts", async () => {
    await renderPage();
    await openJobsTab();
    expect(document.body.textContent).toContain("social-agent");
    expect(buttonWith("Stop Run")).toBeUndefined();
    expect(document.body.textContent).toContain("1 attempt");
    expect(document.querySelector('[aria-label="Attempt 1: Failed"]')).not.toBeNull();
  });

  it("selecting a job execution reads its latest attempt's transcript, tool calls included", async () => {
    transcript({
      found: true,
      turns: [
        { kind: "tool_call", toolName: "read_file", arguments: { path: "batch.json" } },
        { kind: "tool_result", toolName: "read_file", success: true, result: "batch content" },
      ],
      runId: "job-run-1",
      parent: { kind: "job", jobId: "job-1" },
    });
    await renderPage();
    await openJobsTab();
    await click(buttonWith("1 attempt"));
    expect(getWorkspaceRunTranscriptMock).toHaveBeenLastCalledWith({ instanceId: "instance-1", workspaceKey: "ws-hello", runId: "job-run-1" });
    expect(document.body.textContent).toContain("read_file");
    expect(document.body.textContent).toContain("batch.json");
    expect(document.body.textContent).toContain("batch content");
  });

  it("shows the activity list and opens a Tool Call to its full payloads", async () => {
    transcript({
      found: true,
      turns: [
        { kind: "tool_call", toolName: "read_file", toolCallId: "c1", arguments: { path: "a-very-long-path.json" } },
        { kind: "tool_result", toolName: "read_file", toolCallId: "c1", success: true, result: "file body" },
      ],
      runId: "run-1",
      parent: { kind: "mission", missionId: "mission-1" },
    });
    await renderPage();
    await openMissionRun();
    expect(document.querySelector('[data-testid="trace-list"]')).not.toBeNull();
    const details = document.querySelector("details");
    expect(details?.textContent).toContain("a-very-long-path.json");
    expect(details?.textContent).toContain("file body");
  });

  it("has no Generations tab for an Agent that never ran on its own", async () => {
    await renderPage();
    expect(Array.from(document.querySelectorAll('[role="tab"]')).map((tab) => tab.textContent)).toEqual(["Missions", "Jobs"]);
  });

  it("lists the Agent's generations in their tab, each with its attempts, and reads the latest attempt", async () => {
    standaloneGroups = [GENERATION];
    transcript({ found: true, turns: [{ kind: "message", role: "assistant", text: "generation transcript" }], runId: "gen-2", parent: { kind: "standalone", runId: "gen-2" } });
    await renderPage();
    await click(Array.from(document.querySelectorAll('[role="tab"]')).find((tab) => tab.textContent === "Generations"));
    expect(document.body.textContent).toContain("Recipe generation");
    expect(document.body.textContent).toContain("A calm reaction");
    expect(document.querySelector('[aria-label="Attempt 1: Failed"]')).not.toBeNull();
    await click(buttonWith("2 attempts"));
    expect(getWorkspaceRunTranscriptMock).toHaveBeenLastCalledWith({ instanceId: "instance-1", workspaceKey: "ws-hello", runId: "gen-2" });
    expect(document.body.textContent).toContain("generation transcript");
  });

  it("opens the Run a link names (?runId=), on its tab", async () => {
    standaloneGroups = [GENERATION];
    searchParamsGetMock.mockImplementation((key: string) => (key === "runId" ? "gen-1" : null));
    transcript({ found: true, turns: [], runId: "gen-1", parent: { kind: "standalone", runId: "gen-1" } });
    await renderPage();
    expect(getWorkspaceRunTranscriptMock).toHaveBeenCalledWith({ instanceId: "instance-1", workspaceKey: "ws-hello", runId: "gen-1" });
    expect(document.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("Generations");
  });

  it("opens on the Jobs tab when the Agent has jobs but no Mission", async () => {
    useQueryMock.mockImplementation((query: string, args: unknown) => {
      if (query === "workspace_logs.listMissionsForWorkspace") return args === "skip" ? undefined : [];
      if (query === "workspace_logs.listJobsForWorkspace") return args === "skip" ? undefined : [GENERIC_JOB];
      if (query === "workspace_logs.listRunsForJob") return args === "skip" ? undefined : [JOB_RUN_1];
      if (query === "workspace_logs.listStandaloneRunsForWorkspace") return args === "skip" ? undefined : [];
      return undefined;
    });
    await renderPage();
    expect(document.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("Jobs");
    expect(document.body.textContent).toContain("Strategy Agent");
  });
});
