"use client"

import { usePlatformTranslator } from "@/components/platform-locale-context"

export default function Loading() {
  const t = usePlatformTranslator()

  return (
    <section className="space-y-4 rounded-2xl border border-slate-200 p-6 dark:border-slate-800">
      <h2 className="text-2xl font-semibold">{t("Start a process")}</h2>
      <p role="status" className="text-sm text-slate-500">
        {t("Loading available processes and saved drafts…")}
      </p>
    </section>
  )
}
