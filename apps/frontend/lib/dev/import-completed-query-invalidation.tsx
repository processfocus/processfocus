"use client"

import { useQueryClient } from "@tanstack/react-query"
import { usePathname } from "next/navigation"
import {
  type ReactNode,
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react"
import { DevFormRevision } from "./form-revision"
import type { ImportCompletedPayload } from "./import-completed-events"
import {
  invalidateImportCompletedQueries,
  refreshImportCompletedCollections,
} from "./import-completed-refresh"
import { parseListReturnDestination } from "@/app/(protected)/lists/lib/list-refresh"
import { useSession } from "@/components/auth-provider"
import { useRuntimeConfig } from "@/components/config-provider"
import { usePlatformTranslator } from "@/components/platform-locale-context"

const parseImportCompletedPayload = (
  data: string,
): ImportCompletedPayload | null => {
  const payload = JSON.parse(data) as {
    processPaths?: unknown
    formRevision?: unknown
  }

  if (!Array.isArray(payload.processPaths)) {
    return null
  }

  return {
    processPaths: payload.processPaths.filter(
      (path): path is string => typeof path === "string",
    ),
    formRevision:
      typeof payload.formRevision === "string"
        ? payload.formRevision
        : undefined,
  }
}

const ImportRevision = createContext<string | null>(null)

export const useDevImportRevision = () => useContext(ImportRevision)

export function DevImportCompletedProvider({
  children,
}: {
  children: ReactNode
}) {
  const t = usePlatformTranslator()
  const queryClient = useQueryClient()
  const runtimeConfig = useRuntimeConfig()
  const session = useSession()
  const pathname = usePathname()
  const deferredProcessImport = useRef<ImportCompletedPayload | null>(null)
  const lastEventId = useRef<string | null>(null)
  const [revision, setRevision] = useState<string | null>(null)
  const [formRevision, setFormRevision] = useState<string | undefined>()
  const [importFailure, setImportFailure] = useState<string | null>(null)
  const refreshImport = useEffectEvent((payload: ImportCompletedPayload) => {
    void invalidateImportCompletedQueries(queryClient, payload)
    void refreshImportCompletedCollections(
      runtimeConfig,
      session.userId,
      payload,
    )
  })

  // Refetching form defaults or recreating draft replication can reset inputs in a
  // retained List's process dialog. Apply the latest import after leaving the form.
  useEffect(() => {
    if (
      !pathname.startsWith("/processes/start/") &&
      deferredProcessImport.current
    ) {
      refreshImport(deferredProcessImport.current)
      deferredProcessImport.current = null
    }
  }, [pathname])

  const handleMessage = useEffectEvent((event: MessageEvent<string>) => {
    let payload: ImportCompletedPayload | null
    try {
      payload = parseImportCompletedPayload(event.data)
    } catch {
      return
    }

    if (payload) {
      if (event.lastEventId) {
        if (event.lastEventId === lastEventId.current) return
        // The first receipt establishes the baseline for this connection.
        if (lastEventId.current !== null) setRevision(event.lastEventId)
        lastEventId.current = event.lastEventId
        setFormRevision(payload.formRevision)
      }
      const url = new URL(window.location.href)
      if (
        payload.processPaths.length &&
        url.pathname.startsWith("/processes/start/") &&
        parseListReturnDestination(url.searchParams.get("returnTo"), url.origin)
      ) {
        deferredProcessImport.current = payload
        void invalidateImportCompletedQueries(queryClient, { processPaths: [] })
      } else {
        refreshImport(payload)
      }
    }
  })

  useEffect(() => {
    if (process.env.NODE_ENV !== "development") return

    const events = new EventSource("/api/dev/import-events")
    events.onmessage = handleMessage
    events.addEventListener("import-failure", (event: MessageEvent<string>) => {
      try {
        const message: unknown = JSON.parse(event.data)
        if (typeof message === "string" || message === null) {
          setImportFailure(message)
        }
      } catch {
        // Ignore an invalid development event.
      }
    })

    return () => events.close()
  }, [])

  return (
    <ImportRevision.Provider value={revision}>
      <DevFormRevision.Provider value={formRevision}>
        {process.env.NODE_ENV === "development" && (
          <div aria-live="polite" aria-atomic="true">
            {importFailure !== null && (
              <div className="border-b border-destructive/30 px-4 py-3 text-sm">
                <p className="font-semibold text-destructive">
                  {t("Organisation import failed")}
                </p>
                <p>
                  {t(
                    "The Dashboard is still using the last successful import.",
                  )}
                </p>
                <pre className="mt-1 whitespace-pre-wrap wrap-anywhere">
                  {importFailure}
                </pre>
              </div>
            )}
          </div>
        )}
        {children}
      </DevFormRevision.Provider>
    </ImportRevision.Provider>
  )
}
