"use client"

import Link from "next/link"
import { usePlatformTranslator } from "@/components/platform-locale-context"

export function BackToProcesses() {
  const t = usePlatformTranslator()
  return (
    <Link
      href="/processes"
      className="text-sm font-medium text-blue-500 hover:text-blue-600"
    >
      &larr; {t("Back to processes")}
    </Link>
  )
}

export function WorkflowNotFound({ processPath }: { processPath: string }) {
  const t = usePlatformTranslator()
  return (
    <>
      <h1 className="text-2xl font-semibold text-slate-900 dark:text-slate-50">
        {t("Workflow Not Found")}
      </h1>
      <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
        {t("Process path: {{path}}", { path: processPath })}
      </p>
      <p className="mt-2 text-sm text-red-600">
        {t("Unable to load workflow data")}
      </p>
    </>
  )
}

export function ProcessNotesLabel() {
  const t = usePlatformTranslator()
  return t("Process notes")
}
