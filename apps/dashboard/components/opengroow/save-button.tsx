"use client"

import * as React from "react"
import { Check } from "lucide-react"

import { Button } from "@/components/ui/button"

const SAVED_MS = 2000

/**
 * "Save changes", which says "Saved" for a moment once a save went through: a
 * button that only turns back to disabled reads as if it were still working.
 */
function SaveButton({ dirty, saving, error, onSave }: { dirty: boolean; saving: boolean; error?: string; onSave: () => void }) {
  const [saved, setSaved] = React.useState(false)
  const wasSaving = React.useRef(saving)

  React.useEffect(() => {
    if (wasSaving.current && !saving && !error) setSaved(true)
    wasSaving.current = saving
  }, [saving, error])

  React.useEffect(() => {
    if (!saved) return
    const timer = setTimeout(() => setSaved(false), SAVED_MS)
    return () => clearTimeout(timer)
  }, [saved])

  const confirming = saved && !dirty && !saving
  return (
    <Button type="button" size="lg" loading={saving} disabled={!dirty} onClick={onSave}>
      {confirming ? (
        <>
          <Check aria-hidden="true" />
          Saved
        </>
      ) : (
        "Save changes"
      )}
    </Button>
  )
}

export { SaveButton }
