"use client"

import type { FormActionsContext } from "@pf/form"
import { Button } from "@pf/shadcn-components"
import { usePlatformTranslator } from "@/components/platform-locale-context"

interface TodoFormActionsProps {
  /** Form actions context from EffectSchemaForm's children render function */
  context: FormActionsContext
}

/**
 * Action buttons for todo completion forms.
 * Renders Done without draft persistence.
 */
export function TodoFormActions({ context }: TodoFormActionsProps) {
  const t = usePlatformTranslator()
  const { formState } = context
  const { isSubmitting } = formState

  return (
    <div className="flex justify-end gap-3">
      <Button type="submit" disabled={isSubmitting}>
        {isSubmitting ? "..." : t("Done", { context: "todo" })}
      </Button>
    </div>
  )
}
