import { describe, expect, it } from "vitest";
import { completeProduction } from "../mission_dispatcher/production_poll_node";

// A completed Production Job reaches review with a Publishable carrying the video, whether or not the Template
// declares `publish.resource` (the production contract fixes the media source: get_video).

const VIDEO = { videoUrl: "https://media.example.com/runs/job-1/outputs/final.mp4" };
const DRAFT = { kind: "video", title: "Title", caption: "Caption" };

const template = (publish: Record<string, unknown>) =>
  ({ manifest: { missionTypes: [{ type: "produce_video", kind: "creative", publish }] } }) as never;
const run = {
  missionType: "produce_video",
  mcpJob: { jobId: "job-1", jobType: "produce_video", missionType: "produce_video", serverName: "video-mcp", summary: "s", reviewQuestions: [], publishableDraft: DRAFT },
} as never;

describe("completeProduction", () => {
  it("builds the Publishable from get_video when publish declares no resource", () => {
    const decision = completeProduction(template({ kind: "video", platforms: ["instagram"] }), run, VIDEO as never);
    expect(decision).toMatchObject({ type: "markCompleted", result: { status: "needs_human_review", artifact: { publishable: { ...DRAFT, ...VIDEO } } } });
  });

  it("keeps the video as display metadata when the Mission type declares no publish", () => {
    const decision = completeProduction({ manifest: { missionTypes: [{ type: "produce_video", kind: "creative" }] } } as never, run, VIDEO as never);
    expect(decision).toMatchObject({ type: "markCompleted", result: { artifact: { metadata: VIDEO } } });
  });
});
