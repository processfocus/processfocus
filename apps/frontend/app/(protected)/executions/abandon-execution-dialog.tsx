"use client"

import type { TFunction } from "i18next"
import { Ban } from "lucide-react"
import { useState } from "react"
import { Button } from "@pf/shadcn-components"
import { usePlatformTranslator } from "@/components/platform-locale-context"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { useGraphqlClient } from "@/lib/graphql/client-provider"
import { abandonExecution } from "@/lib/graphql/execution-queries"
import { executionActionError } from "@/lib/restart-execution-action"

export function abandonExecutionCopy(t: TFunction) {
  return {
    title: t("Cancel execution"),
    description: t(
      "This will permanently cancel the execution and mark it as abandoned. All active todos and scheduled flows will be cancelled.",
    ),
    placeholder: t("Why are you cancelling this execution?"),
    pending: t("Cancelling..."),
    failure: t("Failed to cancel execution"),
  }
}

interface AbandonExecutionDialogProps {
  executionId: string
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function AbandonExecutionDialog({
  executionId,
  open,
  onOpenChange,
}: AbandonExecutionDialogProps) {
  const t = usePlatformTranslator()
  const copy = abandonExecutionCopy(t)

  const [reason, setReason] = useState("")
  const [isAbandoning, setIsAbandoning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const client = useGraphqlClient()

  const handleClose = () => {
    if (!isAbandoning) {
      setReason("")
      setError(null)
      onOpenChange(false)
    }
  }

  const handleAbandon = async () => {
    if (!client) return
    setIsAbandoning(true)
    setError(null)
    let abandonReason: string | undefined
    if (reason) {
      abandonReason = reason
    }
    try {
      const result = await abandonExecution(client, executionId, abandonReason)
      if (result.success) {
        setReason("")
        onOpenChange(false)
      } else {
        let errorMessage = copy.failure
        if (result.error) {
          errorMessage = executionActionError(result.error, t)
        }
        setError(errorMessage)
      }
    } catch (_err) {
      setError(copy.failure)
    }
    setIsAbandoning(false)
  }

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-rose-600">
            <Ban className="h-5 w-5" />
            {copy.title}
          </DialogTitle>
          <DialogDescription>{copy.description}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-4">
          <div className="space-y-2">
            <label
              htmlFor="abandon-reason"
              className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70"
            >
              {t("Reason (optional)")}
            </label>
            <textarea
              id="abandon-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              onKeyDown={(e) => e.stopPropagation()}
              placeholder={copy.placeholder}
              className="flex min-h-[100px] w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
              disabled={isAbandoning}
            />
          </div>

          {error && (
            <div className="rounded-md bg-rose-50 p-3 text-sm text-rose-600">
              {error}
            </div>
          )}
        </div>

        <div className="flex justify-end gap-3">
          <Button
            type="button"
            variant="outline"
            onClick={handleClose}
            disabled={isAbandoning}
          >
            {t("Go back")}
          </Button>
          <Button
            type="button"
            variant="destructive"
            onClick={handleAbandon}
            disabled={isAbandoning}
          >
            {isAbandoning ? copy.pending : copy.title}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
