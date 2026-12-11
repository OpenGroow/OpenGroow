import { Brain, CalendarDays, ChartColumn, Clapperboard, Fingerprint, Send, Target, type LucideIcon } from "lucide-react"
import type { LoopItem, LoopMetric, LoopPhaseView } from "@opengroow/protocol/loop-view"
import type { LoopPhase } from "@opengroow/protocol/marketing-loop"
import type { StatusTone } from "@/components/opengroow/status-badge"

// The look of the six Loop phases (DESIGN.md "Marketing Loop", ADR-106). The colour identifies the phase, one each; its
// state is the dot and its label.

type Look = { icon: LucideIcon; role: string; text: string; selected: string; description: string; destination: string; explore: string; action: string }

const selected = {
  orange: "aria-pressed:border-tone-orange/60 aria-pressed:bg-tone-orange/10",
  amber: "aria-pressed:border-status-warning/60 aria-pressed:bg-status-warning/10",
  blue: "aria-pressed:border-tone-blue/60 aria-pressed:bg-tone-blue/10",
  cyan: "aria-pressed:border-tone-cyan/60 aria-pressed:bg-tone-cyan/10",
  violet: "aria-pressed:border-tone-violet/60 aria-pressed:bg-tone-violet/10",
  green: "aria-pressed:border-tone-green/60 aria-pressed:bg-tone-green/10",
}

/** The tint of a panel's action, in the phase's colour. */
const action = {
  orange: "bg-tone-orange/15 text-tone-orange hover:bg-tone-orange/25",
  amber: "bg-status-warning/15 text-status-warning hover:bg-status-warning/25",
  blue: "bg-tone-blue/15 text-tone-blue hover:bg-tone-blue/25",
  cyan: "bg-tone-cyan/15 text-tone-cyan hover:bg-tone-cyan/25",
  violet: "bg-tone-violet/15 text-tone-violet hover:bg-tone-violet/25",
  green: "bg-tone-green/15 text-tone-green hover:bg-tone-green/25",
}

export const LOOP_PHASE_LOOK: Record<LoopPhase, Look> = {
  discover: { icon: Target, role: "External knowledge", text: "text-tone-orange", selected: selected.orange, destination: "sources", description: "Discover content and opportunities in your market, and turn them into actionable knowledge.", explore: "Explore sources", action: action.orange },
  plan: { icon: CalendarDays, role: "Strategy", text: "text-tone-cyan", selected: selected.cyan, destination: "content-plans", description: "Turn strategic knowledge into an actionable content plan.", explore: "Open Content Plans", action: action.cyan },
  create: { icon: Clapperboard, role: "Production", text: "text-tone-violet", selected: selected.violet, destination: "missions", description: "Bring your content strategy to life, up to the approved output.", explore: "Open Missions", action: action.violet },
  publish: { icon: Send, role: "Distribution", text: "text-tone-blue", selected: selected.blue, destination: "analytics", description: "Deliver your approved content to your audience.", explore: "View publications", action: action.blue },
  measure: { icon: ChartColumn, role: "Performance", text: "text-tone-green", selected: selected.green, destination: "analytics", description: "Understand the impact of your marketing.", explore: "Explore Analytics", action: action.green },
  learn: { icon: Brain, role: "Insights", text: "text-status-warning", selected: selected.amber, destination: "memory", description: "Turn market intelligence and performance into strategy.", explore: "Explore Strategic Memory", action: action.amber },
}

/** The Brand Core at the centre of the loop: the context of every phase, not a phase. */
export const BRAND_CORE_ICON: LucideIcon = Fingerprint

/** What each colour of a phase's dot means. */
export const STATE_LEGEND: ReadonlyArray<{ tone: StatusTone; label: string }> = [
  { tone: "active", label: "Operational" },
  { tone: "info", label: "Waiting for approval" },
  { tone: "warning", label: "Incomplete configuration" },
  { tone: "error", label: "Blocked" },
  { tone: "neutral", label: "Not configured" },
]

/** The operational state of a phase. Waiting for a person is normal, never an error. */
export function phaseState({ phase, readiness, activity, waiting }: Pick<LoopPhaseView, "phase" | "readiness" | "activity" | "waiting">): { label: string; tone: StatusTone } {
  if (activity === "blocked") return { label: "Blocked", tone: "error" }
  if (readiness === "not_configured") return { label: "Not configured", tone: "neutral" }
  if (readiness === "incomplete") return { label: "Incomplete configuration", tone: "warning" }
  // Only what has a page to act on is waiting for the user.
  if (waiting.some((item) => item.path)) return { label: phase === "publish" ? "Waiting to be published" : "Waiting for approval", tone: "info" }
  return { label: "Operational", tone: "active" }
}

/** Whether something is being done in the phase right now, which its bubble and dot show by pulsing. */
export function inProgress({ activity, phase }: Pick<LoopPhaseView, "activity" | "phase">, metrics: ReadonlyArray<Pick<LoopMetric, "short" | "value">>): boolean {
  // A blocked phase can still be producing: its Missions count, not only its activity.
  return activity === "running" || (phase === "create" && metrics.some((metric) => metric.short === "in production" && metric.value > 0))
}

/** What stops or limits a phase: its failures, then what a required one lacks. Waiting is not an issue. */
export function phaseIssues({ phase, required, blockers, missing }: LoopPhaseView, planningStopped: LoopItem | null) {
  return [
    ...(phase === "learn" && planningStopped ? [{ ...planningStopped, tone: "warning" as const }] : []),
    ...blockers.map((item) => ({ ...item, tone: "error" as const })),
    ...(required ? missing.map((item) => ({ ...item, tone: "warning" as const })) : []),
  ]
}

/** One of each message: the same sentence twice says nothing more. */
export const uniqueByMessage = <Item extends { message: string }>(items: readonly Item[]) =>
  items.filter((item, index) => items.findIndex((other) => other.message === item.message) === index)
