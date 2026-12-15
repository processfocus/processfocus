"use client"

import { eq } from "@tanstack/db"
import { useLiveQuery } from "@tanstack/react-db"
import { Suspense, use } from "react"
import { usePlatformTranslator } from "@/components/platform-locale-context"
import { SidebarCountBadge } from "@/components/sidebar-count-badge"
import {
  ExecutionCollectionProvider,
  useExecutionCollection,
} from "@/lib/collections/execution-collection-provider"

function ExecutionCountBadgeContent() {
  const t = usePlatformTranslator()
  const { collectionPromise } = useExecutionCollection()
  const collection = use(collectionPromise)
  const query = useLiveQuery((q) =>
    q
      .from({ execution: collection })
      .where(({ execution }) => eq(execution.status, "Running"))
      .select(({ execution }) => ({ status: execution.status })),
  )

  if (!query.isReady) return null

  const count = query.data.length
  return (
    <SidebarCountBadge
      count={count}
      label={t("{{count}} active execution", {
        count,
        defaultValue_one: "{{count}} active execution",
        defaultValue_other: "{{count}} active executions",
      })}
    />
  )
}

export default function ExecutionCountBadge() {
  return (
    <ExecutionCollectionProvider>
      <Suspense fallback={null}>
        <ExecutionCountBadgeContent />
      </Suspense>
    </ExecutionCollectionProvider>
  )
}
