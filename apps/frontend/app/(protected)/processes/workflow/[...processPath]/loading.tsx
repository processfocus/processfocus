"use client"

import { BackToProcesses } from "./workflow-labels"
import { usePlatformTranslator } from "@/components/platform-locale-context"

export default function Loading() {
  const t = usePlatformTranslator()

  return (
    <section className="space-y-6" aria-label={t("Workflow information")}>
      <BackToProcesses />
      <div className="rounded-2xl border border-slate-200 p-6 dark:border-slate-800">
        <h1 className="text-2xl font-semibold">{t("Workflow information")}</h1>
        <p role="status" className="mt-2 text-sm text-slate-500">
          {t("Loading workflow and documentation…")}
        </p>
      </div>
    </section>
  )
}
