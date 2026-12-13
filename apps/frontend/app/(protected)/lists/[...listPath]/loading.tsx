"use client"

import { usePlatformTranslator } from "@/components/platform-locale-context"

export default function Loading() {
  const t = usePlatformTranslator()
  return (
    <section className="container mx-auto py-6" aria-label={t("List contents")}>
      <h1 className="text-2xl font-bold">{t("List")}</h1>
      <p role="status" className="mt-2 text-sm text-slate-500">
        {t("Loading columns and records…")}
      </p>
    </section>
  )
}
