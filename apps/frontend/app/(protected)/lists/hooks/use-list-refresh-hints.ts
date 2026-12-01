import { print } from "graphql"
import { usePathname } from "next/navigation"
import { useEffect, useEffectEvent, useRef } from "react"
import { isCurrentList } from "../lib/list-refresh"
import { useListRefresh } from "../lib/list-refresh-provider"
import { useSession } from "@/components/auth-provider"
import { useRuntimeConfig } from "@/components/config-provider"
import {
  hostedListRefreshEvent,
  hostedListRefreshEvents,
} from "@/lib/appsync-events/list-refresh"
import { getSessionCacheScope } from "@/lib/auth/session-cache-scope"
import { createGraphQLSubscription } from "@/lib/collections/graphql-stream"
import type { ListRefreshSubscription } from "@/lib/generated/gql/graphql"
import {
  type ListQueryVariables,
  listRefreshSubscription,
} from "@/lib/graphql/list-queries"

const openDialog =
  'dialog[open], [role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]'

export function useListRefreshHints({
  listPath,
  watched,
  variables,
  isRefreshing,
  refresh,
}: {
  listPath: string
  watched: boolean
  variables: ListQueryVariables
  isRefreshing: () => boolean
  refresh: (canApply: () => boolean) => Promise<void>
}): void {
  const state = useListRefresh()
  const { appSyncEventsHttpEndpoint, wsEndpoint } = useRuntimeConfig()
  const cacheScope = getSessionCacheScope(useSession())
  const pathname = usePathname()
  const wake = useRef<(() => void) | undefined>(undefined)
  const busy = useEffectEvent(isRefreshing)
  const refreshList = useEffectEvent(refresh)
  const currentVariables = useEffectEvent(() => variables)

  useEffect(() => {
    if (!watched) return
    let pending = false
    let fetching = false
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined

    function hasVisibleDialog() {
      // Next can retain a closed route dialog in the DOM with display: none.
      return Array.from(document.querySelectorAll(openDialog)).some(
        (dialog) => dialog.getClientRects().length > 0,
      )
    }

    function unobstructed() {
      return (
        !document.hidden &&
        isCurrentList(window.location.pathname, listPath) &&
        !hasVisibleDialog()
      )
    }

    function schedule() {
      if (
        !pending ||
        fetching ||
        timer !== undefined ||
        !unobstructed() ||
        busy()
      )
        return

      // Anchor the burst to its first hint so continuous writes cannot starve it.
      timer = setTimeout(run, 150 + Math.random() * 350)
    }

    function run() {
      timer = undefined
      if (!unobstructed() || busy()) return
      pending = false
      fetching = true
      const startedWith = currentVariables()
      void refreshList(() => {
        if (disposed) return false
        if (!unobstructed() || busy() || startedWith !== currentVariables()) {
          pending = true
          return false
        }
        return true
      }).finally(() => {
        fetching = false
        if (!disposed) schedule()
      })
    }

    const request = () => {
      pending = true
      schedule()
    }
    const catchUp = () => {
      if (!document.hidden) request()
    }
    let dialogOpen = hasVisibleDialog()
    const dialogs = new MutationObserver(() => {
      const wasOpen = dialogOpen
      dialogOpen = hasVisibleDialog()
      if (wasOpen && !dialogOpen) request()
    })
    let stopListening: () => void
    if (appSyncEventsHttpEndpoint) {
      const onHint = (event: Event) => {
        if (
          event instanceof CustomEvent &&
          (event.detail === listPath || event.detail === null)
        )
          request()
      }
      hostedListRefreshEvents.addEventListener(hostedListRefreshEvent, onHint)
      stopListening = () =>
        hostedListRefreshEvents.removeEventListener(
          hostedListRefreshEvent,
          onHint,
        )
    } else {
      const subscription = createGraphQLSubscription<ListRefreshSubscription>({
        cacheScope,
        url: wsEndpoint,
        queryBuilder: () => ({
          query: print(listRefreshSubscription),
          variables: { listPath },
        }),
        onData: ({ listRefresh }) => {
          if (listRefresh) request()
        },
        onConnected: (reconnected) => {
          if (reconnected) request()
        },
        // Hints are optional; the existing refresh action remains available.
        onError: () => {},
      })
      subscription.start()
      stopListening = subscription.close
    }
    // Watch for the last dialog closing even when no hint arrived.
    dialogs.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-state", "open", "style"],
    })
    wake.current = schedule
    const unsubscribe = state.subscribe(schedule)
    document.addEventListener("visibilitychange", catchUp)
    window.addEventListener("focus", catchUp)
    return () => {
      disposed = true
      wake.current = undefined
      clearTimeout(timer)
      dialogs.disconnect()
      unsubscribe()
      document.removeEventListener("visibilitychange", catchUp)
      window.removeEventListener("focus", catchUp)
      stopListening()
    }
  }, [
    appSyncEventsHttpEndpoint,
    cacheScope,
    listPath,
    state,
    watched,
    wsEndpoint,
  ])

  // A route-backed dialog can disappear before its URL returns to the List.
  useEffect(() => {
    if (isCurrentList(pathname, listPath)) wake.current?.()
  }, [pathname, listPath])
}
