"use client"

import * as React from "react"
import { Radio } from "@base-ui/react/radio"
import { RadioGroup as RadioGroupPrimitive } from "@base-ui/react/radio-group"
import { Check } from "lucide-react"

import { cn } from "@/lib/utils"

function RadioGroup({ className, ...props }: React.ComponentProps<typeof RadioGroupPrimitive>) {
  return <RadioGroupPrimitive data-slot="radio-group" className={cn("grid gap-3", className)} {...props} />
}

/** A choice shown as a card: the chosen one carries the blue selection. */
function RadioCard({ className, ...props }: React.ComponentProps<typeof Radio.Root>) {
  return (
    <Radio.Root
      data-slot="radio-card"
      className={cn(
        "group/radio-card relative grid cursor-pointer rounded-xl border border-border bg-card outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 data-[checked]:border-primary data-[checked]:bg-primary/10 data-[checked]:ring-1 data-[checked]:ring-primary",
        className
      )}
      {...props}
    />
  )
}

/** The round mark of a `RadioCard`: empty, or ticked when chosen. */
function RadioCardMark({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex size-6 items-center justify-center rounded-full border-2 border-foreground/70 bg-background/70 text-transparent group-data-[checked]/radio-card:border-primary group-data-[checked]/radio-card:bg-primary group-data-[checked]/radio-card:text-primary-foreground",
        className
      )}
    >
      <Check className="size-4" />
    </span>
  )
}

export { RadioCard, RadioCardMark, RadioGroup }
