import type { QueryClient } from "@tanstack/react-query"
import type { ImportCompletedPayload } from "./import-completed-events"
import {
  recreateAllReplications,
  resyncReplication,
} from "@/lib/collections/replication-registry"

export const formMetadataQueryKey = ["formMetadata"] as const

export const invalidateImportCompletedQueries = (
  queryClient: QueryClient,
  payload: ImportCompletedPayload,
) => {
  const lists = queryClient.invalidateQueries({
    queryKey: ["availableLists"],
    refetchType: "active",
  })
  if (payload.processPaths.length === 0) return lists
  return Promise.all([
    lists,
    queryClient.invalidateQueries({
      queryKey: formMetadataQueryKey,
      refetchType: "active",
    }),
  ])
}

export const refreshImportCompletedCollections = async (
  runtimeConfig: {
    readonly appSyncEventsHttpEndpoint: string
    readonly graphqlEndpoint: string
    readonly wsEndpoint: string
  },
  userId: string,
  payload: ImportCompletedPayload,
) => {
  // A removal can leave no live paths, and a GraphQL restart can interrupt
  // WebSocket delivery. Use the same ordered pull as subscription reconnect.
  resyncReplication("Process")
  if (payload.processPaths.length === 0) {
    return { success: true, errors: [] }
  }

  return recreateAllReplications(
    {
      appSyncEventsHttpEndpoint: runtimeConfig.appSyncEventsHttpEndpoint,
      graphqlEndpoint: runtimeConfig.graphqlEndpoint,
      userId,
      wsEndpoint: runtimeConfig.wsEndpoint,
    },
    "Process",
  )
}
