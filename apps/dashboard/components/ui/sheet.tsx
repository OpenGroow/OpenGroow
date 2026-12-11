"use client"

import * as React from "react"
import { Dialog as SheetPrimitive } from "@base-ui/react/dialog"
import { X } from "lucide-react"

import { cn } from "@/lib/utils"

// A panel that slides in from the right edge (shadcn "sheet", on the base-ui Dialog). Opened with `modal={false}`, the
// page behind stays usable: another item can be picked while the sheet is open.

const Sheet = SheetPrimitive.Root
const SheetClose = SheetPrimitive.Close

function SheetContent({
  className,
  children,
  overlay = true,
  showClose = true,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Popup> & {
  /** Dim the page behind; leave it out for a sheet that reads alongside the page. */
  overlay?: boolean
  /** The corner close button; leave it out when the content offers its own way to close (Escape always closes). */
  showClose?: boolean
}) {
  return (
    <SheetPrimitive.Portal>
      {overlay ? <SheetPrimitive.Backdrop data-slot="sheet-overlay" className="fixed inset-0 z-50 bg-background/70 backdrop-blur-[2px]" /> : null}
      <SheetPrimitive.Popup
        data-slot="sheet-content"
        className={cn(
          "fixed inset-y-0 right-0 z-50 flex w-[min(100vw,28rem)] flex-col overflow-y-auto border-l border-border bg-popover text-popover-foreground shadow-lg outline-none transition-transform duration-200 data-[closed]:translate-x-full data-[open]:translate-x-0 data-[starting-style]:translate-x-full",
          className
        )}
        {...props}
      >
        {children}
        {showClose ? <SheetPrimitive.Close
          aria-label="Close"
          className="absolute top-4 right-4 rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring [&_svg]:size-4"
        >
          <X aria-hidden="true" />
        </SheetPrimitive.Close> : null}
      </SheetPrimitive.Popup>
    </SheetPrimitive.Portal>
  )
}

function SheetTitle({ className, ...props }: React.ComponentProps<typeof SheetPrimitive.Title>) {
  return <SheetPrimitive.Title data-slot="sheet-title" className={cn("m-0 text-lg leading-tight font-semibold text-foreground", className)} {...props} />
}

export { Sheet, SheetClose, SheetContent, SheetTitle }
