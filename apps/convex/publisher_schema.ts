import { defineTable } from "convex/server";
import { v, type Infer } from "convex/values";

/** The one status vocabulary of a Publication, shared by the table, the adapter
 * (`PostStatus`) and the review projection. */
export const publicationStatusV = v.union(
  v.literal("pending"),
  // About to POST /posts (set just before the call); `uncertain` = the POST may
  // have reached the service without us knowing (see ADR-069, retry amendment).
  v.literal("submitting"),
  v.literal("uncertain"),
  v.literal("scheduled"),
  v.literal("published"),
  v.literal("failed"),
  // Never sent: its Mission was stopped with a cancelled Strategic Cycle (ADR-108). A post already scheduled at a
  // Publisher is not cancelled: it is the user's to delete there.
  v.literal("cancelled"),
);
export type PublicationStatus = Infer<typeof publicationStatusV>;

/** The `publish.onPublished` call of a Publication: `service` is the notified MCP server. */
export const publicationNotificationV = v.object({
  status: v.union(v.literal("sending"), v.literal("sent"), v.literal("failed")),
  service: v.string(),
  error: v.optional(v.string()),
  updatedAt: v.number(),
});
export type PublicationNotification = Infer<typeof publicationNotificationV>;

/** References and destination used by one send, retained for reconciliation (ADR-074). */
export const publicationAttemptContextV = v.object({
  adapter: v.string(),
  url: v.string(),
  channelId: v.string(),
  channelService: v.optional(v.string()),
  settings: v.optional(v.record(v.string(), v.any())),
  publishable: v.record(v.string(), v.any()),
});

// Publisher tables (ADR-069), kept apart from schema.ts so publishing slices
// stay localized. Several Publishers per Project, at most one per adapter (ADR-075).
export const publisherTables = {
  publishers: defineTable({
    instanceId: v.string(),
    /** Id of a registered Publisher plugin (the installed Publisher package, ADR-072). */
    adapter: v.string(),
    url: v.string(),
    // Never returned to the dashboard in clear: queries expose `hasApiKey` only.
    apiKey: v.optional(v.string()),
    // The channels of the Publisher. `target` is the generated key of an entry
    // (a Publish target); a legacy entry without `channelId` is unmapped.
    targets: v.array(
      v.object({
        target: v.string(),
        channelId: v.optional(v.string()),
        channelName: v.optional(v.string()),
        channelService: v.optional(v.string()),
        channelProfile: v.optional(v.string()),
        // The Analytics Adapters measuring this channel (ADR-078, ADR-079): the first is the default shown,
        // an empty list is an unlink, absent the Publisher's own adapter when it brings one.
        analyticsAdapter: v.optional(v.array(v.string())),
        settings: v.optional(v.record(v.string(), v.any())),
      }),
    ),
    updatedAt: v.number(),
  })
    .index("by_instance", ["instanceId"])
    .index("by_instance_and_adapter", ["instanceId", "adapter"]),

  // One row per (Mission, Publish target) (ADR-069). Later slices extend it
  // without a migration: multi-target (#18) adds rows, `scheduledAt` and
  // polling (#19) use the same fields, retry (#20) reuses a `failed` row.
  publications: defineTable({
    missionId: v.id("missions"),
    instanceId: v.string(),
    target: v.string(),
    status: publicationStatusV,
    // The post at the external service (its id, and its URL when it has one).
    externalId: v.optional(v.string()),
    // Normalized (`normalizePostUrl`), so a match by URL compares like with like (ADR-078).
    externalUrl: v.optional(v.string()),
    // Which post of this Publication is current: 0/absent at first, +1 each time a retry
    // creates a different post (new `externalId`). A measuring series is per (Publication, postSeries).
    postSeries: v.optional(v.number()),
    scheduledAt: v.optional(v.number()),
    // When it went out (issue #423): set once, the first time it is `published`; a scheduled post went out at its date.
    publishedAt: v.optional(v.number()),
    error: v.optional(v.string()),
    // Media already uploaded to the service (by source URL), reused by a retry.
    media: v.optional(v.array(v.object({ url: v.string(), id: v.string(), path: v.string() }))),
    // The window of the last POST /posts attempt: when it started and the date it asked for.
    attemptStartedAt: v.optional(v.number()),
    attemptDate: v.optional(v.number()),
    attemptContext: v.optional(publicationAttemptContextV),
    // The `publish.onPublished` call made once this Publication was published
    // (ADR-074, #62): its presence is what prevents a second call on a replay.
    // Never blocking: `failed` is a warning, the Publication stays published.
    notification: v.optional(publicationNotificationV),
    // The Run that produced the output approved and published (ADR-084): copied
    // from the Mission's `lastResultRunId` on creation, replaced on a retry only
    // when the output sent changed. Absent on Publications that predate it.
    runId: v.optional(v.id("runs")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_mission", ["missionId"])
    .index("by_mission_target", ["missionId", "target"])
    .index("by_status", ["status"])
    .index("by_instance_and_status", ["instanceId", "status"]),
};
