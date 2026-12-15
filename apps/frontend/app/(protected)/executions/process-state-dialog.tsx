"use client"

import { useQuery } from "@tanstack/react-query"
import { Schema } from "effect"
import { useEffect, useState } from "react"
import { CopyButton } from "@/components/copy-button"
import { usePlatformTranslator } from "@/components/platform-locale-context"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { getDisplayErrorMessage } from "@/lib/errors/get-display-error-message"
import { useGraphqlClient } from "@/lib/graphql/client-provider"
import { fetchProcessStateForExecution } from "@/lib/graphql/execution-queries"

// The authorised state query supplies bytes, never a public file URL.
const executionPdf = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("pf.execution-pdf"),
    status: Schema.Literal("verified"),
    filename: Schema.String,
    base64: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("pf.execution-pdf"),
    status: Schema.Literal("manual"),
    message: Schema.String,
  }),
])
const isExecutionPdf = Schema.is(executionPdf)

function ExecutionDocument({
  document,
}: {
  document: typeof executionPdf.Type
}) {
  const t = usePlatformTranslator()
  const [url, setUrl] = useState<string>()
  const base64 = document.status === "verified" ? document.base64 : undefined
  useEffect(() => {
    if (!base64) return
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
    const url = URL.createObjectURL(
      new Blob([bytes], { type: "application/pdf" }),
    )
    setUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [base64])
  if (document.status === "manual")
    return <p role="status">{document.message}</p>
  if (!url) return null
  return (
    <div className="mb-4 space-y-2">
      <a href={url} download={document.filename} className="underline">
        {t("Download PDF")} · {document.filename}
      </a>
      <iframe src={url} title={document.filename} className="h-[48vh] w-full" />
    </div>
  )
}

interface ProcessStateDialogProps {
  executionId: string
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function ProcessStateDialog({
  executionId,
  open,
  onOpenChange,
}: ProcessStateDialogProps) {
  const t = usePlatformTranslator()

  const client = useGraphqlClient()

  const { data, isLoading, isFetching, error } = useQuery({
    queryKey: ["processState", executionId],
    queryFn: () => fetchProcessStateForExecution(client, executionId),
    enabled: open,
    gcTime: 0,
    refetchOnMount: "always",
  })
  const document =
    data &&
    typeof data === "object" &&
    "executionDocument" in data &&
    isExecutionPdf(data.executionDocument)
      ? data.executionDocument
      : undefined
  const processStateJson =
    data == null
      ? null
      : JSON.stringify(
          data,
          (key, value) =>
            key === "executionDocument" && value === document
              ? undefined
              : value,
          2,
        )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[80vh] max-w-3xl overflow-hidden">
        <DialogHeader>
          <DialogTitle className="flex items-start gap-1 pr-8 leading-snug">
            <span className="break-all">
              {t("Process state {{id}}", { id: executionId })}
            </span>
            <CopyButton
              value={executionId}
              label={t("Copy process state ID")}
              className="mt-1 p-0.5 opacity-70 hover:opacity-100"
              iconClassName="h-3.5 w-3.5"
            />
          </DialogTitle>
          <DialogDescription>
            {t("Raw process state JSON for debugging purposes.")}
          </DialogDescription>
        </DialogHeader>

        <div className="relative overflow-auto rounded-md bg-slate-100 p-4 dark:bg-slate-800">
          {isLoading && (
            <div className="flex items-center justify-center py-8">
              <div className="h-6 w-6 animate-spin rounded-full border-2 border-slate-300 border-t-blue-600" />
            </div>
          )}

          {error && (
            <div className="text-red-600 dark:text-red-400">
              <p className="font-medium">{t("Error loading process state")}</p>
              <p className="text-sm">
                {getDisplayErrorMessage(
                  error,
                  t("Unknown error"),
                  t,
                  "processState",
                )}
              </p>
            </div>
          )}

          {!isLoading && !error && data === null && (
            <p className="text-slate-500 dark:text-slate-400">
              {t("No process state found for this execution.")}
            </p>
          )}

          {!isLoading && !error && processStateJson != null && (
            <>
              {open && !isFetching && document && (
                <ExecutionDocument document={document} />
              )}
              <CopyButton
                value={processStateJson}
                label={t("Copy process state JSON")}
                className="absolute top-3 right-3 bg-slate-100/90 dark:bg-slate-800/90"
              />
              <pre className="max-h-[50vh] overflow-auto pr-8 text-xs text-slate-700 dark:text-slate-300">
                {processStateJson}
              </pre>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
