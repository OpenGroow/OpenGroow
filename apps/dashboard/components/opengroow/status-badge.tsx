import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"

// The product's status vocabulary (DESIGN.md "Status vocabulary"):
// active = live or successful (the only green), progress = a process running,
// info = informational, warning, error, neutral = inactive / paused / queued /
// unavailable. Colour lives in the dot and the border; the label stays light
// and is always shown, so colour is never the only signal.
type StatusTone = "active" | "info" | "progress" | "warning" | "error" | "neutral"

const TONES: Record<StatusTone, { pill: string; dot: string }> = {
  active: { pill: "border-tone-green/35 bg-tone-green/10", dot: "bg-tone-green" },
  info: { pill: "border-tone-blue/30 bg-tone-blue/10", dot: "bg-tone-blue" },
  progress: { pill: "border-brand-cyan/35 bg-brand-cyan/10", dot: "bg-brand-cyan animate-pulse" },
  warning: { pill: "border-status-warning/35 bg-status-warning/10", dot: "bg-status-warning" },
  error: { pill: "border-status-error/35 bg-status-error/10", dot: "bg-status-error" },
  neutral: { pill: "border-border bg-muted/50", dot: "bg-status-paused" },
}

/** The dot of each tone, for a dot shown without its pill. */
const STATUS_DOTS = Object.fromEntries(Object.entries(TONES).map(([tone, { dot }]) => [tone, dot])) as Record<StatusTone, string>

function StatusBadge({
  tone,
  label,
  className,
  size = "xs",
}: {
  tone: StatusTone
  label: string
  className?: string
  /** `default` for a page header (the Mission page); `xs` inline in lists and cards. */
  size?: "xs" | "default"
}) {
  const { pill, dot } = TONES[tone]
  return (
    <Badge
      data-slot="status-badge"
      variant="outline"
      size={size}
      className={cn("text-foreground", size !== "xs" && "gap-2 font-medium", pill, className)}
    >
      <span aria-hidden="true" className={cn(size === "xs" ? "size-1.5" : "size-2", "rounded-full", dot)} />
      {label}
    </Badge>
  )
}

export { STATUS_DOTS, StatusBadge, type StatusTone }
