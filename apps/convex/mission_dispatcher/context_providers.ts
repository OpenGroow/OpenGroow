/**
 * Declarative context providers (issue #429).
 *
 * A generic, pure mechanism letting an Agent Template opt into extra
 * `context.md` sections via `manifest.contextProviders: string[]`.
 * Each provider name maps to a registered renderer that takes plain data
 * and returns a markdown section string (or null if nothing to render).
 *
 * The dispatcher calls `appendContextProviders` after `buildMissionContext`
 * — these providers live alongside it, not inside it, because (unlike
 * Brand Core) they are not meaningful to every Template.
 */

import { SOCIAL_ENGAGEMENT_PLATFORMS, singleLine, type ContextProviderName } from "@opengroow/agent-templates";
import { renderEarlierDecisions, type EarlierPlanInfo } from "./strategic_decisions_context.js";

// ─── Active agents provider ─────────────────────────────────────────────────

export type ActiveAgentInfo = {
  templateId: string;
  name: string;
  templateName: string;
  description: string;
  capabilities: string[];
};

/**
 * Pure, dependency-free renderer for the active-agents context provider.
 *
 * Takes the list of active Agents on the Instance (name, Template,
 * capabilities) and renders them as a markdown section. Returns `null`
 * when the list is empty.
 */
export function renderActiveAgentsSection(agents: ActiveAgentInfo[]): string | null {
  if (agents.length === 0) return null;

  const sorted = [...agents].sort((a, b) => a.name.localeCompare(b.name));

  const lines = ["# Active Agents", ""];

  for (const a of sorted) {
    const caps = a.capabilities.length > 0 ? a.capabilities.join(", ") : "none";
    lines.push(`- **${a.name}** (${a.templateName}) [templateId: ${a.templateId}]: ${a.description}`);
    lines.push(`  Capabilities: ${caps}`);
  }

  lines.push("");
  return lines.join("\n");
}

// ─── Carousel planning source provider (issue #504) ─────────────────────────

export type CarouselPlanningSourceInfo = {
  label: string;
  url: string;
  /** The platform the source Observation itself came from — the default the
   * instruction file tells the Agent to prefer for `publish.platforms`. Absent
   * when its Template declares none. */
  platform?: string;
  mediaType?: "video" | "image" | "carousel";
  /** `creativeFeatures.format`/`mediaStructure` (issue #455): the
   * most direct structural read the analysis MCP produces — how many beats the
   * source carousel is built from, and in what shape. The Agent's slide count
   * comes from here first, and only falls back to inferring one from the
   * free-text `reproducibleElements`/`analysis.pacing`. */
  format?: string;
  mediaStructure?: string;
  creativeMechanic?: string;
  reproducibleElements?: string[];
  topicSpecificElements?: string[];
  analysis?: {
    hook: string;
    pacing: string;
    narrativeStructure: string;
    payoff: string;
    cta: string;
  };
  /** Only ever set for `carousel` Observations — `video` is not produced by
   * `create_carousel`, so this stays absent and the renderer skips its line. */
  producesCarousel?: true;
} | null;

/**
 * Pure, dependency-free renderer for `routing`'s own
 * context provider: the parts of the Observation's deep-enrichment read
 * (issue #455) that describe the source post's *structure* —
 * `creativeMechanic`, `analysis`, `reproducibleElements` — plus, for
 * `carousel` sources only, an output line telling the Agent to pick the
 * `carouselFormat`/`contentPattern` that fits the Creative Mechanic from
 * `list_content_patterns`. `video` sources (issue #513) get every other part: the
 * structural read is the same shape for both, only the downstream production
 * pipeline differs.
 *
 * `topicSpecificElements` is rendered too, but under a heading that says
 * outright it must never seed generated content — surfacing it
 * lets the Agent recognize and deliberately avoid the source's topic, rather
 * than never seeing it and risking topic leakage by accident.
 *
 * Returns `null` when the Observation couldn't be found or is neither a
 * `carousel` nor a `video` — the instruction file's own "not implemented yet"
 * path covers that case.
 */
export function renderCarouselPlanningSourceSection(info: CarouselPlanningSourceInfo): string | null {
  if (!info) return null;

  const lines = ["# Inspiration Source", ""];

  lines.push(`- Source: ${info.label}`, `- Link: ${info.url}`);
  if (info.mediaType) lines.push(`- Media type: \`${info.mediaType}\``);
  if (info.platform) lines.push(`- Source platform: \`${info.platform}\``);
  if (info.format) lines.push(`- Format: ${info.format}`);
  if (info.mediaStructure) lines.push(`- Media structure: ${info.mediaStructure}`);

  // Gated on the field's own presence, not on `mediaType`: the query is the
  // single place that decides which media types are produced as a Carousel
  // (only `carousel` today), and repeating that decision here would be a
  // second switch to keep in sync when a third media type lands.
  if (info.producesCarousel) {
    lines.push(
      "- Output: a `create_carousel` Carousel — pick the `carouselFormat`/`contentPattern` that fits the Creative Mechanic from `list_content_patterns`",
    );
  }
  lines.push("");

  if (info.creativeMechanic) {
    lines.push("## Creative Mechanic", "", info.creativeMechanic, "");
  }

  if (info.analysis) {
    lines.push(
      "## Analysis",
      "",
      `- Hook: ${info.analysis.hook}`,
      `- Pacing: ${info.analysis.pacing}`,
      `- Narrative structure: ${info.analysis.narrativeStructure}`,
      `- Payoff: ${info.analysis.payoff}`,
      `- CTA: ${info.analysis.cta}`,
      "",
    );
  }

  if (info.reproducibleElements && info.reproducibleElements.length > 0) {
    lines.push(
      "## Reproducible Elements",
      "",
      "Structural elements you may replicate on your own Instance's product:",
      "",
      ...info.reproducibleElements.map((e) => `- ${e}`),
      "",
    );
  }

  if (info.topicSpecificElements && info.topicSpecificElements.length > 0) {
    lines.push(
      "## Topic-Specific Elements (do not use)",
      "",
      "Tied specifically to the source post's own topic — never use these as generation input:",
      "",
      ...info.topicSpecificElements.map((e) => `- ${e}`),
      "",
    );
  }

  return lines.join("\n");
}

// ─── Platform account provider (issue #660) ─────────────────────────────────

export type PlatformAccountInfo = {
  runId: string;
  /** The Agent's config. */
  config: Record<string, unknown>;
  /** The dispatching Mission's payload; its `platform` selects the account. */
  payload: Record<string, unknown> | undefined;
};

/**
 * Pure renderer for the platform-account provider: the platform chosen by the
 * Mission payload selects the Agent's matching account handle (issue #352),
 * which is rendered with the Agent's account description and like/avoid/comment
 * criteria. Fails loudly instead of defaulting: `missions.create` takes
 * `payload: v.any()` and the dashboard has a raw-JSON escape hatch, so an
 * absent or unknown `platform` is reachable (notably from Schedules created
 * before #352), and engaging from the wrong account is worse than a visible
 * failed Run. Neither handle requirement is mandatory at activation time (an
 * Agent may only ever run one platform), so a handle missing for the chosen
 * platform fails the same way. The dispatcher's catch turns a throw into a
 * failed Run.
 */
export function renderPlatformAccountSection({ runId, config, payload }: PlatformAccountInfo): string {
  const platform = payload?.platform as string | undefined;
  const platformSpec = platform ? SOCIAL_ENGAGEMENT_PLATFORMS[platform] : undefined;
  if (!platformSpec) {
    throw new Error(
      `platform-account context: the Mission payload has no supported \`platform\` (got ${JSON.stringify(platform)}; expected one of ${Object.keys(SOCIAL_ENGAGEMENT_PLATFORMS).join(", ")})`,
    );
  }
  const accountHandle = config[platformSpec.accountHandleKey] as string | undefined;
  if (!accountHandle) {
    throw new Error(
      `platform-account context: the Agent config has no \`${platformSpec.accountHandleKey}\` (${platformSpec.label} handle) set, but this Mission targets \`${platform}\``,
    );
  }
  // Free text from the Agent's config stays on its list item (see `singleLine`).
  const text = (value: unknown): string => (typeof value === "string" ? singleLine(value) : "");
  const lines = [
    "## Social Engagement Runtime Context",
    "",
    `- runId: \`${runId}\``,
    `- platform: \`${platform}\``,
    `- accountHandle (${platformSpec.label} handle): \`${text(accountHandle)}\``,
    `- accountBio: ${text(config.accountBio)}`,
    `- likeWhen: ${text(config.likeWhen)}`,
  ];
  if (config.avoid) lines.push(`- avoid: ${text(config.avoid)}`);
  if (config.commentWhen) lines.push(`- commentWhen: ${text(config.commentWhen)}`);
  lines.push("");
  return lines.join("\n");
}

function renderPlatformAccountFromUnknown(data: unknown): string {
  // Unlike the informational providers, this one never renders nothing: an
  // engage Run without its account context would engage blind, so missing
  // data fails the Run like the checks above.
  if (!data || typeof data !== "object") {
    throw new Error("platform-account context provider received no data from the dispatcher");
  }
  return renderPlatformAccountSection(data as PlatformAccountInfo);
}

// ─── Production Recipe section (issue #137, ADR-083, ADR-091) ───────────────

/** What the provider renders: the Mission's Recipe Snapshot, nothing else. */
export type ProductionRecipeInfo = {
  recipeName: string;
  version: number;
  prompt?: string;
  instructions: string;
  constraints: string[];
} | null;

/** A code fence long enough that the text cannot close it. */
export function fenceFor(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  return "`".repeat(longest + 1);
}

/**
 * How to use the prompt. A `{PLACEHOLDER}` is a slot the Instructions explain how to fill: it is resolved before the
 * prompt is sent, and never reaches a tool unresolved. Everything else in the prompt stays as written.
 */
const PROMPT_RULE =
  "Send this text unchanged, never rephrase it, with one exception: every `{PLACEHOLDER}` in it is a slot to fill with a value chosen as the Instructions describe. Never leave an unresolved `{PLACEHOLDER}` in anything you send or write.";

/**
 * Pure renderer of the `Production Recipe` section, native to every creative Mission (no provider declaration): the
 * section, built from the Mission's Recipe Snapshot alone (no query), so every
 * Run of the Mission receives the same text. Returns `null` for a Mission
 * without a snapshot.
 */
export function renderProductionRecipeSection(info: ProductionRecipeInfo): string | null {
  if (!info) return null;
  const lines = [
    "# Production Recipe",
    "",
    `Recipe: ${singleLine(info.recipeName)} (version ${info.version})`,
    "",
    "The Template's technical instructions and the Brand Core take precedence over this section on any conflict.",
    "",
  ];
  if (info.prompt !== undefined) {
    const fence = fenceFor(info.prompt);
    lines.push("## Prompt (verbatim)", "", PROMPT_RULE, "", fence, info.prompt, fence, "");
  }
  lines.push("## Instructions", "", info.instructions, "");
  if (info.constraints.length > 0) {
    lines.push("## Constraints", "", ...info.constraints.map((c) => `- ${singleLine(c)}`), "");
  }
  return lines.join("\n");
}

/**
 * Pure renderer of the `Mission Brief` section: the free text the user gave this Mission, in its own section and
 * distinct from the payload and the Production Recipe. Returns `null` without a Brief, so no section is rendered.
 */
export function renderMissionBriefSection(brief: string | undefined): string | null {
  if (brief === undefined || brief.trim() === "") return null;
  const fence = fenceFor(brief);
  return ["# Mission Brief", "", "The user's brief for this Mission:", "", fence, brief, fence, ""].join("\n");
}

// ─── Strategic Review period provider (ADR-085, issue #166) ────────────────

/** The period OpenGroow pinned on a Strategic Review Run (epoch ms). */
export type StrategicReviewPeriodInfo = { periodStart: number; periodEnd: number; timezone?: string } | null;

/**
 * Pure renderer for the strategic-review-period provider: tells the Agent the
 * window OpenGroow resolved and to pass it as `from`/`to` to every analytics
 * call, so all the calls of one Run read the same data.
 */
export function renderStrategicReviewPeriodSection(info: StrategicReviewPeriodInfo): string | null {
  if (!info) return null;
  return [
    "# Analysis period",
    "",
    `From: ${new Date(info.periodStart).toISOString()} (\`from\` = ${info.periodStart})`,
    `To: ${new Date(info.periodEnd).toISOString()} (\`to\` = ${info.periodEnd})`,
    "",
    "OpenGroow fixed this period when the Run started. Pass it unchanged as `from` and `to` (epoch milliseconds) to every analytics call (never `days`), so that every call of this Run reads the same window. Do not choose another period.",
    "",
    `Publication timing is part of strategy: \`publishedAt\` (epoch milliseconds) of each Publication, read in the Project's timezone, ${info.timezone ?? "UTC"}, says when it went out. When the measurements support it, keep in the memory which days and times work per channel, and what is worth testing; claim nothing they do not show.`,
    "",
  ].join("\n");
}

function renderStrategicReviewPeriodFromUnknown(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const { periodStart, periodEnd, timezone } = data as Record<string, unknown>;
  if (typeof periodStart !== "number" || typeof periodEnd !== "number") return null;
  return renderStrategicReviewPeriodSection({ periodStart, periodEnd, ...(typeof timezone === "string" ? { timezone } : {}) });
}

// ─── Strategic Cycle plan provider (ADR-108, issue #416) ────────────────────

/** When the planned cycle starts once approved: the next local midnight, or the end of the active cycle. */
export type StrategicCycleStart = { after: "approval"; earliest: string } | { after: "cycle"; cycleNumber: number; date: string };

/** The cycle a Content Planning Run prepares, from the Run's pins and the cycle's Configuration snapshot. */
export type StrategicCyclePlanInfo = {
  cycleNumber: number;
  cycleDurationDays: number;
  observationDays: number;
  /** The cycle's timezone: every `plannedTime` is read in it, every cycle day is a local calendar day. */
  timezone: string;
  targets: { contentType: string; target: number; publishTargets: string[] }[];
  ignored: string[];
  start: StrategicCycleStart;
  /** The reference plan, whose non-drop decisions the new plan takes a position on (issue #419). */
  reference: EarlierPlanInfo | null;
  /** The latest cancelled plan after the reference: context only. */
  cancelled: EarlierPlanInfo | null;
  /** Up to 2 cycles before the reference, newest first, for context (issue #428). */
  recent?: EarlierPlanInfo[];
  /** The User notes left on the earlier drafts of this preparation, oldest first (issue #418). */
  userNotes?: StrategicCycleUserNote[];
} | null;

/** A User note left when an earlier draft of the same preparation was rejected or regenerated. */
export type StrategicCycleUserNote = { draft: "rejected" | "regenerated"; note: string };

function userNotesLines(notes: readonly StrategicCycleUserNote[] | undefined): string[] {
  if (!notes || notes.length === 0) return [];
  return [
    "## User notes",
    "",
    "The user left these notes on earlier drafts of this cycle. Take them into account in this plan; they concern this preparation only and are not rules for the Strategic Memory.",
    "",
    ...notes.map(({ draft, note }) => `- On a ${draft} draft: ${singleLine(note)}`),
    "",
  ];
}

function startLine(info: NonNullable<StrategicCyclePlanInfo>): string {
  return info.start.after === "cycle"
    ? `Day 1 is ${info.start.date}: the cycle starts at the end of the active Cycle #${info.start.cycleNumber}, on ${info.start.date}, if the plan is approved before then.`
    : `Day 1 is the local day after the plan is approved: ${info.start.earliest} if the plan is approved today, later if it is approved later.`;
}

/**
 * Pure renderer for the strategic-cycle-plan provider: the cycle to plan, its days, its Configuration snapshot and
 * per Content Type the target for the whole cycle and the destinations. The Agent plans in cycle days, never dates,
 * at most each target, and never names destinations itself.
 */
export function renderStrategicCyclePlanSection(info: StrategicCyclePlanInfo): string | null {
  if (!info) return null;
  const days = info.cycleDurationDays;
  const lines = [
    `# Strategic Cycle #${info.cycleNumber}`,
    "",
    `This plan is the plan of Cycle #${info.cycleNumber}. The cycle lasts ${days} days: give every content a \`cycleDay\` from 1 to ${days}, never a date. Cycle days are calendar days in the Project's timezone, ${info.timezone}. ${startLine(info)} OpenGroow turns each cycle day and time into the publication date when the plan is approved.`,
    "",
    `Observation period: ${info.observationDays} days (how long after publication results are read as mature).`,
    "",
    "OpenGroow fixed the cycle and the targets below when the Run started. A target is the most contents of its Content Type for the whole cycle: plan at most that many, fewer when the strategy calls for it. Do not state Publish targets: OpenGroow takes them from this list, so choose Recipes compatible with every destination of the Content Type.",
    "",
    `Choose when each content is published: its day (\`cycleDay\`) and its time (\`plannedTime\`, 24-hour \`HH:MM\`, in ${info.timezone}). Weigh the channel, when its audience is active, what the Strategic Memory and the measured Publications say about timing, and what is worth testing; say what drove the choice in the item's rationale. With no relevant timing insight, use a usual time for that channel, or 09:00.`,
    "",
    "| Content Type | Target for the cycle | Publish targets |",
    "| --- | --- | --- |",
    ...info.targets.map((t) => `| ${singleLine(t.contentType)} | ${t.target} | ${t.publishTargets.map(singleLine).join(", ")} |`),
    "",
  ];
  if (info.ignored.length > 0) {
    lines.push("Ignored (no longer available):", "", ...info.ignored.map((reason) => `- ${singleLine(reason)}`), "");
  }
  lines.push(...userNotesLines(info.userNotes));
  lines.push(...renderEarlierDecisions(info.reference ?? null, info.cancelled ?? null, info.recent ?? []));
  return lines.join("\n");
}

function renderStrategicCyclePlanFromUnknown(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const info = data as NonNullable<StrategicCyclePlanInfo>;
  if (typeof info.cycleNumber !== "number" || typeof info.cycleDurationDays !== "number" || !Array.isArray(info.targets) || !info.start) return null;
  return renderStrategicCyclePlanSection({ ...info, ignored: Array.isArray(info.ignored) ? info.ignored : [] });
}

// ─── Provider registry ──────────────────────────────────────────────────────

/** The retired recipe provider name: readable in the stored manifest of an outdated Template version, rendering nothing. */
export const LEGACY_RECIPE_PROVIDER = "production-recipe";

type ContextProviderRenderer = (data: unknown) => string | null;

function renderActiveAgentsFromUnknown(data: unknown): string | null {
  if (!Array.isArray(data)) return null;
  return renderActiveAgentsSection(data as ActiveAgentInfo[]);
}

function renderCarouselPlanningSourceFromUnknown(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  return renderCarouselPlanningSourceSection(data as CarouselPlanningSourceInfo);
}

/**
 * Registry mapping provider name → pure renderer.
 * The dispatcher looks up each name a Template declares in
 * `contextProviders` and calls the matching renderer with the
 * fetched data. Unknown names cause a validation error.
 */
export const CONTEXT_PROVIDER_RENDERERS: Record<Exclude<ContextProviderName, typeof LEGACY_RECIPE_PROVIDER>, ContextProviderRenderer> = {
  "active-agents": renderActiveAgentsFromUnknown,
  "observation-production-source": renderCarouselPlanningSourceFromUnknown,
  "platform-account": renderPlatformAccountFromUnknown,
  "strategic-review-period": renderStrategicReviewPeriodFromUnknown,
  "strategic-cycle-plan": renderStrategicCyclePlanFromUnknown,
};

/** Providers that render the Agent's config: a Run cannot dispatch for them on an absent config. */
export const CONTEXT_PROVIDERS_REQUIRING_CONFIG: ReadonlySet<string> = new Set<ContextProviderName>(["platform-account"]);

/** Set of valid provider names for manifest validation. */
export const VALID_CONTEXT_PROVIDER_NAMES = new Set(Object.keys(CONTEXT_PROVIDER_RENDERERS));

// ─── Dispatch helper ────────────────────────────────────────────────────────

/**
 * Appends context provider sections to a base `context.md`.
 * Pure — the caller fetches provider data via Convex queries and passes it in.
 *
 * @param baseContextMd  The markdown produced by `buildMissionContext` + runtime context.
 * @param providerNames  The Template's `contextProviders` list.
 * @param providerData   A map of provider name → fetched data for that provider.
 * @returns The base markdown with provider sections appended.
 */
export function appendContextProviders(
  baseContextMd: string,
  providerNames: string[],
  providerData: Record<string, unknown>,
): string {
  let result = baseContextMd;
  for (const name of providerNames) {
    const renderer = (CONTEXT_PROVIDER_RENDERERS as Partial<Record<string, ContextProviderRenderer>>)[name];
    if (!renderer) continue;
    const section = renderer(providerData[name]);
    if (section) result += "\n" + section;
  }
  return result;
}
