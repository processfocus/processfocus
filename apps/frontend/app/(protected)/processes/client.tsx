"use client"

import dynamic from "next/dynamic"
import type { ProcessesPageProps } from "./processes-client"
import { usePlatformTranslator } from "@/components/platform-locale-context"

// The process catalog opens browser-local replicated collections.
const ProcessesPageClient = dynamic(() => import("./processes-client"), {
  ssr: false,
  loading: function CatalogFallback() {
    const t = usePlatformTranslator()
    return (
      <div className="flex-1 overflow-y-auto">
        <section className="space-y-6">
          <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900/60">
            <div className="flex items-center justify-center py-12">
              <div className="text-center">
                <output
                  className="inline-block h-8 w-8 animate-spin rounded-full border-4 border-solid border-blue-600 border-r-transparent motion-reduce:animate-[spin_1.5s_linear_infinite]"
                  aria-label={t("Loading processes")}
                />
                <p className="mt-4 text-sm text-slate-500 dark:text-slate-400">
                  {t("Loading processes...")}
                </p>
              </div>
            </div>
          </div>
        </section>
      </div>
    )
  },
})

export default function ClientPage(props: ProcessesPageProps) {
  return <ProcessesPageClient {...props} />
}
