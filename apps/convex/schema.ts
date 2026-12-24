import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { hubPackageTables } from "./hub_packages_schema";
import { publisherTables } from "./publisher_schema";
import { analyticsTables } from "./analytics_schema";
import { productionRecordV, startErrorV, strategicDecisionV, droppedContentV, refusedContentV, feasibilityV } from "./planned_content_schema";
import { LEGACY_VIDEO_MIGRATION_REASON, MIGRATED_TO_GENERIC_VIDEO, RECIPE_UNAVAILABLE, RECIPE_INCOMPATIBLE, RECIPE_WITHDRAWN } from "./schedule_reasons";
import {
  commandStatusV,
  jobOutcomeV,
  jobStateV,
  jobTypeV,
  instanceJobStatusV,
  missionStatusV,
  projectAgentSkillV,
  projectAgentStatusV,
  runStatusV,
  templateOriginV,
  gitOriginV,
  runtimeStatusV,
  scheduleStatusV,
  scheduleUnitV,
  reasoningEffortV,
} from "./validators";
import { artifactV, runResultV } from "./run_result";
import { classificationProposalV } from "./classification_proposal";
import { indexingOutcomeV } from "./indexing";
import { reconcileDecisionLogV } from "./mission_dispatcher/decision_log";
import { sourceMarketingV, sourceStatusV } from "./source_schema";
import { sourcePerformanceV } from "./source_performance";
import { sourceJobOutcomeV, sourceJobStateV } from "./validators";
import { cycleFindingV, cycleInputV, reportCycleV } from "./strategic_cycle_report_schema";

// Job/provisioning metadata produced by the remote control-plane
// InstanceProvisioner (docs/CONTROL_PLANE.md). `jobId` remains the table's
// primary identity regardless of provisioner — the local provisioner
// (issue #262) populates it too, with a synthetic id — but the rest of this
// group only makes sense for the async, server-backed job model. All the
// network/server fields are optional and opaque to the product. Stored field
// names are stable: renaming them would require a data migration.
// See ADR-028 (docs/adr/028-instanceprovisioner-seam-for-oss-single-project-self.md).
const controlPlaneInstanceProvisioningFields = {
  // The Project this Instance runs (#724, ADR-066). Always set.
  projectId: v.id("projects"),
  jobId: v.string(),
  status: instanceJobStatusV,
  error: v.optional(v.string()),
  createdAt: v.string(),
  startedAt: v.optional(v.string()),
  finishedAt: v.optional(v.string()),
  networkId: v.optional(v.number()),
  networkName: v.optional(v.string()),
  brokerServerId: v.optional(v.number()),
  brokerPrivateIp: v.optional(v.string()),
  openclawServerId: v.optional(v.number()),
  openclawName: v.optional(v.string()),
  openclawId: v.optional(v.string()),
  openclawKeyId: v.optional(v.string()),
  openclawGatewayToken: v.optional(v.string()),
  openclawVersion: v.optional(v.string()),
  openclawVersionUpdatedAt: v.optional(v.string()),
};

// Runtime/business state shared by every deployment mode (remote control-plane or local
// self-host) — none of it depends on how the Instance was provisioned.
const genericInstanceRuntimeFields = {
  runtimeStatus: v.optional(runtimeStatusV),
  runtimeReady: v.optional(v.boolean()),
  runtimeStatusUpdatedAt: v.optional(v.string()),
  runtimeStatusError: v.optional(v.string()),
  whatsAppChannel: v.optional(
    v.object({
      linked: v.boolean(),
      connected: v.boolean(),
      phoneNumber: v.optional(v.string()),
      configSyncedAt: v.optional(v.string()),
      // Manual kill switch (dashboard "Disable" action) — distinct from
      // linked/connected, which reflect OpenClaw's own channel state.
      enabled: v.optional(v.boolean()),
      // Consecutive failed link probes (issue #493 watchdog) — reset to 0
      // the moment a probe reports linked:true, never persisted across an
      // explicit reconfiguration of the phone number.
      linkFailureCount: v.optional(v.number()),
      // Set when the watchdog itself flips `enabled` to false, so the
      // dashboard can explain an unexpected disable instead of looking like
      // a manual action nobody remembers taking.
      autoDisabledReason: v.optional(v.string()),
      updatedAt: v.string()
    })
  ),
  telegramChannel: v.optional(
    v.object({
      configured: v.boolean(),
      updatedAt: v.string()
    })
  ),
  // A "Provider" (see GLOSSARY.md) is an AI model route configured for this
  // Instance — either a linked OAuth subscription or a direct API key.
  // Replaces the earlier separate authProvider/aiConfigs fields (#280):
  // those tracked "linked"/"configured" independently per auth kind, which
  // could disagree about which provider the agent actually calls. Here,
  // exactly one entry has inUse: true, enforced by the mutations that write
  // this array, never by convention alone.
  providers: v.optional(
    v.array(
      v.object({
        kind: v.union(v.literal("subscription"), v.literal("apikey")),
        // OpenClaw's own canonical provider id ("openai", "anthropic",
        // "xiaomi"...) — see docs/concepts/oauth.md. Two entries may share a
        // provider id (e.g. an "openai" apikey and an "openai" subscription
        // configured at once); (provider, kind) is the unique key.
        provider: v.string(),
        model: v.string(),
        baseUrl: v.optional(v.string()),
        // Absent: OpenClaw's own default for the model.
        reasoningEffort: v.optional(reasoningEffortV),
        inUse: v.boolean(),
        updatedAt: v.string()
      })
    )
  ),
  speechToText: v.optional(
    v.object({
      provider: v.string(),
      enabled: v.boolean(),
      updatedAt: v.string()
    })
  ),
  workspaceList: v.optional(
    v.object({
      workspaces: v.array(
        v.object({
          workspaceKey: v.string(),
          label: v.string(),
          absolutePath: v.string(),
          isActive: v.boolean(),
          kind: v.string(),
          availableFiles: v.array(
            v.object({
              filePath: v.string(),
              title: v.string(),
              kind: v.string(),
            })
          ),
        })
      ),
      updatedAt: v.string(),
    })
  ),
  ipv4: v.optional(v.string()),
  updatedAt: v.string(),
};

const runSharedFields = {
  // Production Runs (ADR-092): the Production Manifest OpenGroow assembled, stored before it is submitted and never
  // changed, so a repeated submission sends the same bytes. `submitAttempts` and `submitClaimedAt` serve the
  // submission's retries and lease.
  production: v.optional(
    v.object({
      manifest: v.any(),
      submitAttempts: v.number(),
      submitClaimedAt: v.optional(v.number()),
      // How many Jobs were started for this Run (the first included), and when a failed Job's new attempt
      // may be submitted. Each attempt uses its own idempotency key (`<runId>`, then `<runId>:2`, ...).
      jobAttempts: v.optional(v.number()),
      retryNotBefore: v.optional(v.number()),
      callRetryNotBefore: v.optional(v.number()),
      // Version 4 (ADR-094, #283): `manifest` holds the complete native arguments, the idempotency key included, exactly as
      // sent. `idempotencyKey` is that key (absent when the Template declares no idempotency), `fingerprint` the Effective
      // Tool Schema the arguments were validated against, and `sendingAt` when a submission without declared idempotency
      // was sent: a later attempt that finds it ends the Run `submission_unknown` instead of sending again.
      idempotencyKey: v.optional(v.string()),
      fingerprint: v.optional(v.string()),
      sendingAt: v.optional(v.number()),
    }),
  ),
  // Historical v3 dispatch counter on stored Runs. Retain the original execution record on upgrade.
  dispatchAttempts: v.optional(v.number()),
  // Content Planning Runs only (ADR-111): what the Feasibility Check refused and the plan therefore does not hold.
  droppedContents: v.optional(v.array(droppedContentV)),
  // Strategic Review Runs only (ADR-085, ADR-108): the instant the Run started, the Cycle Report as of that instant
  // and the base Review, pinned by Convex when the Run starts, never taken from the Agent. Written once at creation
  // (a retried Run copies them), so every dispatch of the Run, its tools and its result handler read the same values.
  strategicReview: v.optional(
    v.object({
      asOf: v.number(),
      cycleReport: v.array(reportCycleV),
      baseReviewId: v.optional(v.id("strategicReviews")),
      // The Strategic Cycle whose preparation runs this Review (ADR-108); absent for a standalone Review.
      strategicCycleId: v.optional(v.id("strategicCycles")),
      // Why the Cycle Report holds no cycle to learn from (ADR-109): no cycle has a Publication, or none is mature yet.
      dataState: v.optional(v.union(v.literal("no_cycle_data"), v.literal("no_mature_cycle"))),
    }),
  ),
  // Content Planning Runs only (ADR-086, ADR-108): everything the plan depends on, pinned by Convex when the Run
  // starts and copied by a retried Run. The Strategic Cycle it prepares (its Configuration snapshot gives the duration
  // and the timezone) and, per Content Type, the target of the cycle and the Publish targets (only those still existing
  // at dispatch). `ignored` lists what the configuration asked for and was unavailable.
  contentPlanning: v.optional(
    v.object({
      strategicCycleId: v.id("strategicCycles"),
      targets: v.array(
        v.object({
          // The Content Type (`publish.kind` of the manifest).
          contentType: v.string(),
          target: v.number(),
          publishTargets: v.array(v.string()),
        }),
      ),
      ignored: v.array(v.string()),
      // The replacement round of a plan (ADR-111): this Run only replaces the contents its checks refused.
      replacement: v.optional(v.object({ planId: v.id("contentPlans"), refused: v.array(refusedContentV) })),
    }),
  ),
  // Set on the execution a SourceJob resumes after an enrichment (issue
  // #533): the awaiting Run whose `intermediateResult` (the external job's
  // output, or its failure) it receives in context.md.
  resumedFromRunId: v.optional(v.id("runs")),
  ownerId: v.string(),
  instanceId: v.string(),
  templateId: v.string(),
  agentName: v.string(),
  sessionKey: v.string(),
  humanFeedback: v.optional(v.string()),
  // The whole error of the failed Run a manual Retry comes from, for the Agent (ADR-110).
  previousError: v.optional(v.string()),
  // The one re-read of a tool schema this Run may make, on a refusal that may come from it (ADR-110).
  schemaReread: v.optional(v.object({ startedAt: v.number(), done: v.boolean() })),
  // What the MCP client negotiated with the server of this Run's job, reused by the polls that follow (ADR-110).
  mcpPeer: v.optional(v.string()),
  // The last error of a poll that is to be tried again, filtered and bounded: part of the failure if the Run times out.
  lastPollError: v.optional(v.string()),
  status: runStatusV,
  dispatchedAt: v.optional(v.number()),
  dispatchCommandId: v.optional(v.id("commands")),
  resultReadCommandId: v.optional(v.id("commands")),
  // How many reconcile ticks failed to apply their decision (a mutation that threw): past a bound the Run
  // fails instead of being retried at every tick.
  applyFailures: v.optional(v.number()),
  // Set once a last-chance workspace read has been dispatched after the
  // salvage-read grace period elapsed on a stale not-found (see
  // ReconcileSnapshot.finalReadCommandId in mission_dispatcher/reconciliation.ts).
  finalReadCommandId: v.optional(v.id("commands")),
  // Set when the agent hands back a pointer to a long-running MCP job
  // (status `awaiting_job`); OpenGroow polls this job until terminal (#138).
  // `summary`/`reviewQuestions` are the human-facing copy the agent intended
  // for the eventual needs_human_review result, promoted on job completion.
  mcpJob: v.optional(
    v.object({
      serverName: v.string(),
      jobId: v.string(),
      summary: v.string(),
      reviewQuestions: v.array(v.string()),
      // The MCP tool name the Agent called (ADR-026), forwarded from the
      // in_progress RunResult's `job.jobType`. Optional only for legacy Runs
      // written before this field existed (pre-#243); every Run written
      // going forward always has it, since run_result.ts's zod schema still
      // requires `job.jobType` on the in_progress handoff shape.
      jobType: v.optional(v.string()),
      missionType: v.optional(v.string()),
      // SourceJob execution only (issue #533): the `sources` row this job
      // enriches, as the Agent reported it. Agent-supplied, so resolved and
      // ownership-checked at poll time rather than typed as an id here.
      sourceRef: v.optional(v.string()),
      // The text part of the Publishable the Agent wrote in its `in_progress`
      // RunResult (Mission types whose `publish` declares a `resource`). The
      // media is fetched from the MCP when the job completes and merged into it.
      publishableDraft: v.optional(v.any()),
    }),
  ),
  completedAt: v.optional(v.number()),
  result: v.optional(runResultV),
  errorMessage: v.optional(v.string()),
  // Set by `markResumed` (ADR-026) on the Run whose Intermediate External
  // Job just resolved — the terminal snapshot of *this* Run's own job,
  // distinct from `mission.lastIntermediateResult`/`lastRetryableFailure`
  // (which only ever hold the most recent one, unlinked to a specific Run).
  // Lets the dashboard show why each individual "resumed" Run resumed,
  // not just the latest. `{ jobType, output }` on a resumption, or
  // `{ jobType, error, details }` on a retryable failure — same shapes as
  // the Mission-level fields above, just also kept per-Run.
  intermediateResult: v.optional(v.any()),
  // Read-only audit snapshot of what this Run actually received at dispatch
  // (ADR-050, amends ADR-018): `AGENTS.md`/`context.md` are rebuilt fresh at
  // every dispatch and never otherwise persisted, so nothing keeps a durable
  // copy of what a given Run was given. Written once by `markRunning`, never
  // synced or re-derived — a Run's snapshot reflects the Brand Core/Template
  // instructions as they were at that Run's dispatch, which will diverge
  // from the live Brand Core/`AGENTS.md` over time by design.
  agentsMdSnapshot: v.optional(v.string()),
  contextMdSnapshot: v.optional(v.string()),
  createdAt: v.number(),
  updatedAt: v.number(),
};

/**
 * The Starting Recipe of a Recipe Generation (ADR-104): the recipe, the id and number of its latest version at the
 * start, the use, and its name and description at the start (what a proposal is compared with, whatever the use).
 */
export const startingRecipePinV = v.object({
  recipeId: v.id("productionRecipes"),
  versionId: v.id("productionRecipeVersions"),
  version: v.number(),
  use: v.union(v.literal("adapt"), v.literal("modify")),
  name: v.string(),
  description: v.string(),
});

/**
 * A Technical Recipe (ADR-092): the production MCP's own JSON object, stored as written, as a native Convex object.
 * OpenGroow never reads inside it, so only its being an object is a rule here. Known MVP limitation of OpenGroow's
 * storage (not of MCP): Convex refuses a field name that starts with `$` or `_`, so such a key is refused early, with
 * a JSON Pointer, before any function stores it (findUnstorableKey in agent-templates). The tool schemas, which
 * legitimately hold `$ref` / `$defs`, are stored as JSON text instead (mcpToolSchemas).
 */
export const technicalRecipeV = v.record(v.string(), v.any());

export default defineSchema({
  ...publisherTables,
  ...analyticsTables,
  ...hubPackageTables,
  commands: defineTable({
    instanceId: v.string(),
    type: v.string(),
    payload: v.any(),
    status: commandStatusV,
    attempts: v.number(),
    lastAttemptAt: v.optional(v.number()),
    ackedAt: v.optional(v.number()),
    createdAt: v.number(),
    deferred: v.optional(v.boolean()),
    // A dispatch attempt already in progress may report a result after cancellation.
    cancelled: v.optional(v.boolean()),
  })
    .index("by_instance_status", ["instanceId", "status"])
    // Coalescing reads only the *dispatchable* queue (deferred === false), so
    // `deferred` belongs in the index rather than in a post-scan `.filter()`:
    // during a Broker outage the deferred backlog can grow without bound and
    // a filtered scan would read every one of those documents.
    .index("by_instance_and_status_and_deferred", ["instanceId", "status", "deferred"]),
  commandResults: defineTable({
    instanceId: v.string(),
    commandId: v.id("commands"),
    type: v.string(),
    payload: v.any(),
    ts: v.number(),
    createdAt: v.number(),
  })
    .index("by_instance_and_command", ["instanceId", "commandId"]),
  events: defineTable({
    instanceId: v.string(),
    eventId: v.string(),
    type: v.string(),
    payload: v.any(),
    ts: v.number(),
    createdAt: v.number()
  })
    .index("by_instance_created", ["instanceId", "createdAt"])
    .index("by_instance_event", ["instanceId", "eventId"])
    .index("by_created_at", ["createdAt"]),
  // The Project as its own entity (#724, ADR-066). `_id` is the stable identity
  // from the first moment; `projectId` is the string identifier the other tables
  // store (`instanceId`, `installedTemplates.projectId`): the Instance's
  // `openclawId`, copied unchanged by the backfill so no other table is
  // rewritten. Absent only while a remote Instance is still provisioning; set
  // once, never changed (re-provisioning does not move it).
  projects: defineTable({
    projectId: v.optional(v.string()),
    ownerId: v.optional(v.string()),
    displayName: v.optional(v.string()),
    // IANA zone of the Content Plans' days and times; UTC until saved.
    timezone: v.optional(v.string()),
    // Per-Project settings (and, for the cloud, quotas / subscription). Free-form
    // for now; nothing reads it yet.
    settings: v.optional(v.record(v.string(), v.any())),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_project_id", ["projectId"])
    .index("by_owner_id", ["ownerId"]),
  instances: defineTable({
    ...controlPlaneInstanceProvisioningFields,
    ...genericInstanceRuntimeFields,
  })
    .index("by_job_id", ["jobId"])
    .index("by_openclaw_id", ["openclawId"])
    .index("by_updated_at", ["updatedAt"])
    .index("by_project", ["projectId"])
    .index("by_whatsapp_channel_linked", ["whatsAppChannel.linked"]),
  // Only external deny entries installed by OpenGroow may be removed on a later sync.
  mcpPolicies: defineTable({
    instanceId: v.string(),
    lease: v.optional(v.object({ owner: v.string(), expiresAt: v.number() })),
    managed: v.array(v.object({ agentId: v.string(), globs: v.array(v.string()) })),
  }).index("by_instance", ["instanceId"]),
  projectAgents: defineTable({
    instanceId: v.string(),
    templateId: v.string(),
    workspaceKey: v.optional(v.string()),
    openclawAgentName: v.optional(v.string()),
    status: projectAgentStatusV,
    errorMessage: v.optional(v.string()),
    // Config Completeness (issue #320, ADR-034): when a statusCheck-gated
    // Activation reports `configured: false`, carries the MCP's own
    // `dashboardUrl` so the dashboard can render it as a real link instead
    // of parsing it out of free text. Only meaningful alongside errorMessage.
    errorLink: v.optional(v.string()),
    mcpServerKeys: v.array(v.string()),
    // Set when a server a `production` declaration names could not be removed
    // from the runtime (ADR-092): production Runs stay refused and the owner sees why.
    isolationError: v.optional(v.string()),
    config: v.optional(v.record(v.string(), v.any())),
    // Mission types the operator hides from this Agent's creation forms and
    // workspace (ADR-053). A deny-list: absent or empty hides nothing.
    hiddenMissionTypes: v.optional(v.array(v.string())),
    // Latest-known-state mirror of installed Agent Skills (issue #222). Bounded
    // by the small number of skills a Template can declare — not an unbounded list.
    skills: v.optional(v.array(projectAgentSkillV)),
    createdAt: v.number(),
    updatedAt: v.number(),
    // Set once the #601 migration has queued removal of instruction files and
    // top-level legacy Run artifacts from this managed workspace.
    legacyWorkspaceCleanupAt: v.optional(v.number()),
    // Cursor for the paginated #601 cleanup; absent means the first page.
    legacyWorkspaceCleanupCursor: v.optional(v.string()),
  })
    .index("by_instance_template", ["instanceId", "templateId"])
    .index("by_instance_status", ["instanceId", "status"])
    .index("by_template_status", ["templateId", "status"]),
  // Per-Project Template registry (#650, ADR-054). A Project is identified by
  // its Instance id (`instances.openclawId`): there is no Project table, and
  // the registry is keyed by that id. Several versions of a Template coexist;
  // exactly one per (project, template) is `current`. Files live in
  // `templateFiles`, one document each, to stay well under Convex's
  // per-document size limit.
  installedTemplates: defineTable({
    projectId: v.string(),
    templateId: v.string(),
    version: v.string(),
    origin: templateOriginV,
    // Where a Git-installed Template (origin "git") was downloaded from (#667).
    gitOrigin: v.optional(gitOriginV),
    // "sha256:<hex>" over the package files.
    digest: v.string(),
    // The validated manifest, so listings never need the files.
    manifest: v.any(),
    current: v.boolean(),
    // A newer version offered to the Project and not applied yet (#669): never
    // current, never resolved by default; applying it makes it current. At most
    // one per (project, template).
    staged: v.optional(v.boolean()),
    installedAt: v.number(),
    installedBy: v.optional(v.string()),
  })
    .index("by_project_template", ["projectId", "templateId"])
    .index("by_project_template_version", ["projectId", "templateId", "version"])
    .index("by_project_current_template", ["projectId", "current", "templateId"])
    .index("by_project_staged", ["projectId", "staged"])
    .index("by_project_template_staged", ["projectId", "templateId", "staged"]),
  // Self-host only (#654): the operator's URL for one MCP server of an
  // installed Template. Keyed by (project, template, server name), not by
  // version, so it survives a Template update while the server still exists.
  templateMcpUrlOverrides: defineTable({
    projectId: v.string(),
    templateId: v.string(),
    serverName: v.string(),
    url: v.string(),
  }).index("by_project_template", ["projectId", "templateId", "serverName"]),
  templateFiles: defineTable({
    installedTemplateId: v.id("installedTemplates"),
    path: v.string(),
    content: v.string(),
  }).index("by_installed_template", ["installedTemplateId"]),
  // Presentation images of an installed version (ADR-096): the bytes are in file storage, one blob per row.
  templateImages: defineTable({
    installedTemplateId: v.id("installedTemplates"),
    path: v.string(),
    storageId: v.id("_storage"),
    sha256: v.string(),
    // Who declares the file: "agent", "recipe:<missionType>/<recipeId>".
    owners: v.array(v.string()),
  }).index("by_installed_template", ["installedTemplateId"]),
  // Images uploaded for an installation that has not taken them yet.
  packageImageUploads: defineTable({
    projectId: v.string(),
    storageId: v.id("_storage"),
    sha256: v.string(),
    createdAt: v.number(),
  })
    .index("by_storage", ["storageId"])
    .index("by_created_at", ["createdAt"]),
  // One row per user identity (`tokenIdentifier`), written once when the onboarding ends (issue #404). No row: not started.
  userPreferences: defineTable({
    userId: v.string(),
    onboarding: v.object({
      outcome: v.union(v.literal("completed"), v.literal("skipped")),
      at: v.number(),
    }),
  })
    .index("by_user_id", ["userId"]),
  brandCores: defineTable({
    instanceId: v.string(),
    audience: v.optional(v.string()),
    tone: v.optional(v.string()),
    offer: v.optional(v.string()),
    positioning: v.optional(v.string()),
    editorialRules: v.optional(v.string()),
    constraints: v.optional(v.string()),
    avoid: v.optional(v.string()),
    notes: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index("by_instance", ["instanceId"]),
  missions: defineTable({
    ownerId: v.string(),
    instanceId: v.string(),
    templateId: v.string(),
    // The Template version the Mission was created with (#651): absent
    // when the Template was not installed at creation, and on Missions created
    // before pinning: those
    // follow the Project's current version. The review engine and external job
    // polling resolve the Template at this version.
    templateVersion: v.optional(v.string()),
    // The Recipe Snapshot (issue #137, ADR-083): what the Production Recipe
    // resolved to at creation, written once and never recomputed. The
    // dispatcher renders it for every Run of a creative Mission (ADR-091).
    // Absent on operational Missions and on Missions created before ADR-091.
    recipeSnapshot: v.optional(
      v.object({
        recipeId: v.id("productionRecipes"),
        recipeName: v.string(),
        version: v.number(),
        prompt: v.optional(v.string()),
        // Full copy of the Technical Recipe pinned at Mission creation.
        technicalRecipe: v.optional(technicalRecipeV),
        // Historical snapshot metadata, never written on a native production Mission.
        schemaVersion: v.optional(v.string()),
        instructions: v.string(),
        constraints: v.array(v.string()),
      }),
    ),
    // The Mission Brief: optional free text copied from the Schedule or typed in the Composer, rendered in its own
    // context section. Distinct from the payload; kept by every Run of the Mission.
    brief: v.optional(v.string()),
    type: v.string(),
    payload: v.any(),
    status: missionStatusV,
    // Cancellation-in-progress gate (issue #482): set true by
    // `missions_node.cancelMission` *before* it dispatches the gateway kill
    // command and awaits the (multi-second) runtime event, so a concurrent
    // `resumeMission`/`resumeMissionAfterRetryableFailure` landing during that
    // wait window is rejected instead of racing ahead of `runs.markCancelled`
    // and dispatching a superseded Run. Cleared once `runs.markCancelled`
    // finalizes the Mission to the terminal `cancelled` status.
    cancelling: v.optional(v.boolean()),
    number: v.optional(v.number()),
    name: v.optional(v.string()),
    summary: v.optional(v.string()),
    // The Source handed to the Mission's context (ADR-100): a Planned Content's, when its Mission type declares the
    // Source context. Also kept on the Missions of the retired Source production pipeline.
    sourceObservationId: v.optional(v.id("sources")),
    // The Planned Content this Mission produces (ADR-100); its `production` record points back here.
    plannedContentId: v.optional(v.id("plannedContents")),
    // The Strategic Cycle whose approved plan holds that Planned Content (ADR-108, issue #420): written once by
    // Production Start, never changed. Absent on a Mission started outside a cycle (Schedule, manual).
    strategicCycleId: v.optional(v.id("strategicCycles")),
    // Opt-in to auto-chaining "approve" then "publish" once the Run reaches
    // `needs_human_review`, skipping the manual review step (issue #328,
    // PRD #326). Only meaningful for Templates whose review contract supports
    // the full to_validate -> approved flow — see
    // `templateSupportsAutoPublish` in `@opengroow/agent-templates`. Settable
    // at creation and toggleable via `setAutoPublish` while status is
    // `todo`/`doing`; the actual auto-chaining trigger is issue #329.
    autoPublish: v.optional(v.boolean()),
    manualSkips: v.optional(v.array(v.object({ at: v.number(), reason: v.optional(v.string()) }))),
    lastResult: v.optional(runResultV),
    lastArtifact: v.optional(artifactV),
    // The Run that produced the current output (`lastArtifact`), written in the
    // same mutation as the artifact (ADR-084). A later Run that carries no
    // artifact (failed, blocked) leaves it alone. Absent on Missions that
    // predate it: no backfill, no "latest Run" fallback.
    lastResultRunId: v.optional(v.id("runs")),
    // Non-terminal value produced by an Intermediate External Job's
    // completion (ADR-026): `{ jobType, output }`. Replaced (never
    // accumulated) on each resumption; injected into the next Run's
    // context.md, distinct from the terminal lastResult/lastArtifact.
    lastIntermediateResult: v.optional(v.any()),
    // How many times a retryable External Job failure (`onFail: "resume_mission"`,
    // ADR-026 extension) has resumed this Mission. Incremented by
    // `resumeMissionAfterRetryableFailure`; caps the retry loop at
    // `MAX_RETRYABLE_JOB_FAILURES` (mission_dispatcher/external_job_polling.ts)
    // so an Agent that keeps repeating the same mistake (e.g. an over-length
    // Letter title) cannot loop forever.
    retryableFailureCount: v.optional(v.number()),
    // The most recent retryable External Job failure, surfaced to the Agent
    // via context.md (mission_context.ts) so it can see what went wrong and
    // correct its Manifest on the next Run. Distinct from `lastIntermediateResult`:
    // that field is ADR-026's non-terminal *success* value, this one is an error.
    lastRetryableFailure: v.optional(
      v.object({
        jobType: v.optional(v.string()),
        error: v.string(),
        details: v.optional(v.any()),
      }),
    ),
    errorMessage: v.optional(v.string()),
    // Read-only mirror of the article MCP's indexing outcome, snapshot at publication
    // (ADR-015). Distinct from errorMessage: an indexing failure is not a
    // mission failure.
    indexing: v.optional(indexingOutcomeV),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_owner_updated", ["ownerId", "updatedAt"])
    .index("by_instance_template", ["instanceId", "templateId"])
    .index("by_instance_template_version_status", ["instanceId", "templateId", "templateVersion", "status"])
    .index("by_status_updated", ["status", "updatedAt"])
    // Lets "the Agent's Missions, most recently updated first" (Agent Logs
    // page, #231) be an index-ordered `.order("desc").take(n)` scoped to the
    // Workspace's owning Agent, instead of `withIndex` + `.filter` + an
    // unbounded `.collect()` reduced in memory.
    .index("by_instance_template_owner_updated", ["instanceId", "templateId", "ownerId", "updatedAt"])
    // Scopes both `missions.listActiveByInstance` (per-status `.take(n)`) and
    // `missions.listDoneByInstance` (paginated "Done" kanban column) to an
    // index-ordered scan instead of an unbounded per-instance `.collect()`.
    .index("by_instance_status_updated", ["instanceId", "status", "updatedAt"])
    // The Missions of a Strategic Cycle, by status (ADR-108).
    .index("by_cycle_status", ["strategicCycleId", "status"]),
  projectCounters: defineTable({
    instanceId: v.string(),
    missionCount: v.number(),
  })
    .index("by_instance", ["instanceId"]),
  runs: defineTable(
    // A Run is attached to exactly one parent, a Mission or a generic Job, or is
    // Standalone (ADR-087: neither, with a `recipeGeneration` pin).
    // Each shape requires its own id and only admits `null` (never an id) for
    // the other one, so `run.missionId` / `run.jobId` stay indexable (an absent
    // field is undefined in the index). Convex has no "never" validator;
    // `v.null()` is the closest, and readers treat null like absent.
    v.union(
      v.object({
        missionId: v.id("missions"),
        sourceJobId: v.optional(v.null()),
        ...runSharedFields,
      }),
      v.object({
        // Generic Job execution parent (issue #595).
        jobId: v.id("jobs"),
        missionId: v.optional(v.null()),
        sourceJobId: v.optional(v.null()),
        ...runSharedFields,
      }),
      v.object({
        // Standalone Run (ADR-087): no Mission, no Job; the pin is the parent.
        recipeGeneration: v.object({
          // Transitional (ADR-088): removed once `stripRecipeGenerationFamily` has run everywhere.
          familyId: v.optional(v.id("creativeFamilies")),
          // The free idea and the Sources the generation reads, pinned only so the Run and its retries read the same input.
          idea: v.optional(v.string()),
          sourceIds: v.optional(v.array(v.id("sources"))),
          instructions: v.optional(v.string()),
          // ADR-104: the Starting Recipe at the version the generation starts from, carried unchanged by the retries.
          startingRecipe: startingRecipePinV,
          // 1 for the first try, +1 per retry after a refused result.
          tryCount: v.number(),
          // The first Run of the generation (itself for the first try): links the tries as one operation.
          generationId: v.optional(v.id("runs")),
          // What made the previous result invalid, handed to the next try.
          feedback: v.optional(v.string()),
        }),
        // The validated result, shown for review; its shape belongs to Recipe Generation.
        recipeProposal: v.optional(v.any()),
        // The Recipe created from the proposal (one proposal creates at most one Recipe).
        recipeId: v.optional(v.id("productionRecipes")),
        missionId: v.optional(v.null()),
        sourceJobId: v.optional(v.null()),
        ...runSharedFields,
      }),
      v.object({
        // Standalone Run (ADR-103): a Family Suggestion; the pin is the parent.
        familySuggestion: v.object({
          // The batch of unclassified Sources, resolved once at the start so every try reads the same Sources.
          sourceIds: v.array(v.id("sources")),
          // 1 for the first try, +1 per retry after a refused result.
          tryCount: v.number(),
          // The first Run of the suggestion (itself for the first try): links the tries as one operation.
          generationId: v.optional(v.id("runs")),
          // What made the previous result invalid, handed to the next try.
          feedback: v.optional(v.string()),
        }),
        // The validated Classification Proposal, shown for review (classification_proposal.ts).
        classificationProposal: v.optional(classificationProposalV),
        // Set once the proposal is consumed (applied or marked as reviewed).
        reviewedAt: v.optional(v.number()),
        missionId: v.optional(v.null()),
        sourceJobId: v.optional(v.null()),
        ...runSharedFields,
      }),
    ),
  )
    .index("by_mission", ["missionId"])
    .index("by_job", ["jobId"])
    // Finds the newest live (dispatching/running/awaiting_job) Run for a
    // Mission without collecting its full Run history (issue #482 review):
    // a Mission can accumulate many Runs over its lifetime (ADR-026 resumes,
    // retries), so `runs.findLiveRunForMission` does 3 bounded point lookups
    // (one per live status) via this index instead of an unbounded
    // `by_mission` collect.
    .index("by_mission_status_created", ["missionId", "status", "createdAt"])
    .index("by_status_created", ["status", "createdAt"])
    .index("by_instance_template_status", ["instanceId", "templateId", "status"])
    // Social Engagement agents may run in different OpenClaw instances while
    // targeting the same paired Android node. The dispatcher uses this index
    // for the template-level execution-device lock.
    .index("by_template_status_created", ["templateId", "status", "createdAt"])
    // Lets "the latest Run for this Agent" (Agent Logs page, #231) be a
    // single indexed `.order("desc").first()` instead of collecting every
    // Run for the Agent and reducing in memory.
    .index("by_instance_template_created", ["instanceId", "templateId", "createdAt"])
    // "The Agent's Runs completed after instant T" per terminal status
    // (completed/resumed/failed/cancelled): one bounded range scan per status.
    // Callers keep only Runs with a `missionId` (Runs of Missions).
    .index("by_instance_template_status_completed", ["instanceId", "templateId", "status", "completedAt"])
    .index("by_dispatch_command", ["dispatchCommandId"])
    // Standalone Runs of a Project for a Creative Family (Recipe Generation).
    .index("by_instance_family", ["instanceId", "recipeGeneration.familyId"])
    // The tries of one generation, and (tryCount 1) the latest generations of a Project.
    .index("by_generation", ["recipeGeneration.generationId"])
    .index("by_instance_try", ["instanceId", "recipeGeneration.tryCount"])
    // The tries of one Family Suggestion (ADR-103).
    .index("by_suggestion_generation", ["familySuggestion.generationId"])
    // The Instance's latest completed Family Suggestion: one bounded read per try number, newest completion first.
    .index("by_instance_suggestion_try_status_completed", ["instanceId", "familySuggestion.tryCount", "status", "completedAt"])
    // The Instance's latest completed Family Suggestion of each result kind (a real proposal or "no suggestion"), newest
    // completion first: one point read each, however many Runs completed after it (ADR-103).
    .index("by_instance_proposal_kind_status_completed", ["instanceId", "classificationProposal.kind", "status", "completedAt"])
    // The Trace list (#205): a Project's Runs, newest first, for any Agent and
    // status, without a per-Agent scan.
    .index("by_instance_created", ["instanceId", "createdAt"]),
  // A Strategic Review (ADR-085): immutable, attached to the Project. No update,
  // delete or purge function exists. Each row holds its own whole memory.
  strategicReviews: defineTable({
    ownerId: v.string(),
    instanceId: v.string(),
    runId: v.id("runs"),
    // The latest Review when the Run was dispatched (none for the first one).
    baseReviewId: v.optional(v.id("strategicReviews")),
    // Markdown.
    report: v.string(),
    consolidatedMemory: v.string(),
    references: v.object({
      // Kept for the Reviews written before ADR-088; a new Review references no family.
      familyIds: v.optional(v.array(v.id("creativeFamilies"))),
      recipeIds: v.array(v.id("productionRecipes")),
      publicationIds: v.array(v.id("publications")),
    }),
    memoryChanged: v.boolean(),
    // The Strategic Cycle whose preparation this Review ran for (ADR-108); absent for a standalone Review.
    strategicCycleId: v.optional(v.id("strategicCycles")),
    // The cycles its Cycle Report gave it, with the digest of their data (ADR-108): what a later Run compares to know
    // which cycles changed since. Findings are its conclusions per evaluated cycle; there is no evaluation entity.
    cycleInputs: v.array(cycleInputV),
    cycleFindings: v.array(cycleFindingV),
    createdAt: v.number(),
  })
    // "Latest Review of a Project" and the history, newest first.
    .index("by_instance_created", ["instanceId", "createdAt"])
    // Idempotency: the Review already persisted for a Run (no uniqueness constraint in Convex).
    .index("by_instance_run", ["instanceId", "runId"]),
  // A Strategic Cycle (ADR-108): the Project's unit of strategic execution, persisted from the start of its
  // preparation. At most one `active` and one next iteration (`preparing` or `scheduled`) per Project. Its boundaries
  // are local midnights of its snapshot's timezone, stored as UTC instants, fixed at approval.
  strategicCycles: defineTable({
    ownerId: v.string(),
    instanceId: v.string(),
    // Per Project, from 1: "Cycle #4".
    number: v.number(),
    status: v.union(v.literal("preparing"), v.literal("scheduled"), v.literal("active"), v.literal("closed"), v.literal("cancelled")),
    // The Configuration snapshot taken when the preparation started.
    configuration: v.object({
      cycleDurationDays: v.number(),
      observationDays: v.number(),
      productionTargets: v.array(v.object({ contentType: v.string(), quantity: v.number(), publishTargets: v.array(v.string()) })),
      timezone: v.string(),
    }),
    createdAt: v.number(),
    approvedAt: v.optional(v.number()),
    startedAt: v.optional(v.number()),
    expectedEndAt: v.optional(v.number()),
    endedAt: v.optional(v.number()),
    // The Strategic Review of its preparation (issue #417): `skipped` when no active Review is chosen. A failed one
    // stops the automatic planning until "Retry review" (counted in `retries`) or "Plan without review".
    review: v.optional(v.object({
      status: v.union(v.literal("running"), v.literal("succeeded"), v.literal("failed"), v.literal("skipped")),
      error: v.optional(v.string()),
      retries: v.optional(v.number()),
    })),
    // Set when the user chose "Plan without review" after the Review failed.
    plannedWithoutReviewAt: v.optional(v.number()),
    // When the preparation of the next cycle starts by itself (J−2 local of its end); cleared once it started, by
    // itself or by hand, so it happens once.
    renewalAt: v.optional(v.number()),
    // Cancellation (issue #422): when the user interrupted the cycle, and the optional note they left, given to the
    // next Content Planning Run with the cancelled plan. Cancelled cycles are never reopened.
    cancelledAt: v.optional(v.number()),
    cancelNote: v.optional(v.string()),
    // Technical evaluation metadata (ADR-109); findings stay in the immutable Strategic Reviews, never duplicated.
    // Append-only, never purged: one element per successful evaluation, the last being the latest.
    evaluations: v.optional(v.array(v.object({ reviewId: v.id("strategicReviews"), digest: v.string(), asOf: v.number() }))),
    // From this instant the cycle changed and may deserve an evaluation; only ever goes up, cleared once evaluated.
    evaluationDueAt: v.optional(v.number()),
    // 0: never evaluated, 1: evaluated at least once. Set with `evaluationDueAt`, so first evaluations are read first.
    evaluationRound: v.optional(v.number()),
  })
    .index("by_instance_number", ["instanceId", "number"])
    // The cycles to evaluate: marked ones whose due has come, first evaluations (round 0) before re-evaluations.
    .index("by_instance_round_due", ["instanceId", "evaluationRound", "evaluationDueAt"])
    .index("by_instance_status", ["instanceId", "status"])
    // The safety net of closure: active cycles whose end has passed.
    .index("by_status_expectedEndAt", ["status", "expectedEndAt"])
    // The safety net of renewal: active cycles whose next preparation is due.
    .index("by_status_renewalAt", ["status", "renewalAt"])
    // The safety net of activation: scheduled cycles whose start has come (the active one before them was cancelled).
    .index("by_status_startedAt", ["status", "startedAt"]),
  // A Content Plan (ADR-086, ADR-108): proposed by a Content Planning Run for one Strategic Cycle, reviewed as a whole.
  contentPlans: defineTable({
    ownerId: v.string(),
    instanceId: v.string(),
    runId: v.id("runs"),
    // The cycle whose preparation produced it.
    strategicCycleId: v.id("strategicCycles"),
    // Markdown.
    rationale: v.string(),
    // The plan's strategy (issue #419): what it decides, each carried out by Planned Contents but `drop`.
    decisions: v.array(strategicDecisionV),
    // `superseded`: replaced by Regenerate (issue #418). A rejected or superseded draft never starts production.
    // `cancelled`: its cycle was cancelled after approval (issue #422); the plan is then context only.
    // `checking`: a draft not shown yet, its contents under Feasibility Check (ADR-111).
    status: v.union(v.literal("checking"), v.literal("draft"), v.literal("approved"), v.literal("rejected"), v.literal("superseded"), v.literal("cancelled")),
    createdAt: v.number(),
    approvedAt: v.optional(v.number()),
    cancelledAt: v.optional(v.number()),
    rejectedAt: v.optional(v.number()),
    supersededAt: v.optional(v.number()),
    // The optional User note left when the draft was rejected or regenerated: given to the next Content Planning Run
    // of the same preparation, never to the Strategic Memory by itself (ADR-108, issue #418).
    userNote: v.optional(v.string()),
    // The one replacement round of the refused contents (ADR-111): `requested` while its Run is awaited, then `over`.
    // `unanswered` counts the refused contents no replacement has taken the place of.
    replacement: v.optional(v.object({ status: v.union(v.literal("requested"), v.literal("over")), unanswered: v.number() })),
  })
    // Idempotency: the plan already persisted for a Run (no uniqueness constraint in Convex).
    .index("by_instance_run", ["instanceId", "runId"])
    // "Does the Project have a draft?"
    .index("by_instance_status", ["instanceId", "status"])
    // The draft or the approved plan of a cycle.
    .index("by_cycle_status", ["strategicCycleId", "status"]),
  // One content of a Content Plan; `approved` ones form the Editorial Calendar.
  plannedContents: defineTable({
    ownerId: v.string(),
    instanceId: v.string(),
    planId: v.id("contentPlans"),
    // The Content Type (`publish.kind` of the manifest), kept so it survives the uninstall of an Agent.
    contentType: v.string(),
    missionType: v.string(),
    recipeId: v.id("productionRecipes"),
    sourceId: v.optional(v.id("sources")),
    publishTargets: v.array(v.string()),
    title: v.string(),
    brief: v.string(),
    // The day of its cycle (1..duration) and the local time (`HH:MM`), chosen by the planning Agent and editable until
    // approval (ADR-108). Never a date: the cycle's start is only known at approval.
    cycleDay: v.number(),
    plannedTime: v.string(),
    // The planned publication time, resolved from the cycle day and time at approval and immutable: a later change
    // of timezone moves nothing (ADR-100, ADR-108).
    publishAt: v.optional(v.number()),
    // The id of the plan's decision this content carries out (issue #419).
    decisionId: v.string(),
    rationale: v.string(),
    status: v.union(v.literal("proposed"), v.literal("approved"), v.literal("rejected"), v.literal("cancelled")),
    createdAt: v.number(),
    cancelledAt: v.optional(v.number()),
    feasibility: v.optional(feasibilityV),
    // The last accepted version of a content whose edited title or Brief is being checked, restored if refused.
    previous: v.optional(v.object({ title: v.string(), brief: v.string(), feasibility: v.optional(feasibilityV) })),
    // Why the last edit of the title or Brief was refused and undone (ADR-111).
    editRefusal: v.optional(v.string()),
    // Production Start (ADR-100). A content with a record has started: it cannot be cancelled and outlives its Recipe.
    production: v.optional(productionRecordV),
    startError: v.optional(startErrorV),
  })
    // The contents of a plan.
    .index("by_plan", ["planId"])
    // The calendar and Production Start: `approved` contents by planned publication time.
    .index("by_instance_status_publishAt", ["instanceId", "status", "publishAt"])
    // The contents still to be produced with a Recipe, before deleting it.
    .index("by_recipe_status_publishAt", ["recipeId", "status", "publishAt"]),
  // The Marketing Loop of a Project, one record each (ADR-097).
  marketingLoops: defineTable({
    instanceId: v.string(),
    // The Job that performs each single type; an id may outlive its Job (Agent deletion).
    chosenJobs: v.object({
      strategic_review: v.optional(v.id("jobs")),
      content_planning: v.optional(v.id("jobs")),
      source_enrichment: v.optional(v.id("jobs")),
      source_scoring: v.optional(v.id("jobs")),
    }),
    // The strategic configuration (ADR-108, issue #414); absent: the defaults of `strategicConfigurationOf`.
    strategicConfiguration: v.optional(v.object({
      cycleDurationDays: v.number(),
      observationDays: v.number(),
      productionTargets: v.array(v.object({ contentType: v.string(), quantity: v.number(), publishTargets: v.array(v.string()) })),
    })),
    // The duplicate Jobs the upgrade paused, which the page reports.
    migrationPausedJobIds: v.optional(v.array(v.id("jobs"))),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_instance", ["instanceId"]),
  jobs: defineTable({
    ownerId: v.string(),
    instanceId: v.string(),
    templateId: v.string(),
    type: jobTypeV,
    state: jobStateV,
    config: v.any(),
    runtime: v.any(),
    unit: scheduleUnitV,
    dayOfWeek: v.optional(v.number()),
    dayOfMonth: v.optional(v.number()),
    hour: v.number(),
    minute: v.number(),
    timezone: v.string(),
    nextRunAt: v.number(),
    lastRunAt: v.optional(v.number()),
    lastOutcome: v.optional(jobOutcomeV),
    lastSummary: v.optional(v.string()),
    lastError: v.optional(v.string()),
    latestRunId: v.optional(v.id("runs")),
    // A top-level indexed claim lets Run Now bypass an arbitrarily large
    // backlog of scheduled rows. The typed runtime still records the
    // type-specific restore/coordination details.
    runNowAt: v.optional(v.number()),
    // A Stop is in flight (jobs_node.cancelRun): no pending Run of this job is dispatched until it settles.
    cancelling: v.optional(v.boolean()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_instance_type_template", ["instanceId", "type", "templateId"])
    .index("by_instance_template", ["instanceId", "templateId"])
    .index("by_instance_owner", ["instanceId", "ownerId"])
    .index("by_type_state_nextRun", ["type", "state", "nextRunAt"])
    .index("by_type_runNowAt", ["type", "runNowAt"])
    .index("by_state_nextRun", ["state", "nextRunAt"])
    .index("by_runNowAt", ["runNowAt"]),
  schedules: defineTable({
    ownerId: v.string(),
    instanceId: v.string(),
    templateId: v.string(),
    type: v.string(),
    payload: v.any(),
    // The Mission Brief copied to every Mission this Schedule creates.
    brief: v.optional(v.string()),
    // The Production Recipe a creative Schedule produces with (ADR-091). Absent for an operational Mission type, and
    // while the recipe is unavailable (see `pausedReason`).
    recipeId: v.optional(v.id("productionRecipes")),
    // A Recipe became unavailable, or a historical migration or catalogue withdrawal paused the Schedule.
    pausedReason: v.optional(v.union(v.literal(RECIPE_UNAVAILABLE), v.literal(RECIPE_INCOMPATIBLE), v.literal(RECIPE_WITHDRAWN), v.literal(MIGRATED_TO_GENERIC_VIDEO), v.literal(LEGACY_VIDEO_MIGRATION_REASON))),
    // What the reason is about: the refused fields of an incompatible recipe.
    pausedDetail: v.optional(v.string()),
    // Default `autoPublish` propagated to every Mission this Schedule creates
    // (issue #330, PRD #326). Same capability restriction as a manually
    // created Mission — see `templateSupportsAutoPublish` in
    // `@opengroow/agent-templates` — enforced only in the dashboard form; the
    // tick simply copies this value onto `missions.autoPublish` verbatim.
    autoPublish: v.optional(v.boolean()),
    // Structured recurrence.
    unit: scheduleUnitV,
    dayOfWeek: v.optional(v.number()), // 0–6, weekly
    dayOfMonth: v.optional(v.number()), // 1–31, monthly
    hour: v.number(), // 0–23
    minute: v.number(), // 0–59
    timezone: v.string(), // IANA, captured from the browser at creation
    status: scheduleStatusV,
    nextRunAt: v.number(), // ms UTC, pre-computed next due slot
    lastRunAt: v.optional(v.number()),
    lastError: v.optional(v.string()),
    lastMissionId: v.optional(v.id("missions")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_instance_template", ["instanceId", "templateId"])
    .index("by_status_nextRun", ["status", "nextRunAt"])
    .index("by_recipe", ["recipeId"]),
  connectTickets: defineTable({
    ticketId: v.string(),
    instanceId: v.string(),
    gatewayToken: v.string(),
    openclawName: v.optional(v.string()),
    ipv4: v.optional(v.string()),
    serverId: v.optional(v.number()),
    createdAt: v.number(),
    expiresAt: v.number()
  })
    .index("by_ticket_id", ["ticketId"])
    .index("by_expires_at", ["expiresAt"])
    .index("by_instance_id", ["instanceId", "createdAt"]),
  connectedDevices: defineTable({
    instanceId: v.string(),
    displayName: v.string(),
    connectedAt: v.number(),
    caps: v.array(v.string()),
  })
    .index("by_instance_id", ["instanceId"])
    .index("by_instance_id_and_display_name", ["instanceId", "displayName"]),
  // Append-only decision log for Run reconciliation (issue #237): one row per
  // tick where `decideReconciliation`/`decideExternalJobPoll` applied a
  // decision to a Run, in the order it was applied. A separate table (rather
  // than a `decisions[]` array on `runs`) because this is an unbounded,
  // ever-growing list per Run — the same reasoning that keeps `events` its
  // own table instead of living on `instances`/`commands`. Consecutive `wait`
  // decisions are collapsed to one row (see `mission_dispatcher.recordReconcileDecision`)
  // so a Run parked for a long time doesn't flood the log with no new
  // information.
  runReconcileEvents: defineTable({
    runId: v.id("runs"),
    missionId: v.optional(v.id("missions")),
    decision: reconcileDecisionLogV,
    createdAt: v.number(),
  }).index("by_run_created", ["runId", "createdAt"]),
  // A named, reusable creative pattern for an Instance (issue #486), curated
  // by the user (ADR-082).
  // `sources.creativeFamilyId` is the only link to its Sources.
  creativeFamilies: defineTable({
    instanceId: v.string(),
    slug: v.string(),
    name: v.string(),
    description: v.string(),
    // Absent means active (families written before the Creative Library).
    status: v.optional(v.union(v.literal("active"), v.literal("archived"))),
    // Set on a family emptied by a merge: where its Sources went.
    mergedIntoId: v.optional(v.id("creativeFamilies")),
  })
    // Lists an Instance's families for the Creative Library (`creative_families.list`).
    .index("by_instance", ["instanceId"])
    // Matches (or confirms the absence of) a proposed slug for an Instance —
    // fully index-served lookup, no `.filter()`.
    .index("by_instance_slug", ["instanceId", "slug"]),
  // A Production Recipe (issue #137, ADR-088): a reusable creative method,
  // written for one Mission type of one Template. Identity only; its
  // content lives in `productionRecipeVersions`.
  productionRecipes: defineTable({
    instanceId: v.string(),
    templateId: v.string(),
    missionType: v.string(),
    name: v.string(),
    description: v.string(),
    // Bundled Recipe (ADR-091): the manifest id of the recipe a Template ships. Absent means a Custom Recipe. A
    // Bundled Recipe's identity is (Project, Template, Mission type, bundledId); both fields are cleared when a new
    // Template version no longer ships it, which turns it into a Custom Recipe.
    bundledId: v.optional(v.string()),
    // Storage compatibility until retireRecipeCatalogue has run on every deployment.
    provided: v.optional(v.object({ server: v.string(), id: v.string() })),
    withdrawnAt: v.optional(v.number()),
    isDefault: v.optional(v.boolean()),
  })
    // The Create Mission picker: a Project's recipes for one Mission type of one Template.
    .index("by_instance_target", ["instanceId", "templateId", "missionType"]),

  // A Bundled Recipe the user deleted (ADR-105): provisioning never creates it again in this Project. Goes only with
  // the Project.
  deletedBundledRecipes: defineTable({
    instanceId: v.string(),
    templateId: v.string(),
    missionType: v.string(),
    bundledId: v.string(),
  }).index("by_instance_template_type_bundled", ["instanceId", "templateId", "missionType", "bundledId"]),
  // A Recipe Version: append-only, never patched. An edit inserts the next one.
  productionRecipeVersions: defineTable({
    instanceId: v.string(),
    recipeId: v.id("productionRecipes"),
    version: v.number(),
    prompt: v.optional(v.string()),
    // Native tool arguments and generate markers for this immutable version.
    technicalRecipe: v.optional(technicalRecipeV),
    // Transitional storage for retireRecipeVersionTag.
    schemaVersion: v.optional(v.string()),
    instructions: v.string(),
    constraints: v.array(v.string()),
    createdAt: v.number(),
  })
    .index("by_recipe_version", ["recipeId", "version"]),
  // Storage compatibility until clearRetiredRecipeSchemaCache has drained each deployment.
  recipeSchemaCache: defineTable({
    instanceId: v.string(),
    templateId: v.string(),
    server: v.string(),
    schemaVersion: v.string(),
    revision: v.optional(v.string()),
    schema: v.any(),
    fetchedAt: v.number(),
  }).index("by_target", ["instanceId", "templateId", "server"]),
  // The tools a Template's production server exposes, read with the standard `tools/list` at install (ADR-094, #273).
  // One row per (Project, Template, server, tool). Schemas are JSON strings (canonical, sorted keys): Convex refuses a
  // stored field name starting with `$`, which `$ref` / `$defs` / `$schema` do. `native*` is what the server said;
  // `effective*` is what OpenGroow validates against (the native one until a Schema Override replaces it, #274), with
  // its origin. A fingerprint is the sha256 of the effective input and output. No credential or header is ever stored.
  mcpToolSchemas: defineTable({
    instanceId: v.string(),
    templateId: v.string(),
    server: v.string(),
    tool: v.string(),
    description: v.optional(v.string()),
    executionJson: v.optional(v.string()),
    nativeInputSchemaJson: v.string(),
    nativeOutputSchemaJson: v.optional(v.string()),
    effectiveInputSchemaJson: v.string(),
    effectiveOutputSchemaJson: v.optional(v.string()),
    inputOrigin: v.union(v.literal("native"), v.literal("override")),
    outputOrigin: v.optional(v.union(v.literal("native"), v.literal("override"))),
    fingerprint: v.string(),
    nativeFingerprint: v.string(),
    fetchedAt: v.number(),
  })
    .index("by_tool", ["instanceId", "templateId", "server", "tool"])
    .index("by_server", ["instanceId", "templateId", "server"]),
  // Where the discovery of a production server stands, per Agent (instance + Template) and server (ADR-094, #268): why the
  // cache above may hold nothing (credentials needed or refused, server down, bad answer, missing tool) and whether the
  // production capability is usable (`ready` only). `declarationDigest` is the hash of what discovery depends on, so an
  // unchanged declaration is not discovered again. Never holds a credential.
  mcpDiscoveryStates: defineTable({
    instanceId: v.string(),
    templateId: v.string(),
    server: v.string(),
    state: v.union(
      v.literal("discovery_pending"),
      v.literal("credentials_required"),
      v.literal("credentials_rejected"),
      v.literal("unreachable"),
      v.literal("invalid_answer"),
      v.literal("tool_missing"),
      v.literal("ready"),
    ),
    message: v.optional(v.string()),
    retryable: v.optional(v.boolean()),
    // The last transient failure of a refresh that left a `ready` state (and its cache) as it was.
    lastError: v.optional(v.string()),
    declarationDigest: v.string(),
    checkedAt: v.number(),
  }).index("by_server", ["instanceId", "templateId", "server"]),
  // One row each time the effective fingerprint of a cached tool changes, first discovery included (#275): the new
  // fingerprint beside the one it replaced, so a later step can tell which contract a Recipe or a production saw.
  mcpToolSchemaHistory: defineTable({
    instanceId: v.string(),
    templateId: v.string(),
    server: v.string(),
    tool: v.string(),
    fingerprint: v.string(),
    previousFingerprint: v.optional(v.string()),
    recordedAt: v.number(),
  }).index("by_tool", ["instanceId", "templateId", "server", "tool"]),
  // Sources (issue #529, ADR-051): the generic, append-only successor of
  // Observations, ingested by Convex from a SourceJob Run's result file.
  // `label` and `family` are copied from the Template's declaration, never
  // from the writing Agent.
  // `marketing` and `status` are derived from the single zod definition in
  // `source_schema.ts`; `analysis` is validated against the Template's
  // declared JSON Schema before insertion.
  sources: defineTable({
    instanceId: v.string(),
    // Only known at write time (from the signing key's registry entry).
    ownerId: v.string(),
    templateId: v.string(),
    // The `type` of the Template's `sources[]` declaration this row was written
    // against — not a foreign key into this table.
    sourceId: v.string(),
    label: v.string(),
    family: v.string(),
    status: sourceStatusV,
    origin: v.string(),
    capturedAt: v.number(),
    createdAt: v.number(),
    marketing: sourceMarketingV,
    // The marketing fields the user corrected (ADR-101): edited in place, and left out of every later Enrichment.
    correctedMarketingFields: v.optional(v.array(v.string())),
    // Optional verbatim capture, <= 64 KB (enforced at the route).
    raw: v.optional(v.string()),
    analysis: v.any(),
    // Source Performance (ADR-102): derived from `analysis` by `sourcePerformanceOf` whenever `analysis` is written,
    // never by an Agent. Absent only on rows written before it existed, until `backfillSourcePerformance` has run.
    performance: v.optional(sourcePerformanceV),
    // Legacy values accepted until migrations:runAll has cleared them on every deployment (ADR-101).
    scoring: v.optional(v.record(v.string(), v.number())),
    // Migration-only claim from the retired score Mission path.
    scoreMissionId: v.optional(v.id("missions")),
    // Single `runId` for two uses: provenance of a new Source (set server side
    // by the SourceJob ingestion from the Run that produced it, absent on a
    // Source inserted by other means) and the inherited Run reference of a
    // Source migrated from an Observation (issue #535). `sourceJobId` is
    // specific to the SourceJob path.
    runId: v.optional(v.id("runs")),
    // Provenance: the generic Job that ingested this Source.
    sourceJobId: v.optional(v.id("jobs")),
    // Submitted by a user through Add source (ADR-095).
    manualIntake: v.optional(v.boolean()),
    // Why the Source is `failed` or `unavailable`.
    ingestionError: v.optional(v.string()),
    // When the Source became `ready`, and when its analysis gave up (`failed`). Absent on rows that did either before
    // these were recorded: no date is invented for them.
    analyzedAt: v.optional(v.number()),
    analysisFailedAt: v.optional(v.number()),
    // The failed attempts of the Enrichment Agent on this publication so far.
    enrichment: v.optional(v.object({ attempts: v.number(), lastError: v.string() })),
    // Set by `sources.retry`: the Source joins the next SourceJob batch
    // regardless of the cursor; cleared when that batch succeeds.
    retryRequested: v.optional(v.boolean()),
    // ─── Legacy Observation columns (issue #535) ─────────────────────────
    // Fields retained for rows migrated from the former `observations` table (ADR-051).
    //
    // The id of the (since removed) `observations` row this Source was
    // migrated from. Kept only so existing rows keep validating; nothing reads it.
    legacyObservationId: v.optional(v.string()),
    missionId: v.optional(v.id("missions")),
    // READ-ONLY legacy column, distinct from `raw` above: `rawData` is the
    // complete session report.json of a migrated Observation (inherited, kept
    // as-is); `raw` is the verbatim capture of a new Source ingested
    // from a SourceJob Run's result.
    rawData: v.optional(v.string()),
    enrichedAt: v.optional(v.number()),
    enrichmentAnalyzer: v.optional(v.string()),
    creativeFamilyId: v.optional(v.id("creativeFamilies")),
    // When a Classification Proposal holding this Source was applied or marked as reviewed (ADR-103). Absent: never
    // reviewed, so the next Family Suggestion takes it first.
    lastClassificationReviewedAt: v.optional(v.number()),
    // `undefined` is "not excluded" (absent means not excluded).
    excluded: v.optional(v.boolean()),
    selectedAt: v.optional(v.number()),
    producedAt: v.optional(v.number()),
    publishedAt: v.optional(v.number()),
    productionMissionId: v.optional(v.id("missions")),
    // Transitional (ADR-089): Source routing is gone and nothing reads or writes the fields below
    // (`selectedAt`, `producedAt`, `publishedAt`, `productionMissionId`, `routing`, `routeTo`); `dropSourceProduction`
    // clears them and they leave the schema once it has run.
    routing: v.optional(v.any()),
    routeTo: v.optional(v.object({ templateId: v.string(), missionType: v.string() })),
    // The page's `og:image`, copied into storage (the CDN URLs expire). Set by
    // `source_thumbnails`; `thumbnailTriedAt` records that a fetch was attempted.
    thumbnailStorageId: v.optional(v.id("_storage")),
    thumbnailTriedAt: v.optional(v.number()),
    // What identifies the post `origin` points at (`source_origin.ts`): a post
    // already ingested for the same Agent is not ingested again. Rows written
    // before it existed have none and are not matched.
    originKey: v.optional(v.string()),
    // Migration-only technical delegation pointer, cleared by #601.
    delegateMissionId: v.optional(v.id("missions")),
    // Ownership (and, for the family filter, the family) is folded into the
    // indexes rather than a post-read `.filter()` (`_generated/ai/guidelines.md`,
    // "Query guidelines"), so a paginated page holds only the caller's rows.
  })
    // The Sources page lists the most recently added first: a Source ingested
    // late (a backlog drained after an outage) still shows at the top.
    .index("by_instance_owner_createdAt", ["instanceId", "ownerId", "createdAt"])
    // Family-filtered list, and the distinct-family walk of `listFamilies`.
    .index("by_instance_owner_family_createdAt", ["instanceId", "ownerId", "family", "createdAt"])
    // A Creative Family's Sources, and (family left undefined) the unclassified
    // ones, newest first.
    .index("by_instance_owner_creativeFamily_createdAt", [
      "instanceId",
      "ownerId",
      "creativeFamilyId",
      "createdAt",
    ])
    // The default batch of a Family Suggestion (ADR-103): the unclassified Sources never reviewed, newest first, then
    // the ones reviewed longest ago.
    .index("by_instance_owner_creativeFamily_reviewed_createdAt", [
      "instanceId",
      "ownerId",
      "creativeFamilyId",
      "lastClassificationReviewedAt",
      "createdAt",
    ])
    .index("by_instanceId_ownerId_sourceId", ["instanceId", "ownerId", "sourceId"])
    .index("by_instanceId_ownerId_templateId", ["instanceId", "ownerId", "templateId"])
    // The four performance sorts of the Sources page, descending (ADR-102); a Source without the value sorts last.
    .index("by_instanceId_ownerId_performance_views", ["instanceId", "ownerId", "performance.views"])
    .index("by_instanceId_ownerId_performance_engagementRate", ["instanceId", "ownerId", "performance.engagementRate"])
    .index("by_instanceId_ownerId_performance_shareRate", ["instanceId", "ownerId", "performance.shareRate"])
    .index("by_instanceId_ownerId_performance_saveRate", ["instanceId", "ownerId", "performance.saveRate"])
    // The summary search of the Sources and Creative Family pages, with the filters of `source_exploration.ts` (ADR-102).
    .searchIndex("search_marketing_summary", {
      searchField: "marketing.summary",
      filterFields: ["instanceId", "ownerId", "status", "sourceId", "templateId", "creativeFamilyId"],
    })
    .index("by_instance_template_retry", ["instanceId", "templateId", "retryRequested"])
    // A Source already written from the same report entry (same post, same
    // capture): a batch re-read after a failed execution does not add it again.
    .index("by_instance_template_origin_capturedAt", ["instanceId", "templateId", "origin", "capturedAt"])
    // The Sources of an Agent still waiting on their enrichment (`processing`).
    .index("by_instance_template_status_type", ["instanceId", "templateId", "status", "sourceId"])
    // Source outcome windows for the Marketing Loop (ADR-097).
    .index("by_instance_status_analyzedAt", ["instanceId", "status", "analyzedAt"])
    .index("by_instance_status_analysisFailedAt", ["instanceId", "status", "analysisFailedAt"])
    .index("by_instance_status_capturedAt", ["instanceId", "status", "capturedAt"])
    // The next publication of a type the Enrichment Agent takes: fewest attempts, then oldest.
    .index("by_instance_status_type_attempts", ["instanceId", "status", "sourceId", "enrichment.attempts", "capturedAt"])
    // The ingestion's "is this post already here" lookup.
    .index("by_instance_template_originKey", ["instanceId", "templateId", "originKey"])
    .index("by_instance_originKey", ["instanceId", "originKey"]),
});
