"use client"

import type { ReactNode } from "react"
import type { BrowserFormSchema } from "@pf/form/effect-schema-form"
import { Button } from "@pf/shadcn-components"
import { usePlatformTranslator } from "@/components/platform-locale-context"
import { useBrowserFormDefinition } from "@/hooks/use-browser-form-definition"
import { StaleBrowserFormError } from "@/lib/dev/form-revision"

export function StaleBrowserFormRecovery() {
  const t = usePlatformTranslator()
  return (
    <div className="space-y-2">
      <p role="alert">
        {t(
          "This form has changed. Reload the page to open the current version.",
        )}
      </p>
      <Button
        type="button"
        variant="outline"
        onClick={() => window.location.reload()}
      >
        {t("Reload page")}
      </Button>
    </div>
  )
}

export function BrowserFormDefinition({
  stepPath,
  loading,
  children,
}: {
  stepPath: string
  loading: ReactNode
  children: (schema: BrowserFormSchema) => ReactNode
}) {
  const t = usePlatformTranslator()
  const { data, error, isFetching, isError, refetch } =
    useBrowserFormDefinition(stepPath)
  if (isError && !isFetching) {
    if (error instanceof StaleBrowserFormError)
      return <StaleBrowserFormRecovery />
    return (
      <div className="space-y-2">
        <p role="alert">{t("Could not load the form.")}</p>
        <Button type="button" variant="outline" onClick={() => void refetch()}>
          {t("Retry")}
        </Button>
      </div>
    )
  }
  return data ? children(data) : loading
}
