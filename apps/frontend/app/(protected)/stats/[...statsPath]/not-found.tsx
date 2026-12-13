"use client"

import { AlertCircle } from "lucide-react"
import { usePlatformTranslator } from "@/components/platform-locale-context"

export default function StatsNotFound() {
  const t = usePlatformTranslator()
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4">
      <AlertCircle className="h-12 w-12 text-red-500" />
      <h1 className="text-xl font-semibold">{t("Stats View Not Found")}</h1>
      <p className="text-slate-500">
        {t("This stats view does not exist or you don't have access to it.")}
      </p>
    </div>
  )
}
